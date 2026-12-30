//! Writes moving pictures: GIF and APNG. macOS can make both, but it dithers GIFs badly and keeps
//! every frame in memory, so this is done here, one frame at a time.

use crate::encode::{Format, Rate};
use color_quant::NeuQuant;
use std::borrow::Cow;
use std::collections::HashSet;
use std::fs::File;
use std::io::BufWriter;
use std::path::Path;

/// GIFs count in hundredths of a second, and browsers slow down anything quicker than two of them.
pub const FASTEST_GIF: f64 = 50.0;

pub struct Look {
    pub size: (usize, usize),
    pub rate: Rate,
    pub total: usize,
    /// Starts again at the end, for ever.
    pub again: bool,
    /// Keeps a clear background clear.
    pub clear: bool,
}

pub enum Animation {
    Gif(Gif),
    Apng(Apng),
}

impl Animation {
    pub fn new(path: &Path, format: Format, look: Look) -> Result<Self, String> {
        let file = BufWriter::new(File::create(path).map_err(|error| crate::explain(&error))?);
        if format == Format::Gif {
            Gif::new(file, look).map(Self::Gif)
        } else {
            Apng::new(file, look).map(Self::Apng)
        }
    }

    /// The next frame: red, green, blue and alpha, with the colours already multiplied by alpha.
    pub fn add(&mut self, mut rgba: Vec<u8>) -> Result<(), String> {
        match self {
            Self::Gif(gif) => {
                if gif.look.clear {
                    straighten(&mut rgba);
                }
                gif.add(rgba)
            }
            Self::Apng(apng) => {
                if apng.look.clear {
                    straighten(&mut rgba);
                }
                apng.add(rgba)
            }
        }
    }

    pub fn finish(self) -> Result<(), String> {
        match self {
            // Dropping the writer ends the file, and hides what goes wrong. So the disk is asked first.
            Self::Gif(gif) => gif.file.into_inner().map_err(|error| error.to_string())?.into_inner().map_err(|error| error.to_string())?.sync_all().map_err(|error| crate::explain(&error)),
            Self::Apng(apng) => apng.file.finish().map_err(|error| error.to_string()),
        }
    }
}

/// Both kinds of file want the colour itself, not how much of it shows.
fn straighten(rgba: &mut [u8]) {
    for pixel in rgba.chunks_exact_mut(4) {
        let alpha = u32::from(pixel[3]);
        if alpha == 0 {
            pixel[..3].fill(0);
        } else if alpha < 255 {
            for value in &mut pixel[..3] {
                *value = ((u32::from(*value) * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
}

/// A part of the picture: left, top, width, height.
type Area = (usize, usize, usize, usize);

/// The smallest area with every pixel in it that counts. One pixel when none does.
fn area(width: usize, height: usize, counts: impl Fn(usize) -> bool) -> Area {
    let (mut left, mut right, mut top, mut bottom) = (width, 0, height, 0);
    for y in 0..height {
        let row = y * width;
        let Some(first) = (0..width).find(|x| counts(row + x)) else { continue };
        let last = (0..width).rev().find(|x| counts(row + x)).unwrap_or(first);
        (left, right) = (left.min(first), right.max(last));
        (top, bottom) = (top.min(y), y);
    }
    if left == width {
        return (0, 0, 1, 1);
    }
    (left, top, right - left + 1, bottom - top + 1)
}

/* GIF */

pub struct Gif {
    file: gif::Encoder<BufWriter<File>>,
    look: Look,
    at: usize,
    before: Vec<u8>,
    palette: Option<Palette>,
}

/// The number of the colour that is not there.
const NOTHING: u8 = 255;

impl Gif {
    fn new(file: BufWriter<File>, look: Look) -> Result<Self, String> {
        let side = |side: usize| u16::try_from(side).map_err(|_| "This is too large for a GIF.".to_owned());
        let mut file = gif::Encoder::new(file, side(look.size.0)?, side(look.size.1)?, &[]).map_err(|error| error.to_string())?;
        if look.again {
            file.set_repeat(gif::Repeat::Infinite).map_err(|error| error.to_string())?;
        }
        Ok(Self { file, look, at: 0, before: Vec::new(), palette: None })
    }

    fn add(&mut self, rgba: Vec<u8>) -> Result<(), String> {
        let (width, height) = self.look.size;
        let pixel = |at: usize| &rgba[at * 4..at * 4 + 4];
        // What stays the same is left out, and the frame before shines through. With a clear
        // background that can't be done: a pixel that is drawn can't be taken away again by a later one.
        let counts = |at: usize| if self.look.clear { pixel(at)[3] >= 128 } else { self.before.is_empty() || pixel(at) != &self.before[at * 4..at * 4 + 4] };
        let (left, top, w, h) = area(width, height, counts);

        let sample = sample(&rgba, w * h, (0..w * h).map(|at| (top + at / w) * width + left + at % w).filter(|at| counts(*at)));
        if !self.palette.as_ref().is_some_and(|palette| palette.fits(&sample)) {
            self.palette = Some(Palette::new(&sample));
        }
        let palette = self.palette.as_mut().expect("it was just made");
        let mut buffer = Vec::with_capacity(w * h);
        for y in top..top + h {
            for x in left..left + w {
                let at = y * width + x;
                buffer.push(if counts(at) { palette.dithered(pixel(at), x, y) } else { NOTHING });
            }
        }
        let moment = |frame: usize| (self.look.rate.at(frame) * 100.0).round() as usize;
        let frame = gif::Frame {
            delay: (moment(self.at + 1) - moment(self.at)) as u16,
            dispose: if self.look.clear { gif::DisposalMethod::Background } else { gif::DisposalMethod::Keep },
            transparent: Some(NOTHING),
            left: left as u16,
            top: top as u16,
            width: w as u16,
            height: h as u16,
            palette: Some(palette.bytes()),
            buffer: Cow::Owned(buffer),
            ..gif::Frame::default()
        };
        self.file.write_frame(&frame).map_err(|error| error.to_string())?;
        self.at += 1;
        self.before = rgba;
        Ok(())
    }
}

/// Colours of the pixels that count, evenly spread and no more than are needed for a good palette.
fn sample(rgba: &[u8], most: usize, pixels: impl Iterator<Item = usize>) -> Vec<[u8; 3]> {
    // Not a round number, or it would follow the columns of the picture.
    let step = (most / 150_000).max(1) | 1;
    pixels.step_by(step).map(|at| [rgba[at * 4], rgba[at * 4 + 1], rgba[at * 4 + 2]]).collect()
}

/// Up to 255 colours, and one for what is not there.
struct Palette {
    colours: Vec<[u8; 3]>,
    /// The best colour for each group of nearly the same ones, once it was looked for.
    known: Vec<u16>,
    /// How far off the colours were that it was made for.
    off: f64,
}

const UNKNOWN: u16 = u16::MAX;

fn distance(a: [u8; 3], b: [u8; 3]) -> i32 {
    let by = |at: usize| i32::from(a[at]) - i32::from(b[at]);
    // The eye sees green best, and blue least.
    2 * by(0) * by(0) + 4 * by(1) * by(1) + by(2) * by(2)
}

impl Palette {
    fn new(sample: &[[u8; 3]]) -> Self {
        let mut few = HashSet::new();
        let exact = sample.iter().all(|colour| {
            few.insert(*colour);
            few.len() <= 255
        });
        let colours = if exact {
            few.into_iter().collect()
        } else {
            let mut pixels: Vec<u8> = sample.iter().flat_map(|[r, g, b]| [*r, *g, *b, 255]).collect();
            while pixels.len() < 4 * 4096 {
                pixels.extend_from_within(..);
            }
            NeuQuant::new(3, 255, &pixels).color_map_rgb().chunks_exact(3).map(|one| [one[0], one[1], one[2]]).collect()
        };
        let mut made = Self { colours, known: vec![UNKNOWN; 1 << 21], off: 0.0 };
        if made.colours.is_empty() {
            made.colours.push([0; 3]);
        }
        made.off = made.error(sample);
        made
    }

    fn error(&self, sample: &[[u8; 3]]) -> f64 {
        let some = sample.iter().step_by((sample.len() / 4000).max(1));
        let count = some.len().max(1) as f64;
        some.map(|colour| self.colours.iter().map(|own| distance(*own, *colour)).min().unwrap_or(0)).map(f64::from).sum::<f64>() / count
    }

    /// Keeping the colours of the frame before keeps the picture calm.
    fn fits(&self, sample: &[[u8; 3]]) -> bool {
        self.error(sample) <= self.off * 1.25 + 3.0
    }

    fn nearest(&mut self, colour: [u8; 3]) -> u8 {
        let group = colour.iter().fold(0, |group, value| group << 7 | usize::from(value >> 1));
        if self.known[group] == UNKNOWN {
            let best = (0..self.colours.len()).min_by_key(|at| distance(self.colours[*at], colour)).unwrap_or(0);
            self.known[group] = best as u16;
        }
        self.known[group] as u8
    }

    /// The colour for a pixel. One that is missing is mixed from two others in a fixed pattern, which
    /// stands still while the picture moves.
    fn dithered(&mut self, pixel: &[u8], x: usize, y: usize) -> u8 {
        const PATTERN: [[i32; 4]; 4] = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
        let colour = [pixel[0], pixel[1], pixel[2]];
        let plain = self.nearest(colour);
        if distance(self.colours[usize::from(plain)], colour) <= 12 {
            return plain;
        }
        let by = PATTERN[y % 4][x % 4] - 7;
        self.nearest(colour.map(|value| (i32::from(value) + by).clamp(0, 255) as u8))
    }

    fn bytes(&self) -> Vec<u8> {
        let mut bytes: Vec<u8> = self.colours.iter().flatten().copied().collect();
        bytes.resize(256 * 3, 0);
        bytes
    }
}

/* APNG */

pub struct Apng {
    file: png::Writer<BufWriter<File>>,
    look: Look,
    before: Vec<u8>,
}

impl Apng {
    fn new(file: BufWriter<File>, look: Look) -> Result<Self, String> {
        let fail = |error: png::EncodingError| error.to_string();
        let mut encoder = png::Encoder::new(file, look.size.0 as u32, look.size.1 as u32);
        encoder.set_color(if look.clear { png::ColorType::Rgba } else { png::ColorType::Rgb });
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        encoder.set_animated(look.total as u32, u32::from(!look.again)).map_err(fail)?;
        let (count, per) = look.rate.frame_length();
        encoder.set_frame_delay(count, per).map_err(fail)?;
        Ok(Self { file: encoder.write_header().map_err(fail)?, look, before: Vec::new() })
    }

    fn add(&mut self, rgba: Vec<u8>) -> Result<(), String> {
        let fail = |error: png::EncodingError| error.to_string();
        let (width, height) = self.look.size;
        let mut part = (0, 0, width, height);
        if !self.before.is_empty() {
            // Only the part that is different.
            part = area(width, height, |at| rgba[at * 4..at * 4 + 4] != self.before[at * 4..at * 4 + 4]);
            self.file.reset_frame_position().map_err(fail)?;
            self.file.set_frame_dimension(part.2 as u32, part.3 as u32).map_err(fail)?;
            self.file.set_frame_position(part.0 as u32, part.1 as u32).map_err(fail)?;
        }
        let (left, top, w, h) = part;
        let rows = (top..top + h).map(|y| &rgba[(y * width + left) * 4..(y * width + left + w) * 4]);
        let data: Vec<u8> = if self.look.clear { rows.flatten().copied().collect() } else { rows.flat_map(|row| row.chunks_exact(4)).flat_map(|pixel| &pixel[..3]).copied().collect() };
        self.file.write_image_data(&data).map_err(fail)?;
        self.before = rgba;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    const SIZE: (usize, usize) = (40, 30);

    /// A red square that moves over a clear or a blue ground, and stands still in the last two frames.
    fn frames(clear: bool) -> Vec<Vec<u8>> {
        [2, 8, 14, 14]
            .iter()
            .map(|left| {
                let ground = if clear { [0; 4] } else { [28, 126, 214, 255] };
                (0..SIZE.0 * SIZE.1).flat_map(|at| if (*left..left + 10).contains(&(at % SIZE.0)) && (5..15).contains(&(at / SIZE.0)) { [255, 61, 139, 255] } else { ground }).collect()
            })
            .collect()
    }

    fn make(room: &Room, format: Format, again: bool, clear: bool) -> std::path::PathBuf {
        let path = room.0.join(format!("a.{}", format.extension()));
        let mut file = Animation::new(&path, format, Look { size: SIZE, rate: Rate::of(30.0), total: 4, again, clear }).unwrap();
        for frame in frames(clear) {
            file.add(frame).unwrap();
        }
        file.finish().unwrap();
        path
    }

    /// Plays a GIF as a browser does.
    fn played(path: &Path) -> (Vec<Vec<u8>>, Vec<u16>, gif::Repeat) {
        let mut how = gif::DecodeOptions::new();
        how.set_color_output(gif::ColorOutput::RGBA);
        let mut file = how.read_info(File::open(path).unwrap()).unwrap();
        let (mut canvas, mut shown, mut delays) = (vec![0; SIZE.0 * SIZE.1 * 4], Vec::new(), Vec::new());
        while let Some(frame) = file.read_next_frame().unwrap() {
            let mut each = |act: &mut dyn FnMut(&mut [u8], &[u8])| {
                for (at, pixel) in frame.buffer.chunks_exact(4).enumerate() {
                    let (x, y) = (usize::from(frame.left) + at % usize::from(frame.width), usize::from(frame.top) + at / usize::from(frame.width));
                    act(&mut canvas[(y * SIZE.0 + x) * 4..][..4], pixel);
                }
            };
            each(&mut |to, from| if from[3] > 0 { to.copy_from_slice(from) });
            shown.push(canvas.clone());
            if frame.dispose == gif::DisposalMethod::Background {
                let mut each = |act: &mut dyn FnMut(&mut [u8])| (0..frame.buffer.len() / 4).for_each(|at| act(&mut canvas[((usize::from(frame.top) + at / usize::from(frame.width)) * SIZE.0 + usize::from(frame.left) + at % usize::from(frame.width)) * 4..][..4]));
                each(&mut |to| to.fill(0));
            }
            delays.push(frame.delay);
        }
        (shown, delays, file.repeat())
    }

    #[test]
    fn a_gif_shows_every_frame_as_it_was() {
        let room = Room::new("gif");
        for clear in [false, true] {
            let (shown, delays, repeat) = played(&make(&room, Format::Gif, true, clear));
            assert!(shown == frames(clear), "clear: {clear}");
            assert_eq!(delays, [3, 4, 3, 3], "together as long as the video");
            assert_eq!(repeat, gif::Repeat::Infinite);
        }
        assert_eq!(played(&make(&room, Format::Gif, false, false)).2, gif::Repeat::Finite(0));
    }

    #[test]
    fn an_apng_keeps_every_colour_and_plays_as_often_as_asked() {
        let room = Room::new("apng");
        for (again, clear) in [(true, true), (false, false)] {
            let path = make(&room, Format::Apng, again, clear);
            let mut file = png::Decoder::new(std::io::BufReader::new(File::open(path).unwrap())).read_info().unwrap();
            let control = file.info().animation_control.unwrap();
            assert_eq!((control.num_frames, control.num_plays), (4, u32::from(!again)));
            let bytes = if clear { 4 } else { 3 };
            let mut canvas = vec![255; SIZE.0 * SIZE.1 * 4];
            for wanted in frames(clear) {
                let mut data = vec![0; file.output_buffer_size().unwrap()];
                file.next_frame(&mut data).unwrap();
                let part = *file.info().frame_control().unwrap();
                assert_eq!((part.delay_num, part.delay_den), (1, 30));
                for (at, pixel) in data.chunks_exact(bytes).take((part.width * part.height) as usize).enumerate() {
                    let (x, y) = (part.x_offset as usize + at % part.width as usize, part.y_offset as usize + at / part.width as usize);
                    canvas[(y * SIZE.0 + x) * 4..][..bytes].copy_from_slice(pixel);
                }
                assert!(canvas == wanted);
            }
        }
    }

    #[test]
    fn many_colours_become_few_that_are_close() {
        let sample: Vec<[u8; 3]> = (0..60_000).map(|at| [(at % 256) as u8, (at / 256) as u8, 90]).collect();
        let mut palette = Palette::new(&sample);
        assert!(palette.colours.len() <= 255);
        for colour in sample.iter().step_by(97) {
            let at = usize::from(palette.nearest(*colour));
            assert!(distance(palette.colours[at], *colour) < 3000, "{colour:?} became {:?}", palette.colours[at]);
        }
        assert!(palette.fits(&sample) && !palette.fits(&[[255, 255, 255]; 50]));
    }

    #[test]
    fn half_clear_colours_get_their_full_strength_back() {
        let mut pixels = [100, 50, 0, 128, 9, 9, 9, 0, 1, 2, 3, 255];
        straighten(&mut pixels);
        assert_eq!(pixels, [199, 100, 0, 128, 0, 0, 0, 0, 1, 2, 3, 255]);
    }
}

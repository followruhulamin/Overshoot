//! What an AI agent can do in a project without the window: look at frames, find mistakes, and
//! render. Every project has a small script, `.overshoot/cli`, that starts Overshoot this way.

use crate::encode::Format;
use crate::project::{list, place, settings, Kind, Workspace, CORNER};
use crate::render::{self, Order};
use crate::{blender, elsewhere, explain};
use flate2::{write::ZlibEncoder, Compression, Crc};
use serde_json::Value;
use std::fs;
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const HELP: &str = "\
Overshoot, for AI agents. Run these from anywhere, paths count from the project folder.

  .overshoot/cli look [composition] [seconds …]    save pictures of these moments and print their paths
                                                   without moments: nine of them in one picture
        --sheet                                    put all moments in one picture
        --size 1920                                longest side of a picture, in pixels (1280)

  .overshoot/cli check [composition …]             list mistakes (all compositions when none is named)

  .overshoot/cli render [composition]              make a video in render/ and print its path
        --format h264|hevc|prores|prores-alpha     (h264; prores-alpha keeps the background clear)
        --format gif|apng                          moving pictures without sound, that play again and again
             --once --clear --fps 15               play one time, keep the background clear, fewer frames
        --format wav|mp3|m4a|flac                  only the sound
        --scale 2                                  size compared to the composition (1)
        --from 1.5 --to 4                          only this part, in seconds
        --name teaser                              file name, without a version or an ending

  .overshoot/cli blender <file.blend>              render the frames of a Blender scene

The main composition is used when none is named. AGENTS.md explains how the project works.";

/// A task from the command line, and the project it is for.
#[derive(Debug, PartialEq)]
pub struct Job {
    root: PathBuf,
    task: Task,
}

#[derive(Debug, PartialEq)]
enum Task {
    Help,
    Look { comp: Option<String>, times: Vec<f64>, sheet: bool, size: usize },
    Check { comps: Vec<String> },
    Render { comp: Option<String>, format: Format, scale: f64, from: Option<f64>, to: Option<f64>, name: Option<String>, once: bool, clear: bool, fps: Option<f64> },
    Blender { file: String },
}

/// `None` when Overshoot was started as an app. The script in a project always names the project.
pub fn asked(args: impl IntoIterator<Item = String>) -> Option<Result<Job, String>> {
    let mut words = Vec::new();
    let mut options = Vec::new();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.strip_prefix("--") {
            Some(flag @ ("sheet" | "once" | "clear")) => options.push((flag.to_owned(), String::new())),
            Some("help") => words.insert(0, "help".to_owned()),
            Some(name) => match name.split_once('=') {
                Some((name, value)) => options.push((name.to_owned(), value.to_owned())),
                None => options.push((name.to_owned(), args.next().unwrap_or_default())),
            },
            None => words.push(arg),
        }
    }
    let root = options.iter().find(|(name, _)| name == "project")?.1.clone();
    options.retain(|(name, _)| name != "project");
    let root = match PathBuf::from(&root).canonicalize() {
        Ok(root) => root,
        Err(error) => return Some(Err(format!("{root}: {}", explain(&error)))),
    };
    Some(read(&root, words, &options).map(|task| Job { root, task }))
}

fn read(root: &Path, words: Vec<String>, options: &[(String, String)]) -> Result<Task, String> {
    let known: &[&str] = match words.first().map(String::as_str) {
        Some("look") => &["sheet", "size"],
        Some("render") => &["format", "scale", "from", "to", "name", "once", "clear", "fps"],
        _ => &[],
    };
    if let Some((name, _)) = options.iter().find(|(name, _)| !known.contains(&name.as_str())) {
        return Err(format!("--{name} means nothing here.\n\n{HELP}"));
    }
    let option = |name: &str| options.iter().find(|(known, _)| known == name).map(|(_, value)| value.clone());
    let number = |name: &str| match option(name) {
        Some(value) => value.trim_end_matches('s').parse::<f64>().ok().filter(|value| value.is_finite() && *value >= 0.0).map(Some).ok_or(format!("--{name} needs a number, not “{value}”.")),
        None => Ok(None),
    };
    // Agents use whole paths, `./index.html`, and everything in between.
    let inside = |word: &String| {
        let path = Path::new(word);
        let path = path.strip_prefix(root).unwrap_or(path);
        path.strip_prefix("./").unwrap_or(path).to_string_lossy().into_owned()
    };
    let mut rest = words.iter().skip(1);
    match words.first().map(String::as_str) {
        None | Some("help") => Ok(Task::Help),
        Some("look") => {
            let (mut comp, mut times) = (None, Vec::new());
            for word in rest {
                match word.trim_end_matches('s').parse::<f64>() {
                    Ok(time) if time.is_finite() && time >= 0.0 => times.push(time),
                    _ if comp.is_none() => comp = Some(inside(word)),
                    _ => return Err(format!("“{word}” is not a moment in seconds.")),
                }
            }
            let size = number("size")?.unwrap_or(1280.0) as usize;
            Ok(Task::Look { comp, sheet: option("sheet").is_some() || times.is_empty(), times, size: size.clamp(64, 8192) })
        }
        Some("check") => Ok(Task::Check { comps: rest.map(inside).collect() }),
        Some("render") => {
            let format = option("format").unwrap_or_else(|| "h264".into());
            let format = serde_json::from_value(Value::String(format.clone())).map_err(|_| format!("There is no format “{format}”. Use h264, hevc, prores, prores-alpha, gif, apng, wav, mp3, m4a or flac."))?;
            Ok(Task::Render { comp: rest.next().map(inside), format, scale: number("scale")?.unwrap_or(1.0), from: number("from")?, to: number("to")?, name: option("name"), once: option("once").is_some(), clear: option("clear").is_some(), fps: number("fps")? })
        }
        Some("blender") => Ok(Task::Blender { file: rest.next().map(inside).ok_or("Name the .blend file.")? }),
        Some(other) => Err(format!("There is no command “{other}”.\n\n{HELP}")),
    }
}

/// Does the task and returns the exit code. Results go to the standard output, everything else to
/// the error output, so a script can use the first.
pub fn run(app: &AppHandle, job: Job) -> i32 {
    app.state::<Workspace>().enter(job.root.clone());
    match work(app, job) {
        Ok(true) => 0,
        Ok(false) => 1,
        Err(problem) => {
            eprintln!("{problem}");
            1
        }
    }
}

/// `false` when it worked, but there is something to repair.
fn work(app: &AppHandle, Job { root, task }: Job) -> Result<bool, String> {
    let main = |comp: Option<String>| match comp {
        Some(comp) => Ok(comp),
        None => settings(&root).map(|settings| settings.get("main").and_then(Value::as_str).unwrap_or("index.html").to_owned()),
    };
    match task {
        Task::Help => println!("{HELP}"),
        Task::Look { comp, times, sheet, size } => look(app, &root, &main(comp)?, times, sheet, size)?,
        Task::Check { comps } => return check(app, &root, comps),
        Task::Render { comp, format, scale, from, to, name, once, clear, fps } => {
            let order = Order { comp: main(comp)?, format, scale, from, to, name, once, clear, fps };
            let mut teller = elsewhere::Teller::new(app, &root, order.name.as_deref().unwrap_or(&order.comp));
            let mut count = progress("frame");
            let mut unwanted = false;
            let made = render::run(app, &order, |done, total| {
                count(done, total);
                if teller.tell(done, total) && done < total {
                    unwanted = true;
                    render::stop_render(app.state());
                }
            });
            drop(teller);
            let done = made.map_err(|problem| if unwanted { "The person stopped this render in Overshoot. Ask before you start it again.".into() } else { problem })?;
            clear_line();
            for problem in &done.problems {
                eprintln!("problem: {problem}");
            }
            let picture = if done.frames > 0 { format!("{} × {}, {} frames, ", done.width, done.height, done.frames) } else { String::new() };
            eprintln!("{picture}{:.2} seconds long, made in {:.1} seconds", done.duration, done.took);
            println!("{}", done.path.display());
        }
        Task::Blender { file } => {
            let frames = blender::run(app, &file, progress("frame"))?;
            clear_line();
            println!("{} frames, {} × {}, in {}/{}", frames.count, frames.width, frames.height, blender::FRAMES, Path::new(&file).file_stem().unwrap_or_default().to_string_lossy());
        }
    }
    Ok(true)
}

/// Counts along in a terminal. In a file that would only be noise.
fn progress(what: &'static str) -> impl FnMut(usize, usize) {
    let live = io::stderr().is_terminal();
    move |done, total| {
        if live {
            eprint!("\r{what} {done} of {total} ");
        }
    }
}

fn clear_line() {
    if io::stderr().is_terminal() {
        eprint!("\r\x1b[K");
    }
}

fn check(app: &AppHandle, root: &Path, comps: Vec<String>) -> Result<bool, String> {
    let all = || list(root).map(|files| files.into_iter().filter(|file| file.kind == Kind::Composition).map(|file| file.path).collect());
    let comps: Vec<String> = if comps.is_empty() { all().map_err(|error| explain(&error))? } else { comps };
    let mut found = Vec::new();
    for comp in &comps {
        match render::inspect(app, comp) {
            Ok(problems) => found.extend(problems.into_iter().filter(|problem| !problem.is_empty())),
            Err(problem) => found.push(format!("{comp} error: {problem}")),
        }
    }
    // A precomp is looked at by itself and inside every composition that uses it.
    let mut seen = std::collections::HashSet::new();
    found.retain(|problem| seen.insert(problem.clone()));
    for problem in &found {
        println!("{problem}");
    }
    let count = |number: usize, what: &str| format!("{number} {what}{}", if number == 1 { "" } else { "s" });
    eprintln!("{} in {}", count(found.len(), "problem"), count(comps.len(), "composition"));
    Ok(found.is_empty())
}

fn look(app: &AppHandle, root: &Path, comp: &str, times: Vec<f64>, sheet: bool, size: usize) -> Result<(), String> {
    let (width, height, times, pictures) = render::stills_or_spread(app, comp, times, 9)?;
    let folder = place(root, &format!("{CORNER}/look"))?;
    fs::create_dir_all(&folder).map_err(|error| explain(&error))?;
    let stem = comp.trim_end_matches(".html").replace('/', "-");
    let save = |name: String, picture: &Picture| {
        let file = folder.join(name);
        fs::write(&file, png(picture)).map_err(|error| explain(&error))?;
        println!("{}", file.display());
        Ok::<_, String>(())
    };
    let pictures = pictures.into_iter().map(|rgba| Picture { width, height, rgba });
    if sheet {
        let columns = (1..=times.len()).find(|columns| columns * columns * width >= times.len() * height).unwrap_or(1).min(times.len());
        let tiles: Vec<_> = pictures.map(|picture| picture.shrunk((size.max(1600) - GAP) / columns - GAP)).collect();
        save(format!("{stem}-sheet.png"), &together(&tiles, columns))?;
        let list: Vec<_> = times.iter().map(|time| format!("{time:.2}s")).collect();
        println!("left to right, then down: {}", list.join(", "));
    } else {
        for (picture, time) in pictures.zip(&times) {
            save(format!("{stem}-{time:.2}s.png"), &picture.shrunk(size))?;
        }
    }
    Ok(())
}

/* Pictures */

const GAP: usize = 8;

/// Red, green, blue and alpha for every pixel.
struct Picture {
    width: usize,
    height: usize,
    rgba: Vec<u8>,
}

impl Picture {
    /// The same picture with its longest side no longer than this. Every new pixel is the average
    /// of the ones it stands for, so thin lines get lighter but never disappear.
    fn shrunk(self, longest: usize) -> Self {
        let zoom = longest as f64 / self.width.max(self.height) as f64;
        if zoom >= 1.0 {
            return self;
        }
        let [width, height] = [self.width, self.height].map(|side| ((side as f64 * zoom).round() as usize).max(1));
        let span = |at: usize, size: usize, from: usize| (at * from / size, ((at + 1) * from).div_ceil(size));
        let mut rgba = Vec::with_capacity(width * height * 4);
        for y in 0..height {
            let (top, bottom) = span(y, height, self.height);
            for x in 0..width {
                let (left, right) = span(x, width, self.width);
                let mut sum = [0_usize; 4];
                for row in top..bottom {
                    for pixel in self.rgba[(row * self.width + left) * 4..(row * self.width + right) * 4].chunks_exact(4) {
                        sum.iter_mut().zip(pixel).for_each(|(sum, value)| *sum += usize::from(*value));
                    }
                }
                let count = (bottom - top) * (right - left);
                rgba.extend(sum.map(|sum| ((sum + count / 2) / count) as u8));
            }
        }
        Self { width, height, rgba }
    }
}

/// Several pictures of the same size as one, on dark grey.
fn together(tiles: &[Picture], columns: usize) -> Picture {
    let Some(Picture { width: w, height: h, .. }) = tiles.first() else { return Picture { width: 1, height: 1, rgba: vec![0; 4] } };
    let (width, height) = (columns * (w + GAP) + GAP, tiles.len().div_ceil(columns) * (h + GAP) + GAP);
    let mut rgba = [0x1b, 0x1b, 0x1b, 0xff].repeat(width * height);
    for (at, tile) in tiles.iter().enumerate() {
        let (left, top) = (GAP + at % columns * (w + GAP), GAP + at / columns * (h + GAP));
        for (row, line) in tile.rgba.chunks_exact(w * 4).enumerate() {
            let start = ((top + row) * width + left) * 4;
            rgba[start..start + line.len()].copy_from_slice(line);
        }
    }
    Picture { width, height, rgba }
}

fn png(picture: &Picture) -> Vec<u8> {
    let mut file = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |name: &[u8; 4], content: &[u8]| {
        file.extend((content.len() as u32).to_be_bytes());
        let mut crc = Crc::new();
        crc.update(name);
        crc.update(content);
        file.extend(name);
        file.extend(content);
        file.extend(crc.sum().to_be_bytes());
    };
    let mut head = Vec::new();
    head.extend((picture.width as u32).to_be_bytes());
    head.extend((picture.height as u32).to_be_bytes());
    head.extend([8, 6, 0, 0, 0]); // eight bits, with alpha
    chunk(b"IHDR", &head);
    let mut packed = ZlibEncoder::new(Vec::new(), Compression::default());
    let stride = picture.width * 4;
    let mut above = vec![0; stride];
    for row in picture.rgba.chunks_exact(stride) {
        // The difference with the row above, or with the pixel before: the one that packs better.
        let up: Vec<u8> = row.iter().zip(&above).map(|(now, before)| now.wrapping_sub(*before)).collect();
        let side: Vec<u8> = row.iter().enumerate().map(|(at, now)| now.wrapping_sub(if at < 4 { 0 } else { row[at - 4] })).collect();
        let weight = |line: &[u8]| line.iter().map(|value| u32::from(value.min(&value.wrapping_neg()).to_owned())).sum::<u32>();
        let (kind, line) = if weight(&up) <= weight(&side) { (2, up) } else { (1, side) };
        let _ = packed.write_all(&[kind]).and_then(|()| packed.write_all(&line));
        above.copy_from_slice(row);
    }
    chunk(b"IDAT", &packed.finish().unwrap_or_default());
    chunk(b"IEND", &[]);
    file
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    fn task(room: &Room, line: &str) -> Result<Task, String> {
        let args = line.split(' ').filter(|word| !word.is_empty()).map(str::to_owned).chain(["--project".to_owned(), room.0.to_string_lossy().into_owned()]);
        asked(args).unwrap().map(|job| job.task)
    }

    #[test]
    fn started_as_an_app_there_is_no_task() {
        assert_eq!(asked([]), None);
        assert_eq!(asked(["-psn_0_1".to_owned()]), None);
        assert!(asked(["look".into(), "--project".into(), "/not/there".into()]).unwrap().is_err());
    }

    #[test]
    fn understands_what_agents_write() {
        let room = Room::new("cli");
        let look = |comp: Option<&str>, times: &[f64], sheet, size| Task::Look { comp: comp.map(Into::into), times: times.to_vec(), sheet, size };
        assert_eq!(task(&room, "").unwrap(), Task::Help);
        assert_eq!(task(&room, "look --help").unwrap(), Task::Help);
        assert_eq!(task(&room, "look").unwrap(), look(None, &[], true, 1280));
        assert_eq!(task(&room, "look ./index.html 0.5 2s").unwrap(), look(Some("index.html"), &[0.5, 2.0], false, 1280));
        assert_eq!(task(&room, "look 1 2 --sheet --size=800").unwrap(), look(None, &[1.0, 2.0], true, 800));
        assert_eq!(task(&room, &format!("check {}/compositions/a.html", room.0.display())).unwrap(), Task::Check { comps: vec!["compositions/a.html".into()] });
        assert_eq!(
            task(&room, "render index.html --format prores-alpha --scale 2 --to 4").unwrap(),
            Task::Render { comp: Some("index.html".into()), format: Format::ProresAlpha, scale: 2.0, from: None, to: Some(4.0), name: None, once: false, clear: false, fps: None }
        );
        assert_eq!(
            task(&room, "render --format gif --once --clear --fps 15").unwrap(),
            Task::Render { comp: None, format: Format::Gif, scale: 1.0, from: None, to: None, name: None, once: true, clear: true, fps: Some(15.0) }
        );
        assert_eq!(task(&room, "blender blender/a.blend").unwrap(), Task::Blender { file: "blender/a.blend".into() });
        for wrong in ["paint", "render --format bmp", "render --scale big", "look --colour red", "look a.html b.html", "blender"] {
            assert!(task(&room, wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn makes_pictures_that_others_can_read() {
        let (width, height) = (31, 17);
        let rgba: Vec<u8> = (0..width * height).flat_map(|at| [(at * 7) as u8, (at / width * 9) as u8, 200, 255]).collect();
        let picture = Picture { width, height, rgba: rgba.clone() };
        let room = Room::new("png");
        room.put("a.png", png(&picture));
        // macOS reads the file and writes the pixels without any packing.
        let sips = std::process::Command::new("/usr/bin/sips").args(["-s", "format", "bmp"]).arg(room.0.join("a.png")).arg("--out").arg(room.0.join("a.bmp")).output().unwrap();
        assert!(sips.status.success(), "{}", String::from_utf8_lossy(&sips.stderr));
        let bmp = fs::read(room.0.join("a.bmp")).unwrap();
        let number = |at: usize| i32::from_le_bytes(bmp[at..at + 4].try_into().unwrap());
        assert_eq!((number(18) as usize, number(22).unsigned_abs() as usize), (width, height));
        let (start, bytes, upwards) = (number(10) as usize, usize::from(bmp[28]) / 8, number(22) > 0);
        let stride = (width * bytes).div_ceil(4) * 4;
        for y in 0..height {
            for x in 0..width {
                let at = start + if upwards { height - 1 - y } else { y } * stride + x * bytes;
                let wanted = &rgba[(y * width + x) * 4..][..3];
                assert_eq!([bmp[at + 2], bmp[at + 1], bmp[at]], wanted, "{x}, {y}");
            }
        }
    }

    #[test]
    fn small_pictures_keep_their_average() {
        let rgba = (0..64 * 64).flat_map(|at| if at % 2 == 0 { [255, 255, 255, 255] } else { [0, 0, 0, 255] }).collect();
        let small = Picture { width: 64, height: 64, rgba }.shrunk(16);
        assert_eq!((small.width, small.height), (16, 16));
        assert!(small.rgba.chunks_exact(4).all(|pixel| pixel[0] == 128 && pixel[3] == 255));
        let sheet = together(&[small, Picture { width: 16, height: 16, rgba: vec![9; 1024] }, Picture { width: 16, height: 16, rgba: vec![7; 1024] }], 2);
        assert_eq!((sheet.width, sheet.height), (2 * 24 + 8, 2 * 24 + 8));
        assert_eq!(sheet.rgba[(8 * sheet.width + 32) * 4], 9);
        assert_eq!(sheet.rgba[(32 * sheet.width + 8) * 4], 7);
        assert_eq!(sheet.rgba[(32 * sheet.width + 32) * 4], 0x1b);
    }
}

//! Writes the video file. The pictures go to ffmpeg through a pipe, the sound waits in a file.

use super::sound::Track;
use super::{absent, complaints, ffmpeg};
use crate::encode::{bits, Format, Rate};
use crate::sound::RATE;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::thread::JoinHandle;

/// A picture on its way into the video: BGRA, four bytes per pixel, multiplied by alpha.
pub struct Picture(pub Vec<u8>);

/// Lets the thread that draws make its own pictures.
#[derive(Clone)]
pub struct Paper(usize);

impl Paper {
    pub fn sheet(&self) -> Result<Picture, String> {
        Ok(Picture(vec![0; self.0]))
    }
}

pub struct Encoder {
    child: Child,
    said: Option<JoinHandle<String>>,
    sound: Option<PathBuf>,
    size: usize,
}

impl Encoder {
    pub fn new(path: &Path, (width, height): (usize, usize), rate: Rate, format: Format, sound: Option<Track>) -> Result<Self, String> {
        if format == Format::H264 && (width.max(height) > 4096 || width.min(height) > 2304) {
            return Err(format!("H.264 video can’t be larger than 4096 × 2304, and this is {width} × {height}. Choose HEVC or ProRes, or a smaller size."));
        }
        let mp4 = format.extension() == "mp4";
        let mut command = ffmpeg();
        command.stdin(Stdio::piped()).stdout(Stdio::null());
        command.args(["-f", "rawvideo", "-pix_fmt", "bgra", "-video_size", &format!("{width}x{height}"), "-framerate", &format!("{}/{}", rate.ticks, rate.frame), "-i", "pipe:0"]);
        let sound = sound.map(|track| track.save(&path.with_extension("sound-part"))).transpose()?;
        if let Some(sound) = &sound {
            command.args(["-f", "f32le", "-ar", &RATE.to_string(), "-ac", "2", "-i"]).arg(sound).args(["-map", "0:v", "-map", "1:a"]);
            command.args(if mp4 { &["-c:a", "aac", "-b:a", "256k"][..] } else { &["-c:a", "pcm_s24le"] });
        }
        let second = rate.fps().round().max(1.0) as i64;
        let average = ((width * height) as f64 * rate.fps() * bits(format)).max(2_000_000.0) as i64;
        let pixels = match format {
            Format::Prores => "yuv422p10le",
            Format::ProresAlpha => "yuva444p10le",
            _ => "yuv420p",
        };
        let colours = format!("scale=in_range=pc:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp,format={pixels},setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709");
        command.args(["-vf", &colours]);
        match format {
            Format::H264 => command.args(["-c:v", "libx264", "-preset", "medium", "-profile:v", "high"]),
            // The name that players of Apple look for.
            Format::Hevc => command.args(["-c:v", "libx265", "-preset", "fast", "-tag:v", "hvc1", "-x265-params", "log-level=error"]),
            Format::Prores => command.args(["-c:v", "prores_ks", "-profile:v", "3", "-vendor", "apl0"]),
            Format::ProresAlpha => command.args(["-c:v", "prores_ks", "-profile:v", "4", "-vendor", "apl0", "-alpha_bits", "16"]),
            _ => unreachable!("only videos come here"),
        };
        if mp4 {
            // A key frame every second makes it quick to jump around in the video.
            command.args(["-b:v", &average.to_string(), "-maxrate", &(average * 2).to_string(), "-bufsize", &(average * 4).to_string(), "-g", &second.to_string(), "-movflags", "+faststart"]);
        }
        command.args(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-video_track_timescale", &rate.ticks.to_string()]);
        command.arg(path);
        let started = command.spawn().map_err(absent);
        let mut child = started.inspect_err(|_| {
            let _ = sound.as_ref().map(fs::remove_file);
        })?;
        let said = Some(complaints(child.stderr.take()));
        Ok(Self { child, said, sound, size: width * height * 4 })
    }

    pub fn paper(&self) -> Paper {
        Paper(self.size)
    }

    /// Frames come in order, so their number is not needed here.
    pub fn add(&mut self, _: usize, picture: &Picture) -> Result<(), String> {
        let pipe = self.child.stdin.as_mut().ok_or("The video encoder stopped working.")?;
        if pipe.write_all(&picture.0).is_ok() {
            return Ok(());
        }
        let _ = self.child.wait();
        Err(self.problem())
    }

    fn problem(&mut self) -> String {
        self.said.take().and_then(|said| said.join().ok()).unwrap_or_else(|| "The video encoder stopped working.".into())
    }

    pub fn finish(&mut self, _: usize) -> Result<(), String> {
        drop(self.child.stdin.take());
        match self.child.wait() {
            Ok(status) if status.success() => Ok(()),
            _ => Err(self.problem()),
        }
    }
}

impl Drop for Encoder {
    /// A video that was not finished is not worth waiting for.
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = self.sound.take().map(fs::remove_file);
    }
}

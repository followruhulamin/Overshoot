//! Video and sound by way of ffmpeg, for systems that have nothing of their own for it. Windows gets
//! it with the installer. It runs as a program next to Overshoot, and talks through pipes.
//!
//! On a Mac only the tests use this, with the ffmpeg that happens to be installed.
#![cfg_attr(not(windows), allow(dead_code))]

pub mod encode;
pub mod footage;
pub mod proxy;
pub mod sound;
pub mod still;

use crate::frames;
use crate::os::quiet;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{ChildStderr, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::SystemTime;

/// Next to the app, or the one in `src-tauri/ffmpeg` while somebody works on Overshoot, or any other.
fn tool(name: &str) -> Command {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let beside = std::env::current_exe().ok().and_then(|app| Some(app.parent()?.join("ffmpeg").join(&file)));
    let working = cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("ffmpeg").join(&file));
    let found = [beside, working].into_iter().flatten().find(|path| path.is_file());
    let mut command = quiet(found.unwrap_or_else(|| PathBuf::from(file)));
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    command
}

pub fn ffmpeg() -> Command {
    let mut command = tool("ffmpeg");
    command.args(["-hide_banner", "-loglevel", "error", "-nostats", "-y"]);
    command
}

/// What ffmpeg does with an error that it can't start.
fn absent(error: std::io::Error) -> String {
    format!("The part of Overshoot that reads video is missing. Install Overshoot again. ({error})")
}

/// The line that tells what went wrong, out of everything that ffmpeg said.
fn reason(said: &str) -> String {
    let line = said.lines().map(str::trim).rfind(|line| !line.is_empty()).unwrap_or("Something went wrong with this file.");
    // "[mov @ 000001] moov atom not found"
    let line = line.strip_prefix('[').and_then(|line| line.split_once("] ")).map_or(line, |(_, rest)| rest);
    line.chars().take(300).collect()
}

/// Runs a command to its end and returns what it wrote.
pub fn run(command: &mut Command) -> Result<Vec<u8>, String> {
    let output = command.output().map_err(absent)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(reason(&String::from_utf8_lossy(&output.stderr)))
    }
}

/// Listens to the complaints of a command that is at work. Otherwise it stops when they pile up.
fn complaints(pipe: Option<ChildStderr>) -> JoinHandle<String> {
    std::thread::spawn(move || {
        let mut said = Vec::new();
        let _ = pipe.map(|mut pipe| pipe.read_to_end(&mut said));
        reason(&String::from_utf8_lossy(&said))
    })
}

/// What is known about a file.
#[derive(Debug, Default)]
pub struct About {
    pub film: Option<Film>,
    /// How many channels the sound has. Nothing when there is none.
    pub channels: Option<u64>,
    /// How the sound is packed.
    pub voice: String,
    /// In seconds.
    pub length: f64,
}

#[derive(Debug, Clone)]
pub struct Film {
    /// Its number among the streams of the file.
    pub index: u64,
    pub codec: String,
    pub pixels: String,
    /// As it is shown: upright, and with square pixels.
    pub width: f64,
    pub height: f64,
    pub fps: f64,
    /// More brightness than a page can show.
    pub hdr: bool,
    /// The file does not say how its colours were packed.
    pub vague: bool,
    /// When each frame starts, in the order they are shown.
    pub times: Vec<f64>,
}

impl Film {
    pub fn has_alpha(&self) -> bool {
        ["yuva", "rgba", "bgra", "argb", "abgr", "gbrap", "ya"].iter().any(|start| self.pixels.starts_with(start))
    }

    /// The colours were already multiplied by alpha, as editors for macOS save them.
    pub fn is_multiplied(&self) -> bool {
        self.has_alpha() && self.codec == "prores"
    }

    /// The number of the frame on screen at `time`.
    pub fn frame_at(&self, time: f64) -> usize {
        // Times are written down with a little rounding.
        self.times.partition_point(|start| *start <= time + 0.0005).saturating_sub(1)
    }

    /// Starts reading with this frame, and not with one before it.
    pub fn seek(&self, command: &mut Command, frame: usize) {
        if frame > 0 {
            let gap = self.times[frame] - self.times[frame - 1];
            command.args(["-seek_timestamp", "1", "-ss", &format!("{:.6}", self.times[frame] - gap / 2.0)]);
        }
    }

    pub fn size(&self, longest: u32) -> (usize, usize) {
        let shrink = if longest == 0 { 1.0 } else { (f64::from(longest) / self.width.max(self.height)).min(1.0) };
        let side = |side: f64| (side * shrink).round().max(1.0) as usize;
        (side(self.width), side(self.height))
    }

    /// Steps that bring a frame to this size, with the colours that a page shows.
    pub fn steps(&self, (width, height): (usize, usize)) -> String {
        let mut steps = String::new();
        if self.hdr {
            steps.push_str("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv444p,");
        }
        // Small videos from before HD have other colours. Files that say nothing go by their size.
        let guess = if self.vague && !self.hdr && self.pixels.starts_with("yuv") {
            format!(":in_color_matrix={}", if self.height.min(self.width) >= 720.0 { "bt709" } else { "bt601" })
        } else {
            String::new()
        };
        steps.push_str(&format!("scale={width}:{height}:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp{guess}"));
        steps
    }
}

/// Looks into a file. The answer is kept until the file changes, because every frame asks for it.
pub fn about(path: &Path) -> Result<Arc<About>, String> {
    type Known = HashMap<(PathBuf, u64, Option<SystemTime>), Arc<About>>;
    static KNOWN: OnceLock<Mutex<Known>> = OnceLock::new();
    let info = fs::metadata(path).map_err(|error| crate::explain(&error))?;
    let key = (path.to_path_buf(), info.len(), info.modified().ok());
    let known = || KNOWN.get_or_init(Mutex::default).lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(about) = known().get(&key) {
        return Ok(about.clone());
    }
    let about = Arc::new(look_into(path)?);
    let mut known = known();
    if known.len() > 200 {
        known.clear();
    }
    known.insert(key, about.clone());
    Ok(about)
}

fn look_into(path: &Path) -> Result<About, String> {
    let said = run(tool("ffprobe").args(["-v", "error", "-show_streams", "-show_format", "-of", "json"]).arg(path))?;
    let said: Value = serde_json::from_slice(&said).map_err(|_| "Something went wrong with this file.")?;
    let streams = said["streams"].as_array().cloned().unwrap_or_default();
    let is = |stream: &Value, kind: &str| stream["codec_type"] == kind;
    // The cover of an album is also a picture.
    let film = streams.iter().find(|stream| is(stream, "video") && stream["disposition"]["attached_pic"] != 1);
    let film = film.map(|stream| film_in(path, stream)).transpose()?;
    let length = said["format"]["duration"].as_str().and_then(|text| text.parse().ok()).unwrap_or(0.0);
    let voice = streams.iter().find(|stream| is(stream, "audio")).and_then(|stream| stream["codec_name"].as_str()).unwrap_or_default().to_owned();
    Ok(About { film, voice, channels: streams.iter().find(|stream| is(stream, "audio")).map(|stream| stream["channels"].as_u64().unwrap_or(2)), length })
}

fn film_in(path: &Path, stream: &Value) -> Result<Film, String> {
    let text = |name: &str| stream[name].as_str().unwrap_or_default().to_owned();
    let part = |name: &str, sign: char| {
        let text = text(name);
        let (a, b) = text.split_once(sign)?;
        Some(a.parse::<f64>().ok()? / b.parse::<f64>().ok()?).filter(|value| value.is_finite() && *value > 0.0)
    };
    let index = stream["index"].as_u64().unwrap_or(0);
    let side = |name: &str| stream[name].as_f64().filter(|side| *side > 0.0).ok_or("There is no picture in this file.");
    let (mut width, mut height) = (side("width")? * part("sample_aspect_ratio", ':').unwrap_or(1.0), side("height")?);
    let turned = stream["side_data_list"].as_array().into_iter().flatten().find_map(|data| data["rotation"].as_f64()).unwrap_or(0.0);
    if (turned / 90.0).round() as i64 % 2 != 0 {
        (width, height) = (height, width);
    }
    let times = match frames::read(path) {
        Some(frames) => frames.times,
        None => packet_times(path, index)?,
    };
    if times.is_empty() {
        return Err("There is no picture in this file.".into());
    }
    let space = text("color_space");
    Ok(Film {
        index,
        codec: text("codec_name"),
        pixels: text("pix_fmt"),
        width,
        height,
        fps: part("avg_frame_rate", '/').or(part("r_frame_rate", '/')).unwrap_or(30.0),
        hdr: matches!(text("color_transfer").as_str(), "smpte2084" | "arib-std-b67"),
        vague: space.is_empty() || space == "unknown",
        times,
    })
}

/// For files that are no MP4 or MOV.
fn packet_times(path: &Path, index: u64) -> Result<Vec<f64>, String> {
    let said = run(tool("ffprobe").args(["-v", "error", "-select_streams", &index.to_string(), "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(path))?;
    let mut times: Vec<f64> = String::from_utf8_lossy(&said).lines().filter_map(|line| line.trim_end_matches(',').trim().parse().ok()).collect();
    times.sort_by(f64::total_cmp);
    Ok(times)
}

#[cfg(test)]
mod tests;

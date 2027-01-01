//! Reads sound files, and packs the mix.

use super::{about, ffmpeg, run};
use crate::encode::Format;
use crate::sound::{wav, RATE};
use std::fs;
use std::path::{Path, PathBuf};

/// A piece of a sound or video file, played at `rate` times its speed. The pitch stays the same.
pub fn decode(path: &Path, from: f64, length: f64, rate: f64) -> Result<Vec<f32>, String> {
    let Some(channels) = about(path)?.channels else { return Ok(Vec::new()) };
    let mut command = ffmpeg();
    if from > 0.0 {
        command.args(["-ss", &format!("{from:.6}")]);
    }
    if length < 1e9 {
        command.args(["-t", &format!("{length:.6}")]);
    }
    // A sound that starts late in its file, or has a gap, is silent there and doesn't jump.
    let mut steps = format!("aresample={RATE}:async=1:first_pts=0,aformat=sample_fmts=flt");
    if channels == 1 {
        // Otherwise one channel gets quieter on its way to two.
        steps.push_str(",pan=stereo|c0=c0|c1=c0");
    }
    for step in speeds(rate) {
        steps.push_str(&format!(",atempo={step:.6}"));
    }
    command.arg("-i").arg(path).args(["-map", "0:a:0", "-af", &steps, "-ac", "2", "-ar", &RATE.to_string(), "-f", "f32le", "pipe:1"]);
    let bytes = run(&mut command)?;
    Ok(bytes.chunks_exact(4).map(|four| f32::from_le_bytes([four[0], four[1], four[2], four[3]])).collect())
}

/// A large change of speed, in steps that each sound good.
fn speeds(rate: f64) -> Vec<f64> {
    if (rate - 1.0).abs() < 1e-9 {
        return Vec::new();
    }
    let count = rate.log2().abs().ceil().max(1.0);
    vec![rate.powf(1.0 / count); count as usize]
}

/// Writes the kinds of file that need more than a WAV.
pub fn pack(samples: &[f32], path: &Path, format: Format) -> Result<(), String> {
    let how: &[&str] = match format {
        Format::Mp3 => &["-c:a", "libmp3lame", "-b:a", "320k"],
        Format::M4a => &["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"],
        _ => &["-c:a", "flac"],
    };
    let plain = path.with_extension("wav-part");
    let done = wav(samples).and_then(|bytes| fs::write(&plain, bytes).map_err(|error| crate::explain(&error))).and_then(|()| {
        run(ffmpeg().args(["-f", "wav", "-i"]).arg(&plain).args(how).arg(path)).map(|_| ()).map_err(|problem| format!("The sound could not be packed. {problem}"))
    });
    let _ = fs::remove_file(&plain);
    done
}

/// The finished mix.
pub struct Track(Vec<f32>);

impl Track {
    pub fn new(samples: Vec<f32>) -> Result<Self, String> {
        Ok(Self(samples))
    }

    /// Leaves it in a file, for the encoder.
    pub fn save(self, path: &Path) -> Result<PathBuf, String> {
        let bytes: Vec<u8> = self.0.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        fs::write(path, bytes).map_err(|error| crate::explain(&error))?;
        Ok(path.into())
    }
}

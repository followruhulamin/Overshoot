//! Still pictures of exact frames.

use super::{about, ffmpeg, run};
use crate::footage::straighten;
use crate::still::Still;
use std::path::Path;

pub fn shoot(video: &Path, time: f64, longest: u32, exact: bool) -> Result<Still, String> {
    let about = about(video)?;
    let film = about.film.as_ref().ok_or("There is no picture in this file.")?;
    let (width, height) = film.size(longest);
    let wanted = film.frame_at(time);
    // The list of frames can be longer than what is really in a damaged file.
    for frame in (0..=wanted).rev().take(4) {
        let mut command = ffmpeg();
        if exact {
            film.seek(&mut command, frame);
        } else {
            // The key frame before it.
            command.args(["-noaccurate_seek", "-ss", &format!("{:.6}", time.max(0.0))]);
        }
        command.arg("-i").arg(video).args(["-map", &format!("0:{}", film.index), "-frames:v", "1", "-vf", &film.steps((width, height)), "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"]);
        let mut rgba = run(&mut command)?;
        if rgba.len() != width * height * 4 {
            continue;
        }
        if film.is_multiplied() {
            straighten(&mut rgba);
        }
        return Ok(Still { width, height, time: film.times[frame], rgba });
    }
    Err("There is no picture at this moment.".into())
}

//! Makes the copy of a video that is quick to jump around in, and that the window can play.

use super::{about, ffmpeg, run, Film};
use crate::os::room_on;
use crate::proxy::{MOST_COPIES, SPARE, STEP};
use std::path::Path;

/// The kinds of file a copy can be. Only the second one can be see-through, and the last one is sound.
pub const KINDS: &[&str] = &["mp4", "webm", "flac"];

fn film(video: &Path) -> Option<Film> {
    about(video).ok()?.film.clone()
}

pub fn kind(video: &Path) -> &'static str {
    KINDS[usize::from(film(video).is_some_and(|film| film.has_alpha()))]
}

/// Whether the window can only show a copy. The browser in Windows plays what websites use, and not
/// what cameras and editors make: HEVC only works on some computers, and ProRes nowhere.
pub fn needs_copy(video: &Path) -> bool {
    film(video).is_some_and(|film| match film.codec.as_str() {
        "h264" => !matches!(film.pixels.as_str(), "yuv420p" | "yuvj420p"),
        "vp8" | "vp9" | "av1" => false,
        _ => true,
    })
}

/// What a page gets in the place of a file that the browser can't even open, or nothing when it can.
/// For a video that is a black one of the same size and length, and it takes no time to make: a page
/// needs to know those, and the pictures come from elsewhere. Sound is there as a whole.
pub fn stand_in_kind(file: &Path) -> Option<&'static str> {
    if needs_copy(file) {
        return Some("mp4");
    }
    let about = about(file).ok()?;
    let apple = file.extension().is_some_and(|end| ["aif", "aiff", "aifc", "caf"].iter().any(|known| end.eq_ignore_ascii_case(known)));
    (about.film.is_none() && about.channels.is_some() && (apple || about.voice == "alac")).then_some("flac")
}

pub fn stand_in(file: &Path, target: &Path) -> Result<(), String> {
    let about = about(file)?;
    let mut command = ffmpeg();
    let Some(film) = &about.film else {
        return run(command.arg("-i").arg(file).args(["-map", "0:a:0", "-c:a", "flac"]).arg(target)).map(|_| ());
    };
    let (width, height) = film.size(0);
    // About one picture per second, and exactly as long as the other.
    let count = about.length.ceil().max(1.0);
    let rate = format!("{}/{}", count * 10_000.0, (about.length * 10_000.0).round().max(1.0));
    let black = format!("color=black:size={}x{}:rate={rate}", width.next_multiple_of(2), height.next_multiple_of(2));
    command.args(["-f", "lavfi", "-i", &black, "-frames:v", &count.to_string(), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "90000"]);
    run(command.arg(target)).map(|_| ())
}

pub fn copy(video: &Path, target: &Path, folder: &Path) -> Result<(), String> {
    let about = about(video)?;
    let film = about.film.as_ref().ok_or("There is no picture in this file.")?;
    // These can't have an odd number of pixels.
    let (width, height) = film.size(0);
    let (width, height) = (width.next_multiple_of(2), height.next_multiple_of(2));
    if width.max(height) > 4096 || width.min(height) > 2304 {
        return Err("It is too large for H.264.".into());
    }
    let bits = (width as f64 * height as f64 * film.fps.clamp(1.0, 120.0) * 0.15).max(2_000_000.0);
    let expected = ((bits + 256_000.0) / 8.0 * about.length) as u64;
    if expected > MOST_COPIES / 2 || room_on(folder) < expected + SPARE {
        return Err("There is not enough room on the disk.".into());
    }
    let clear = film.has_alpha();
    let mut steps = film.steps((width, height));
    if film.is_multiplied() {
        steps.push_str(",format=gbrap,unpremultiply=inplace=1");
    }
    steps.push_str(if clear { ",scale=out_color_matrix=bt709:out_range=tv,format=yuva420p" } else { ",scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" });
    steps.push_str(",setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709");

    let mut command = ffmpeg();
    command.arg("-i").arg(video).args(["-map", &format!("0:{}", film.index), "-map", "0:a:0?", "-fps_mode", "passthrough", "-vf", &steps]);
    command.args(["-b:v", &(bits as i64).to_string(), "-force_key_frames", &format!("expr:gte(t,n_forced*{STEP})")]);
    if clear {
        command.args(["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "6", "-row-mt", "1", "-auto-alt-ref", "0", "-c:a", "libopus", "-b:a", "256k"]);
    } else {
        command.args(["-c:v", "libx264", "-preset", "veryfast", "-bf", "0", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"]);
    }
    run(command.args(["-ac", "2"]).arg(target)).map(|_| ())
}

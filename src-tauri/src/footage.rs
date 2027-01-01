//! Exact frames of videos, for the pages of a render.
//!
//! A render asks for one frame after the other, so a video is decoded once, from front to back.
//! Taking a still picture of every frame gives the same result, but starts over each time.

use crate::os::footage::Film;
use crate::still;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

/// Decoding on for this long, in seconds, is quicker than starting again somewhere else.
pub const NEAR: f64 = 3.0;

/// The videos a render is showing, each at the frame it is at.
#[derive(Default)]
pub struct Projector(Mutex<Vec<Reel>>);

impl Projector {
    fn lock(&self) -> MutexGuard<'_, Vec<Reel>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn clear(&self) {
        self.lock().clear();
    }
}

/// The frame on screen at `time`: its width and height (u32), when it starts (f64), then RGBA.
/// `longest` limits the longer side, in pixels.
pub fn frame(app: &AppHandle, file: &Path, time: f64, longest: u32) -> Result<Vec<u8>, String> {
    let projector = app.state::<Projector>();
    // Taken out while it is in use, so several videos can be decoded at the same time.
    let mut reel = {
        let mut reels = projector.lock();
        let known = reels.iter().position(|reel| reel.path == file && reel.longest == longest && reel.is_near(time));
        known.map(|at| reels.remove(at))
    }
    .map_or_else(|| Reel::open(file, time, longest), Ok)?;
    let picture = reel.show(time)?;
    let mut reels = projector.lock();
    reels.push(reel);
    if reels.len() > 8 {
        reels.remove(0);
    }
    Ok(picture)
}

struct Reel {
    path: PathBuf,
    longest: u32,
    film: Option<Film>,
}

impl Reel {
    fn open(path: &Path, time: f64, longest: u32) -> Result<Self, String> {
        let film = Film::open(path, time, longest)?;
        Ok(Self { path: path.into(), longest, film })
    }

    fn is_near(&self, time: f64) -> bool {
        self.film.as_ref().is_none_or(|film| film.is_near(time))
    }

    fn show(&mut self, time: f64) -> Result<Vec<u8>, String> {
        let Some(film) = &mut self.film else {
            let still = still::take(&self.path, time, self.longest)?;
            return Ok([&head(still.width, still.height, still.time)[..], &still.rgba].concat());
        };
        film.show(time)
    }
}

pub fn head(width: usize, height: usize, time: f64) -> [u8; 16] {
    let mut head = [0; 16];
    head[..4].copy_from_slice(&(width as u32).to_le_bytes());
    head[4..8].copy_from_slice(&(height as u32).to_le_bytes());
    head[8..].copy_from_slice(&time.to_le_bytes());
    head
}

/// A page wants the full colour of a pixel, however see-through it is.
pub fn straighten(rgba: &mut [u8]) {
    for pixel in rgba.chunks_exact_mut(4).filter(|pixel| pixel[3] > 0 && pixel[3] < 255) {
        for at in 0..3 {
            pixel[at] = (u32::from(pixel[at]) * 255 / u32::from(pixel[3])).min(255) as u8;
        }
    }
}

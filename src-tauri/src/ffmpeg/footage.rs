//! Decodes a video from front to back, one frame at a time.

use super::{about, absent, complaints, ffmpeg, About};
use crate::footage::{head, straighten, NEAR};
use std::io::Read;
use std::path::Path;
use std::process::Child;
use std::sync::Arc;
use std::thread::JoinHandle;

pub struct Film {
    child: Child,
    said: Option<JoinHandle<String>>,
    about: Arc<About>,
    size: (usize, usize),
    /// The number of the frame that comes next.
    next: usize,
    /// When the frame in `now` starts. Nothing before the first one.
    time: Option<f64>,
    /// The frame as the page gets it, with 16 bytes in front.
    now: Vec<u8>,
}

impl Film {
    /// Always there: every video can be read this way.
    pub fn open(path: &Path, time: f64, longest: u32) -> Result<Option<Self>, String> {
        let about = about(path)?;
        let film = about.film.as_ref().ok_or("There is no picture in this file.")?;
        let (first, size) = (film.frame_at(time), film.size(longest));
        let mut command = ffmpeg();
        film.seek(&mut command, first);
        command.arg("-i").arg(path).args(["-map", &format!("0:{}", film.index), "-fps_mode", "passthrough", "-vf", &film.steps(size), "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"]);
        let mut child = command.spawn().map_err(absent)?;
        let said = Some(complaints(child.stderr.take()));
        Ok(Some(Self { child, said, about, size, next: first, time: None, now: vec![0; 16 + size.0 * size.1 * 4] }))
    }

    pub fn is_near(&self, time: f64) -> bool {
        self.time.is_some_and(|now| (now - 0.0005..now + NEAR).contains(&time))
    }

    pub fn show(&mut self, time: f64) -> Result<Vec<u8>, String> {
        let about = self.about.clone();
        let film = about.film.as_ref().ok_or("There is no picture in this file.")?;
        let wanted = film.frame_at(time);
        while self.next <= wanted {
            let mut fresh = vec![0; self.now.len()];
            let pipe = self.child.stdout.as_mut().ok_or("The video can’t be read.")?;
            if pipe.read_exact(&mut fresh[16..]).is_err() {
                // The end of the film is no mistake: the last frame stays. A broken file is.
                if self.time.is_some() {
                    self.next = usize::MAX;
                    break;
                }
                let said = self.said.take().and_then(|said| said.join().ok());
                return Err(said.unwrap_or_else(|| "There is no picture in this file.".into()));
            }
            self.now = fresh;
            let start = film.times[self.next];
            self.time = Some(start);
            self.now[..16].copy_from_slice(&head(self.size.0, self.size.1, start));
            if self.next == wanted && film.is_multiplied() {
                straighten(&mut self.now[16..]);
            }
            self.next += 1;
        }
        Ok(self.now.clone())
    }
}

impl Drop for Film {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

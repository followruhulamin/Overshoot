//! Takes still pictures of exact frames with the video engine of the system.
//!
//! The web player in the window can't be trusted with this. Right after a pause or a jump, a
//! picture taken from it can still hold an older frame than the one on screen.

use crate::os::still::shoot;
use std::path::Path;

pub struct Still {
    pub width: usize,
    pub height: usize,
    /// When the frame in the picture starts, so the caller can check it got the right one.
    pub time: f64,
    /// Four bytes per pixel: red, green, blue and a solid alpha.
    pub rgba: Vec<u8>,
}

impl Still {
    /// How the window gets it: width and height (u32), its start time (f64), then RGBA.
    pub fn bytes(&self) -> Vec<u8> {
        [&(self.width as u32).to_le_bytes()[..], &(self.height as u32).to_le_bytes(), &self.time.to_le_bytes(), &self.rgba].concat()
    }
}

/// The frame on screen at `time`. `longest` limits the longer side in pixels, 0 means full size.
pub fn take(video: &Path, time: f64, longest: u32) -> Result<Still, String> {
    shoot(video, time, longest, true)
}

/// A frame that is quick to reach, near `time`.
pub fn near(video: &Path, time: f64, longest: u32) -> Result<Still, String> {
    shoot(video, time, longest, false)
}

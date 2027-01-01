//! Everything that is made for Windows. `mac/` has the same parts for macOS. Video and sound go by
//! way of ffmpeg, which comes with the installer.

pub mod capture;
pub mod fonts;
mod system;

pub use crate::ffmpeg::{encode, footage, proxy, sound, still};
pub use system::*;

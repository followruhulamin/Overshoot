//! Everything that is made for macOS, with the frameworks that come with it. `windows/` has the same
//! parts for Windows.

pub mod capture;
pub mod encode;
pub mod fonts;
pub mod footage;
mod media;
pub mod proxy;
pub mod sound;
pub mod still;
mod system;

pub use system::*;

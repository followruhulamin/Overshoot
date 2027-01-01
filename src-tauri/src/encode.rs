//! What a render can be saved as, and how its frames follow each other. The writing itself is done by
//! the system this runs on.

pub use crate::os::encode::{Encoder, Picture};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Format {
    /// Plays everywhere.
    H264,
    /// The same quality in half the size, for newer devices.
    Hevc,
    /// For more editing in another app.
    Prores,
    /// The same, with a see-through background.
    ProresAlpha,
    /// Moving pictures without sound, for web pages and messages.
    Gif,
    Apng,
    /// Only the sound.
    Wav,
    Mp3,
    M4a,
    Flac,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::H264 | Self::Hevc => "mp4",
            Self::Prores | Self::ProresAlpha => "mov",
            Self::Gif => "gif",
            // Apps that don't know about the movement still open it as a picture.
            Self::Apng => "png",
            Self::Wav => "wav",
            Self::Mp3 => "mp3",
            Self::M4a => "m4a",
            Self::Flac => "flac",
        }
    }

    pub fn is_clear(self) -> bool {
        self == Self::ProresAlpha
    }

    pub fn is_animation(self) -> bool {
        matches!(self, Self::Gif | Self::Apng)
    }

    pub fn is_sound(self) -> bool {
        matches!(self, Self::Wav | Self::Mp3 | Self::M4a | Self::Flac)
    }
}

/// Frames per second as a fraction, because 29.97 is really 30000/1001.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rate {
    pub ticks: i32,
    pub frame: i64,
}

impl Rate {
    pub fn of(fps: f64) -> Self {
        for whole in [24, 30, 48, 60, 120] {
            if (fps - f64::from(whole) * 1000.0 / 1001.0).abs() < 0.005 {
                return Self { ticks: whole * 1000, frame: 1001 };
            }
        }
        let ticks = (fps * 1000.0).round() as i32;
        Self { ticks, frame: 1000 }
    }

    pub fn fps(self) -> f64 {
        f64::from(self.ticks) / self.frame as f64
    }

    /// How long a frame is, as a fraction of a second with small numbers.
    pub fn frame_length(self) -> (u16, u16) {
        let (mut a, mut b) = (self.frame, i64::from(self.ticks));
        while b != 0 {
            (a, b) = (b, a % b);
        }
        match (u16::try_from(self.frame / a), u16::try_from(i64::from(self.ticks) / a)) {
            (Ok(count), Ok(per)) => (count, per),
            _ => ((10_000.0 / self.fps()).round() as u16, 10_000),
        }
    }

    /// When a frame starts, in seconds.
    pub fn at(self, frame: usize) -> f64 {
        (frame as i64 * self.frame) as f64 / f64::from(self.ticks)
    }
}

/// How many bits a pixel gets. Motion design has large even areas, but also hard edges and thin
/// lines, and those are what falls apart first.
pub fn bits(format: Format) -> f64 {
    if format == Format::Hevc {
        0.14
    } else {
        0.24
    }
}

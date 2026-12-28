//! Takes still pictures of exact frames with macOS's own video engine.
//!
//! The web player in the window can't be trusted with this. Right after a pause or a jump, a
//! picture taken from it can still hold an older frame than the one on screen.

use objc2::rc::autoreleasepool;
use objc2_av_foundation::{AVAssetImageGenerator, AVURLAsset};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{kCGColorSpaceCoreMedia709, CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo};
use objc2_core_media::{kCMTimeZero, CMTime};
use objc2_foundation::{NSString, NSURL};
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

fn shoot(video: &Path, time: f64, longest: u32, exact: bool) -> Result<Still, String> {
    autoreleasepool(|_| {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&video.to_string_lossy()));
        let mut actual = unsafe { kCMTimeZero };
        // SAFETY: plain calls into AVFoundation, all on objects that live until the end of this
        // block. Everything here may be used away from the main thread.
        let image = unsafe {
            let asset = AVURLAsset::URLAssetWithURL_options(&url, None);
            let generator = AVAssetImageGenerator::assetImageGeneratorWithAsset(&asset);
            // Turn phone videos upright, as the player does.
            generator.setAppliesPreferredTrackTransform(true);
            // Without this the engine picks a nearby frame that is quicker to reach.
            if exact {
                generator.setRequestedTimeToleranceBefore(kCMTimeZero);
                generator.setRequestedTimeToleranceAfter(kCMTimeZero);
            }
            generator.setMaximumSize(CGSize::new(longest.into(), longest.into()));
            #[allow(deprecated)] // The replacement needs macOS 13 callbacks and does the same.
            generator.copyCGImageAtTime_actualTime_error(CMTime::with_seconds(time, 1_000_000), &mut actual)
        }
        .map_err(|error| error.localizedDescription().to_string())?;

        let (width, height) = (CGImage::width(Some(&image)), CGImage::height(Some(&image)));
        let mut rgba = vec![0; width * height * 4];
        // SAFETY: the context writes into `rgba`, which has exactly the size described here and
        // outlives the context.
        unsafe {
            // Keep the colour values that are stored in the video. macOS shows video a little
            // lighter than that, but these are the values from the design (#1c7ed6 stays
            // #1c7ed6), and the ones the agent gets from its own video tools.
            let stored = CGColorSpace::with_name(Some(kCGColorSpaceCoreMedia709));
            let layout = CGImageAlphaInfo::NoneSkipLast.0;
            let canvas = CGBitmapContextCreate(rgba.as_mut_ptr().cast(), width, height, 8, width * 4, stored.as_deref(), layout)
                .ok_or("There is not enough memory for this picture.")?;
            let whole = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(width as f64, height as f64));
            CGContext::draw_image(Some(&canvas), whole, Some(&image));
        }
        for pixel in rgba.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        Ok(Still { width, height, time: unsafe { actual.seconds() }, rgba })
    })
}

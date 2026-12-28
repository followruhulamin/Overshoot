//! Exact frames of videos, for the pages of a render.
//!
//! A render asks for one frame after the other, so a video is decoded once, from front to back.
//! Taking a still picture of every frame gives the same result, but starts over each time.

use crate::media::{asset, name, number, said, settings};
use crate::still;
use objc2::rc::{autoreleasepool, Retained};
use objc2_av_foundation::{
    AVAssetReader, AVAssetReaderTrackOutput, AVAssetTrack, AVMediaCharacteristicContainsAlphaChannel, AVMediaCharacteristicContainsHDRVideo, AVMediaCharacteristicUsesWideGamutColorSpace, AVMediaTypeVideo,
};
use objc2_core_foundation::{CFRetained, CGAffineTransform};
use objc2_core_media::{kCMTimePositiveInfinity, CMSampleBuffer, CMTime, CMTimeRange};
use objc2_core_video::{
    kCVImageBufferAlphaChannelModeKey, kCVImageBufferAlphaChannelMode_StraightAlpha, kCVPixelBufferHeightKey, kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey, kCVPixelFormatType_32BGRA, CVBuffer,
    CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

/// Decoding on for this long, in seconds, is quicker than starting again somewhere else.
const NEAR: f64 = 3.0;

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

struct Film {
    reader: Retained<AVAssetReader>,
    output: Retained<AVAssetReaderTrackOutput>,
    clear: bool,
    now: Option<Shot>,
    next: Option<Shot>,
}

struct Shot {
    time: f64,
    sample: Retained<CMSampleBuffer>,
}

// SAFETY: a reel is used by one thread at a time, and that is all AVFoundation asks for.
unsafe impl Send for Film {}

impl Reel {
    fn open(path: &Path, time: f64, longest: u32) -> Result<Self, String> {
        let film = autoreleasepool(|_| Film::open(path, time, longest))?;
        Ok(Self { path: path.into(), longest, film })
    }

    fn is_near(&self, time: f64) -> bool {
        self.film.as_ref().is_none_or(|film| film.now.as_ref().is_some_and(|now| (now.time..now.time + NEAR).contains(&time)))
    }

    fn show(&mut self, time: f64) -> Result<Vec<u8>, String> {
        let Some(film) = &mut self.film else {
            let still = still::take(&self.path, time, self.longest)?;
            return Ok([&head(still.width, still.height, still.time)[..], &still.rgba].concat());
        };
        autoreleasepool(|_| film.show(time))
    }
}

fn head(width: usize, height: usize, time: f64) -> [u8; 16] {
    let mut head = [0; 16];
    head[..4].copy_from_slice(&(width as u32).to_le_bytes());
    head[4..8].copy_from_slice(&(height as u32).to_le_bytes());
    head[8..].copy_from_slice(&time.to_le_bytes());
    head
}

impl Film {
    /// `None` for a video that needs more than decoding: one that lies on its side, as phones
    /// record them, or with more colours than a page can show. Those go by way of stills.
    fn open(path: &Path, time: f64, longest: u32) -> Result<Option<Self>, String> {
        let asset = asset(path);
        // SAFETY: plain calls into AVFoundation on objects that this function owns. The constants
        // exist on every version of macOS that Overshoot runs on.
        unsafe {
            #[allow(deprecated)] // The replacement only adds waiting for files on the internet.
            let tracks = asset.tracksWithMediaType(AVMediaTypeVideo.expect("part of macOS"));
            let Some(track) = tracks.firstObject() else { return Err("There is no picture in this file.".into()) };
            let has = |what: Option<&'static objc2_av_foundation::AVMediaCharacteristic>| what.is_some_and(|what| track.hasMediaCharacteristic(what));
            let turned = !is_upright(&track);
            if turned || has(AVMediaCharacteristicContainsHDRVideo) || has(AVMediaCharacteristicUsesWideGamutColorSpace) {
                return Ok(None);
            }
            let size = track.naturalSize();
            let shrink = if longest == 0 { 1.0 } else { (f64::from(longest) / size.width.max(size.height)).min(1.0) };
            let output = AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(
                &track,
                Some(&settings(&[
                    (name(kCVPixelBufferPixelFormatTypeKey), number(kCVPixelFormatType_32BGRA)),
                    (name(kCVPixelBufferWidthKey), number((size.width * shrink).round().max(1.0) as i64)),
                    (name(kCVPixelBufferHeightKey), number((size.height * shrink).round().max(1.0) as i64)),
                ])),
            );
            output.setAlwaysCopiesSampleData(false);
            let reader = AVAssetReader::assetReaderWithAsset_error(&asset).map_err(|error| said(Some(error)))?;
            reader.addOutput(&output);
            // A little early, to be sure that the frame which is already showing at `time` is there.
            let start = CMTime::with_seconds((time - 0.5).max(0.0), 90_000);
            reader.setTimeRange(CMTimeRange::new(start, kCMTimePositiveInfinity));
            if !reader.startReading() {
                return Err(said(reader.error()));
            }
            let mut film = Self { reader, output, clear: has(AVMediaCharacteristicContainsAlphaChannel), now: None, next: None };
            film.next = film.read()?;
            Ok(Some(film))
        }
    }

    fn read(&self) -> Result<Option<Shot>, String> {
        // SAFETY: as above. Samples stay valid for as long as they are kept.
        unsafe {
            while let Some(sample) = self.output.copyNextSampleBuffer() {
                // Some files have samples without a picture, to mark a change or an empty spot.
                if sample.image_buffer().is_some() {
                    return Ok(Some(Shot { time: sample.output_presentation_time_stamp().seconds(), sample }));
                }
            }
            // The end of the film is no mistake. A broken file is.
            self.reader.error().map_or(Ok(None), |error| Err(said(Some(error))))
        }
    }

    fn show(&mut self, time: f64) -> Result<Vec<u8>, String> {
        while self.next.as_ref().is_some_and(|next| next.time <= time || self.now.is_none()) {
            self.now = self.next.take();
            self.next = self.read()?;
        }
        let now = self.now.as_ref().ok_or("There is no picture in this file.")?;
        // SAFETY: `read` only returns samples with a picture.
        let picture = unsafe { now.sample.image_buffer() }.ok_or("There is no picture in this frame.")?;
        Ok(rgba(&picture, now.time, self.clear))
    }
}

fn is_upright(track: &AVAssetTrack) -> bool {
    // SAFETY: only reads a property.
    let CGAffineTransform { a, b, c, d, .. } = unsafe { track.preferredTransform() };
    (a, b, c, d) == (1.0, 0.0, 0.0, 1.0)
}

fn rgba(picture: &CFRetained<CVBuffer>, time: f64, clear: bool) -> Vec<u8> {
    let (width, height) = (CVPixelBufferGetWidth(picture), CVPixelBufferGetHeight(picture));
    let mut bytes = vec![0; 16 + width * height * 4];
    bytes[..16].copy_from_slice(&head(width, height, time));
    // SAFETY: between the lock and the unlock the pixels stay where they are, and there are
    // `height` rows of at least `width` pixels.
    unsafe {
        CVPixelBufferLockBaseAddress(picture, CVPixelBufferLockFlags::ReadOnly);
        let (start, stride) = (CVPixelBufferGetBaseAddress(picture).cast::<u8>(), CVPixelBufferGetBytesPerRow(picture));
        for (y, row) in bytes[16..].chunks_exact_mut(width * 4).enumerate() {
            let from = std::slice::from_raw_parts(start.add(y * stride), width * 4);
            for (to, from) in row.chunks_exact_mut(4).zip(from.chunks_exact(4)) {
                to.copy_from_slice(&[from[2], from[1], from[0], if clear { from[3] } else { 255 }]);
            }
        }
        CVPixelBufferUnlockBaseAddress(picture, CVPixelBufferLockFlags::ReadOnly);
    }
    if clear && !is_straight(picture) {
        // A page wants the full colour of a pixel, however see-through it is.
        for pixel in bytes[16..].chunks_exact_mut(4).filter(|pixel| pixel[3] > 0 && pixel[3] < 255) {
            for at in 0..3 {
                pixel[at] = (u32::from(pixel[at]) * 255 / u32::from(pixel[3])).min(255) as u8;
            }
        }
    }
    bytes
}

fn is_straight(picture: &CVBuffer) -> bool {
    // SAFETY: the mode is a string, and it is only compared.
    unsafe {
        let mode = picture.attachment(kCVImageBufferAlphaChannelModeKey, std::ptr::null_mut());
        mode.is_some_and(|mode| mode.downcast_ref::<objc2_core_foundation::CFString>().is_some_and(|mode| *mode == *kCVImageBufferAlphaChannelMode_StraightAlpha))
    }
}

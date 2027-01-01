//! Writes the video file, with the encoders that come with every Mac.

use super::media::{address, any, name, number, said, settings, Settings};
use super::sound::Track;
use crate::encode::{bits, Format, Rate};
use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::Message;
use objc2_av_foundation::{
    AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor, AVAssetWriterStatus, AVFileTypeMPEG4, AVFileTypeQuickTimeMovie, AVMediaTypeAudio, AVMediaTypeVideo, AVVideoAverageBitRateKey,
    AVVideoCodecKey, AVVideoCodecTypeAppleProRes422HQ, AVVideoCodecTypeAppleProRes4444, AVVideoCodecTypeH264, AVVideoCodecTypeHEVC, AVVideoColorPrimariesKey, AVVideoColorPrimaries_ITU_R_709_2,
    AVVideoColorPropertiesKey, AVVideoCompressionPropertiesKey, AVVideoExpectedSourceFrameRateKey, AVVideoHeightKey, AVVideoMaxKeyFrameIntervalKey, AVVideoProfileLevelH264HighAutoLevel, AVVideoProfileLevelKey,
    AVVideoTransferFunctionKey, AVVideoTransferFunction_ITU_R_709_2, AVVideoWidthKey, AVVideoYCbCrMatrixKey, AVVideoYCbCrMatrix_ITU_R_709_2,
};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{kCMTimeZero, CMTime};
use objc2_core_video::{
    kCVImageBufferAlphaChannelModeKey, kCVImageBufferAlphaChannelMode_PremultipliedAlpha, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, kCVImageBufferTransferFunctionKey,
    kCVImageBufferTransferFunction_ITU_R_709_2, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, kCVPixelBufferHeightKey, kCVPixelBufferIOSurfacePropertiesKey, kCVPixelBufferPixelFormatTypeKey,
    kCVPixelBufferWidthKey, kCVPixelFormatType_32BGRA, CVAttachmentMode, CVBuffer, CVPixelBufferPool,
};
use objc2_foundation::{NSDictionary, NSString};
use std::path::Path;
use std::ptr::NonNull;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

pub struct Encoder {
    writer: Retained<AVAssetWriter>,
    video: Retained<AVAssetWriterInput>,
    pictures: Retained<AVAssetWriterInputPixelBufferAdaptor>,
    pool: Retained<CVPixelBufferPool>,
    audio: Option<(Retained<AVAssetWriterInput>, Track)>,
    fps: Rate,
    clear: bool,
}

/// A picture on its way into the video: BGRA, four bytes per pixel.
pub struct Picture(pub CFRetained<CVBuffer>);

// SAFETY: these are handed from the thread that draws to the thread that encodes, and never used
// by both at the same time.
unsafe impl Send for Picture {}
unsafe impl Send for Encoder {}

/// Lets the thread that draws make its own pictures.
#[derive(Clone)]
pub struct Paper {
    pool: Retained<CVPixelBufferPool>,
    clear: bool,
}
// SAFETY: Apple allows the use of a pool from any thread.
unsafe impl Send for Paper {}
/// When a frame starts.
fn time(rate: Rate, frame: usize) -> CMTime {
    // SAFETY: only makes a number.
    unsafe { CMTime::new(frame as i64 * rate.frame, rate.ticks) }
}

impl Encoder {
    pub fn new(path: &Path, (width, height): (usize, usize), rate: Rate, format: Format, sound: Option<Track>) -> Result<Self, String> {
        autoreleasepool(|_| Self::start(path, width, height, rate, format, sound))
    }

    fn start(path: &Path, width: usize, height: usize, rate: Rate, format: Format, sound: Option<Track>) -> Result<Self, String> {
        if format == Format::H264 && (width.max(height) > 4096 || width.min(height) > 2304) {
            return Err(format!("H.264 video can’t be larger than 4096 × 2304, and this is {width} × {height}. Choose HEVC or ProRes, or a smaller size."));
        }
        let mp4 = format.extension() == "mp4";
        // SAFETY: plain calls into AVFoundation on objects that this function makes. All the
        // constants exist on every version of macOS that Overshoot runs on.
        unsafe {
            let kind = if mp4 { AVFileTypeMPEG4 } else { AVFileTypeQuickTimeMovie }.expect("part of macOS");
            let writer = AVAssetWriter::assetWriterWithURL_fileType_error(&address(path), kind).map_err(|error| said(Some(error)))?;
            writer.setShouldOptimizeForNetworkUse(mp4);

            let video = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeVideo.expect("part of macOS"), Some(&video_settings(width, height, rate, format)));
            video.setMediaTimeScale(rate.ticks);
            let nothing: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
            let pictures = AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(
                &video,
                Some(&settings(&[
                    (name(kCVPixelBufferPixelFormatTypeKey), number(kCVPixelFormatType_32BGRA)),
                    (name(kCVPixelBufferWidthKey), number(width as i64)),
                    (name(kCVPixelBufferHeightKey), number(height as i64)),
                    (name(kCVPixelBufferIOSurfacePropertiesKey), any(nothing)),
                ])),
            );
            writer.addInput(&video);

            let audio = sound.map(|track| {
                let input = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeAudio.expect("part of macOS"), Some(&sound_settings(mp4)));
                writer.addInput(&input);
                (input, track)
            });
            if !writer.startWriting() {
                return Err(said(writer.error()));
            }
            writer.startSessionAtSourceTime(kCMTimeZero);
            let pool = pictures.pixelBufferPool().ok_or("The video encoder did not start.")?;
            Ok(Self { writer, video, pictures, pool, audio, fps: rate, clear: format.is_clear() })
        }
    }

    pub fn paper(&self) -> Paper {
        Paper { pool: self.pool.clone(), clear: self.clear }
    }

    pub fn add(&mut self, frame: usize, picture: &Picture) -> Result<(), String> {
        // Sound goes a little ahead. The encoder keeps the two together in the file, and stops to
        // wait for the one that is behind.
        self.hear(self.fps.at(frame) + 1.0)?;
        self.wait(&self.video.clone())?;
        // SAFETY: the input is ready and the picture comes from its own pool.
        let added = unsafe { self.pictures.appendPixelBuffer_withPresentationTime(&picture.0, time(self.fps, frame)) };
        if added {
            Ok(())
        } else {
            Err(self.problem())
        }
    }

    /// Adds the sound up to this moment, in seconds.
    fn hear(&mut self, until: f64) -> Result<(), String> {
        let Some((input, mut track)) = self.audio.take() else { return Ok(()) };
        while let Some(piece) = track.next(until)? {
            self.wait(&input)?;
            // SAFETY: the input is ready, and pieces come in order.
            if !unsafe { input.appendSampleBuffer(&piece) } {
                return Err(self.problem());
            }
        }
        if track.is_over() {
            // Said at once. Otherwise the encoder waits for more sound, and takes no more pictures.
            // SAFETY: nothing is added to it after this.
            unsafe { input.markAsFinished() };
        } else {
            self.audio = Some((input, track));
        }
        Ok(())
    }

    fn wait(&self, input: &AVAssetWriterInput) -> Result<(), String> {
        let start = Instant::now();
        // SAFETY: only reads properties.
        while !unsafe { input.isReadyForMoreMediaData() } {
            if unsafe { self.writer.status() } != AVAssetWriterStatus::Writing {
                return Err(self.problem());
            }
            if start.elapsed() > Duration::from_secs(60) {
                return Err("The video encoder stopped working.".into());
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        Ok(())
    }

    fn problem(&self) -> String {
        // SAFETY: only reads a property.
        said(unsafe { self.writer.error() })
    }

    /// Finishes the file after this many frames.
    pub fn finish(&mut self, frames: usize) -> Result<(), String> {
        self.hear(f64::INFINITY)?;
        // SAFETY: everything has been added, and nothing is added after this.
        unsafe {
            self.video.markAsFinished();
            self.writer.endSessionAtSourceTime(time(self.fps, frames));
            let (done, wait) = channel();
            self.writer.finishWritingWithCompletionHandler(&RcBlock::new(move || {
                let _ = done.send(());
            }));
            wait.recv_timeout(Duration::from_secs(300)).map_err(|_| "The video could not be finished.")?;
            if self.writer.status() == AVAssetWriterStatus::Completed {
                Ok(())
            } else {
                Err(self.problem())
            }
        }
    }
}

impl Drop for Encoder {
    /// A video that was not finished leaves nothing behind.
    fn drop(&mut self) {
        // SAFETY: only a writer that is still at work can be cancelled.
        unsafe {
            if self.writer.status() == AVAssetWriterStatus::Writing {
                self.writer.cancelWriting();
            }
        }
    }
}

impl Paper {
    /// A new picture, marked so that the encoder keeps every colour value as it is.
    pub fn sheet(&self) -> Result<Picture, String> {
        let mut made = std::ptr::null_mut();
        // SAFETY: `made` is only used after the pool has filled it, and the picture is then ours.
        unsafe {
            CVPixelBufferPool::create_pixel_buffer(None, &self.pool, NonNull::from(&mut made));
            let picture = CFRetained::from_raw(NonNull::new(made).ok_or("There is not enough memory for this video.")?);
            let mut marks = vec![
                (kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2),
                (kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2),
                (kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2),
            ];
            if self.clear {
                marks.push((kCVImageBufferAlphaChannelModeKey, kCVImageBufferAlphaChannelMode_PremultipliedAlpha));
            }
            for (key, value) in marks {
                picture.set_attachment(key, value, CVAttachmentMode::ShouldPropagate);
            }
            Ok(Picture(picture))
        }
    }
}

fn video_settings(width: usize, height: usize, rate: Rate, format: Format) -> Retained<Settings> {
    let text = |text: Option<&'static NSString>| text.expect("part of macOS");
    let own = |value: Option<&'static NSString>| any(text(value).retain());
    // SAFETY: only reads constants.
    unsafe {
        let codec = match format {
            Format::H264 => AVVideoCodecTypeH264,
            Format::Hevc => AVVideoCodecTypeHEVC,
            Format::Prores => AVVideoCodecTypeAppleProRes422HQ,
            Format::ProresAlpha => AVVideoCodecTypeAppleProRes4444,
            _ => unreachable!("only videos come here"),
        };
        let colours = settings(&[
            (text(AVVideoColorPrimariesKey), own(AVVideoColorPrimaries_ITU_R_709_2)),
            (text(AVVideoTransferFunctionKey), own(AVVideoTransferFunction_ITU_R_709_2)),
            (text(AVVideoYCbCrMatrixKey), own(AVVideoYCbCrMatrix_ITU_R_709_2)),
        ]);
        let mut list = vec![
            (text(AVVideoCodecKey), own(codec)),
            (text(AVVideoWidthKey), number(width as i64)),
            (text(AVVideoHeightKey), number(height as i64)),
            (text(AVVideoColorPropertiesKey), any(colours)),
        ];
        if format.extension() == "mp4" {
            let average = (width * height) as f64 * rate.fps() * bits(format);
            let mut how = vec![
                (text(AVVideoAverageBitRateKey), number(average.max(2_000_000.0) as i64)),
                (text(AVVideoExpectedSourceFrameRateKey), number(rate.fps().round() as i64)),
                // A key frame every second makes it quick to jump around in the video.
                (text(AVVideoMaxKeyFrameIntervalKey), number(rate.fps().round().max(1.0) as i64)),
            ];
            if format == Format::H264 {
                how.push((text(AVVideoProfileLevelKey), own(AVVideoProfileLevelH264HighAutoLevel)));
            }
            list.push((text(AVVideoCompressionPropertiesKey), any(settings(&how))));
        }
        settings(&list)
    }
}

/// AAC in an MP4, and sound as it is in a ProRes file.
fn sound_settings(compressed: bool) -> Retained<Settings> {
    let names = ["AVFormatIDKey", "AVSampleRateKey", "AVNumberOfChannelsKey"].map(NSString::from_str);
    let extra = ["AVEncoderBitRateKey", "AVLinearPCMBitDepthKey", "AVLinearPCMIsFloatKey", "AVLinearPCMIsBigEndianKey", "AVLinearPCMIsNonInterleaved"].map(NSString::from_str);
    let code = u32::from_be_bytes(if compressed { *b"aac " } else { *b"lpcm" });
    let mut list = vec![(&*names[0], number(code)), (&*names[1], number(crate::sound::RATE as i64)), (&*names[2], number(2))];
    if compressed {
        list.push((&*extra[0], number(256_000)));
    } else {
        list.extend([(&*extra[1], number(24)), (&*extra[2], number(0)), (&*extra[3], number(0)), (&*extra[4], number(0))]);
    }
    settings(&list)
}

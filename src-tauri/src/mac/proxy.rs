//! Makes the copy of a video that is quick to jump around in, with AVFoundation.

use super::media::{address, any, asset, name, number, said, settings, Settings};
use crate::os::room_on;
use crate::proxy::{MOST_COPIES, SPARE, STEP};
use crate::sound;
use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2_av_foundation::{
    AVAssetReader, AVAssetReaderTrackOutput, AVAssetTrack, AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor, AVAssetWriterStatus, AVFileTypeQuickTimeMovie, AVMediaCharacteristicContainsAlphaChannel,
    AVMediaCharacteristicContainsHDRVideo, AVMediaCharacteristicUsesWideGamutColorSpace, AVMediaTypeAudio, AVMediaTypeVideo, AVVideoAllowFrameReorderingKey, AVVideoAverageBitRateKey, AVVideoCodecKey, AVVideoCodecTypeH264,
    AVVideoCompressionPropertiesKey, AVVideoHeightKey, AVVideoMaxKeyFrameIntervalDurationKey, AVVideoWidthKey,
};
use objc2_core_media::{kCMTimeZero, CMSampleBuffer};
use objc2_core_video::{kCVPixelBufferPixelFormatTypeKey, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange};
use objc2_foundation::{NSNumber, NSString};
use std::path::Path;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

/// The kinds of file a copy can be.
pub const KINDS: &[&str] = &["mov"];

/// The kind of file that the copy of this video has to be.
pub fn kind(_: &Path) -> &'static str {
    KINDS[0]
}

/// Whether the window can only show a copy. WebKit plays everything that macOS can read.
pub fn needs_copy(_: &Path) -> bool {
    false
}

pub fn copy(video: &Path, target: &Path, folder: &Path) -> Result<(), String> {
    autoreleasepool(|_| make(video, target, folder))
}

fn make(video: &Path, target: &Path, folder: &Path) -> Result<(), String> {
    let source = asset(video);
    // SAFETY: plain calls into AVFoundation on objects that this function owns. The constants exist
    // on every version of macOS that Overshoot runs on.
    unsafe {
        #[allow(deprecated)] // The replacement only adds waiting for files on the internet.
        let first = |kind| source.tracksWithMediaType(kind).firstObject();
        let film = first(AVMediaTypeVideo.expect("part of macOS")).ok_or("There is no picture in this file.")?;
        let has = |what: Option<&'static objc2_av_foundation::AVMediaCharacteristic>| what.is_some_and(|what| film.hasMediaCharacteristic(what));
        if has(AVMediaCharacteristicContainsHDRVideo) || has(AVMediaCharacteristicUsesWideGamutColorSpace) || has(AVMediaCharacteristicContainsAlphaChannel) {
            return Err("A copy would lose some of its colours.".into());
        }
        let (size, fps, length) = (film.naturalSize(), f64::from(film.nominalFrameRate()).clamp(1.0, 120.0), source.duration());
        if size.width.max(size.height) > 4096.0 || size.width.min(size.height) > 2304.0 {
            return Err("It is too large for H.264.".into());
        }
        let bits = (size.width * size.height * fps * 0.15).max(2_000_000.0);
        // Sound is kept as it is, at 1.5 million bits for a second.
        let expected = ((bits + 1_536_000.0) / 8.0 * length.seconds()) as u64;
        if expected > MOST_COPIES / 2 || room_on(folder) < expected + SPARE {
            return Err("There is not enough room on the disk.".into());
        }

        let reader = AVAssetReader::assetReaderWithAsset_error(&source).map_err(|error| said(Some(error)))?;
        let read = |track: &AVAssetTrack, how: &Settings| {
            let output = AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(track, Some(how));
            output.setAlwaysCopiesSampleData(false);
            reader.addOutput(&output);
            output
        };
        let pictures = read(&film, &settings(&[(name(kCVPixelBufferPixelFormatTypeKey), number(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange))]));
        let plain = plain_sound();
        let plain: Vec<_> = plain.iter().map(|(key, value)| (&**key, number(*value))).collect();
        let plain = settings(&plain);
        let voice = first(AVMediaTypeAudio.expect("part of macOS")).map(|track| read(&track, &plain));

        let text = |text: Option<&'static NSString>| text.expect("part of macOS");
        let how = settings(&[
            (text(AVVideoAverageBitRateKey), number(bits as i64)),
            (text(AVVideoMaxKeyFrameIntervalDurationKey), any(NSNumber::new_f64(STEP))),
            (text(AVVideoAllowFrameReorderingKey), any(NSNumber::new_bool(false))),
        ]);
        let look = settings(&[
            (text(AVVideoCodecKey), any(objc2::Message::retain(text(AVVideoCodecTypeH264)))),
            (text(AVVideoWidthKey), number(size.width as i64)),
            (text(AVVideoHeightKey), number(size.height as i64)),
            (text(AVVideoCompressionPropertiesKey), any(how)),
        ]);
        let writer = AVAssetWriter::assetWriterWithURL_fileType_error(&address(target), AVFileTypeQuickTimeMovie.expect("part of macOS")).map_err(|error| said(Some(error)))?;
        let screen = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeVideo.expect("part of macOS"), Some(&look));
        // Phone videos lie on their side, and say so.
        screen.setTransform(film.preferredTransform());
        screen.setMediaTimeScale(film.naturalTimeScale());
        let adaptor = AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(&screen, None);
        writer.addInput(&screen);
        let speaker = voice.as_ref().map(|_| {
            let input = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeAudio.expect("part of macOS"), Some(&plain));
            writer.addInput(&input);
            input
        });
        if !reader.startReading() {
            return Err(said(reader.error()));
        }
        if !writer.startWriting() {
            return Err(said(writer.error()));
        }
        writer.startSessionAtSourceTime(kCMTimeZero);

        let mut sound = voice.as_ref().zip(speaker.as_ref());
        let mut held: Option<Retained<CMSampleBuffer>> = None;
        // Sound goes a second ahead. The writer waits for whichever of the two is behind.
        let mut hear = |until: f64| -> Result<(), String> {
            while let Some((output, input)) = sound {
                let Some(piece) = held.take().or_else(|| output.copyNextSampleBuffer()) else {
                    input.markAsFinished();
                    sound = None;
                    break;
                };
                if piece.output_presentation_time_stamp().seconds() > until {
                    held = Some(piece);
                    break;
                }
                wait(&writer, input)?;
                if !input.appendSampleBuffer(&piece) {
                    return Err(said(writer.error()));
                }
            }
            Ok(())
        };
        let mut count = 0;
        loop {
            let more = autoreleasepool(|_| -> Result<bool, String> {
                let Some(sample) = pictures.copyNextSampleBuffer() else { return Ok(false) };
                let Some(picture) = sample.image_buffer() else { return Ok(true) };
                let time = sample.output_presentation_time_stamp();
                let time = if time.seconds() < 0.0 { kCMTimeZero } else { time };
                hear(time.seconds() + 1.0)?;
                wait(&writer, &screen)?;
                if !adaptor.appendPixelBuffer_withPresentationTime(&picture, time) {
                    return Err(said(writer.error()));
                }
                count += 1;
                Ok(true)
            })?;
            if !more {
                break;
            }
        }
        hear(f64::INFINITY)?;
        if let Some(error) = reader.error() {
            return Err(said(Some(error)));
        }
        if count == 0 {
            return Err("There is no picture in this file.".into());
        }
        screen.markAsFinished();
        writer.endSessionAtSourceTime(length);
        finish(&writer)
    }
}

/// Sound without any compression: that never moves it, and every Mac plays it.
fn plain_sound() -> Vec<(Retained<NSString>, i64)> {
    let kind = i64::from(u32::from_be_bytes(*b"lpcm"));
    [("AVFormatIDKey", kind), ("AVSampleRateKey", sound::RATE as i64), ("AVNumberOfChannelsKey", 2), ("AVLinearPCMBitDepthKey", 16), ("AVLinearPCMIsFloatKey", 0), ("AVLinearPCMIsBigEndianKey", 0), ("AVLinearPCMIsNonInterleaved", 0)]
        .into_iter()
        .map(|(key, value)| (NSString::from_str(key), value))
        .collect()
}

fn wait(writer: &AVAssetWriter, input: &AVAssetWriterInput) -> Result<(), String> {
    let start = Instant::now();
    // SAFETY: only reads properties.
    while !unsafe { input.isReadyForMoreMediaData() } {
        if unsafe { writer.status() } != AVAssetWriterStatus::Writing || start.elapsed() > Duration::from_secs(60) {
            return Err(said(unsafe { writer.error() }));
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    Ok(())
}

fn finish(writer: &AVAssetWriter) -> Result<(), String> {
    let (done, wait) = channel();
    // SAFETY: everything has been added, and nothing is added after this.
    unsafe {
        writer.finishWritingWithCompletionHandler(&RcBlock::new(move || {
            let _ = done.send(());
        }));
        wait.recv_timeout(Duration::from_secs(300)).map_err(|_| "It could not be finished.")?;
        if writer.status() == AVAssetWriterStatus::Completed { Ok(()) } else { Err(said(writer.error())) }
    }
}

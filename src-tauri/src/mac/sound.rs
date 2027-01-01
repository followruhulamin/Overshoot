//! Reads sound files and hands the mix to the encoder, with AVFoundation.

use super::media::{asset, number, said, settings};
use crate::encode::Format;
use crate::sound::{wav, RATE};
use objc2::rc::{autoreleasepool, Retained};
use objc2_av_foundation::{AVAssetReader, AVAssetReaderAudioMixOutput, AVAudioTimePitchAlgorithmSpectral, AVMediaTypeAudio, AVMutableComposition};
use objc2_core_audio_types::{kAudioFormatFlagIsFloat, kAudioFormatFlagIsPacked, kAudioFormatLinearPCM, AudioStreamBasicDescription};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{kCMTimeZero, CMAudioFormatDescriptionCreate, CMAudioSampleBufferCreateReadyWithPacketDescriptions, CMBlockBuffer, CMFormatDescription, CMSampleBuffer, CMTime, CMTimeRange};
use objc2_foundation::{NSArray, NSString};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::ptr::NonNull;

/// The encoder gets the sound in pieces of this many samples.
const PIECE: usize = 8192;

/// A piece of a sound or video file, played at `rate` times its speed. The pitch stays the same.
pub fn decode(path: &Path, from: f64, length: f64, rate: f64) -> Result<Vec<f32>, String> {
    autoreleasepool(|_| {
        // SAFETY: plain calls into AVFoundation on objects that this function owns. The constants
        // exist on every version of macOS that Overshoot runs on.
        unsafe {
            let audio = AVMediaTypeAudio.expect("part of macOS");
            let asset = asset(path);
            #[allow(deprecated)] // The replacement only adds waiting for files on the internet.
            let Some(track) = asset.tracksWithMediaType(audio).firstObject() else { return Ok(Vec::new()) };
            let whole = track.timeRange();
            let end = whole.start.seconds() + whole.duration.seconds();
            let from = from.max(whole.start.seconds());
            let length = length.min(end - from);
            if length <= 0.0 {
                return Ok(Vec::new());
            }
            let time = |seconds| CMTime::with_seconds(seconds, 480_000);
            let film = AVMutableComposition::composition();
            let copy = film.addMutableTrackWithMediaType_preferredTrackID(audio, 0).ok_or("This sound could not be read.")?;
            copy.insertTimeRange_ofTrack_atTime_error(CMTimeRange::new(time(from), time(length)), &track, kCMTimeZero).map_err(|error| said(Some(error)))?;
            if rate != 1.0 {
                copy.scaleTimeRange_toDuration(CMTimeRange::new(kCMTimeZero, time(length)), time(length / rate));
            }

            let keys = ["AVFormatIDKey", "AVSampleRateKey", "AVNumberOfChannelsKey", "AVLinearPCMBitDepthKey", "AVLinearPCMIsFloatKey", "AVLinearPCMIsBigEndianKey", "AVLinearPCMIsNonInterleaved"].map(NSString::from_str);
            let values = [i64::from(kAudioFormatLinearPCM), RATE as i64, 2, 32, 1, 0, 0];
            let how: Vec<_> = keys.iter().zip(values).map(|(key, value)| (&**key, number(value))).collect();
            let tracks = NSArray::from_retained_slice(&[Retained::into_super(Retained::into_super(copy))]);
            let output = AVAssetReaderAudioMixOutput::assetReaderAudioMixOutputWithAudioTracks_audioSettings(&tracks, Some(&settings(&how)));
            output.setAudioTimePitchAlgorithm(AVAudioTimePitchAlgorithmSpectral.expect("part of macOS"));
            let reader = AVAssetReader::assetReaderWithAsset_error(&film).map_err(|error| said(Some(error)))?;
            reader.addOutput(&output);
            if !reader.startReading() {
                return Err(said(reader.error()));
            }
            let mut samples: Vec<f32> = Vec::with_capacity((length / rate * RATE as f64) as usize * 2 + PIECE);
            while let Some(piece) = output.copyNextSampleBuffer() {
                let Some(data) = piece.data_buffer() else { continue };
                // A gap in the file is silence, not a jump.
                let at = (piece.output_presentation_time_stamp().seconds() * RATE as f64).round().max(0.0) as usize * 2;
                let count = data.data_length() / 4;
                samples.resize(samples.len().max(at + count), 0.0);
                if let Some(start) = NonNull::new(samples[at..].as_mut_ptr().cast()) {
                    data.copy_data_bytes(0, count * 4, start);
                }
            }
            reader.error().map_or(Ok(samples), |error| Err(said(Some(error))))
        }
    })
}

/// Writes the kinds of file that need more than a WAV.
pub fn pack(samples: &[f32], path: &Path, format: Format) -> Result<(), String> {
    let write = |path: &Path, bytes: Vec<u8>| fs::write(path, bytes).map_err(|error| crate::explain(&error));
    let how: &[&str] = match format {
        Format::Mp3 => return write(path, mp3(samples)?),
        Format::M4a => &["-f", "m4af", "-d", "aac", "-b", "256000", "-q", "127"],
        _ => &["-f", "flac", "-d", "flac"],
    };
    // The converter of macOS makes these two out of a WAV.
    let plain = path.with_extension("wav-part");
    let done = write(&plain, wav(samples)?).and_then(|()| {
        let answer = Command::new("/usr/bin/afconvert").args(how).arg(&plain).arg(path).output().map_err(|error| crate::explain(&error))?;
        if answer.status.success() {
            Ok(())
        } else {
            Err(format!("The sound could not be packed. {}", String::from_utf8_lossy(&answer.stderr).lines().next().unwrap_or_default()))
        }
    });
    let _ = fs::remove_file(&plain);
    done
}

/// macOS can play MP3 but not make it, so LAME does that. 320 kbit/s, the best there is.
fn mp3(samples: &[f32]) -> Result<Vec<u8>, String> {
    use mp3lame_encoder::{Bitrate, Builder, FlushNoGap, InterleavedPcm, Quality};
    let fail = |error: &dyn std::fmt::Display| format!("The MP3 could not be made. {error}");
    let mut encoder = Builder::new()
        .ok_or("There is not enough memory for the sound.")?
        .with_num_channels(2)
        .and_then(|how| how.with_sample_rate(RATE as u32))
        .and_then(|how| how.with_brate(Bitrate::Kbps320))
        .and_then(|how| how.with_quality(Quality::NearBest))
        .and_then(|how| how.with_to_write_vbr_tag(true))
        .and_then(Builder::build)
        .map_err(|error| fail(&error))?;
    let mut file = Vec::new();
    for piece in samples.chunks(RATE * 2) {
        file.reserve(mp3lame_encoder::max_required_buffer_size(piece.len() / 2));
        encoder.encode_to_vec(InterleavedPcm(piece), &mut file).map_err(|error| fail(&error))?;
    }
    file.reserve(7200);
    encoder.flush_to_vec::<FlushNoGap>(&mut file).map_err(|error| fail(&error))?;
    // The first frame was kept free for this. It tells players how much silence MP3 adds at both
    // ends, so they skip it, and the sound starts exactly where it should.
    let mut tag = Vec::with_capacity(encoder.lame_tag_size());
    if encoder.lame_tag_encode_to_vec(&mut tag).is_some() && tag.len() <= file.len() {
        file[..tag.len()].copy_from_slice(&tag);
    }
    Ok(file)
}

/// The finished mix, in the pieces that the encoder wants.
pub struct Track {
    samples: Vec<f32>,
    at: usize,
    format: CFRetained<CMFormatDescription>,
}

impl Track {
    pub fn new(samples: Vec<f32>) -> Result<Self, String> {
        let mut shape = AudioStreamBasicDescription {
            mSampleRate: RATE as f64,
            mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
            mBytesPerPacket: 8,
            mFramesPerPacket: 1,
            mBytesPerFrame: 8,
            mChannelsPerFrame: 2,
            mBitsPerChannel: 32,
            mReserved: 0,
        };
        let mut made = std::ptr::null();
        // SAFETY: `shape` describes the samples below, and `made` is only used after it was filled.
        let format = unsafe {
            CMAudioFormatDescriptionCreate(None, NonNull::from(&mut shape), 0, std::ptr::null(), 0, std::ptr::null(), None, NonNull::from(&mut made));
            CFRetained::from_raw(NonNull::new(made.cast_mut()).ok_or("The sound could not be prepared.")?)
        };
        Ok(Self { samples, at: 0, format })
    }

    pub fn is_over(&self) -> bool {
        self.at * 2 >= self.samples.len()
    }

    /// The next piece, unless it starts later than `until`.
    pub fn next(&mut self, until: f64) -> Result<Option<CFRetained<CMSampleBuffer>>, String> {
        let rest = &self.samples[self.at * 2..];
        if rest.is_empty() || self.at as f64 / RATE as f64 > until {
            return Ok(None);
        }
        let count = (rest.len() / 2).min(PIECE);
        let fail = "There is not enough memory for the sound.";
        // SAFETY: the block gets `count` samples of eight bytes, copied from a slice that is at
        // least as long. Both objects are only used after they were made.
        let piece = unsafe {
            let mut block = std::ptr::null_mut();
            CMBlockBuffer::create_with_memory_block(None, std::ptr::null_mut(), count * 8, None, std::ptr::null(), 0, count * 8, 1, NonNull::from(&mut block));
            let block = CFRetained::from_raw(NonNull::new(block).ok_or(fail)?);
            CMBlockBuffer::replace_data_bytes(NonNull::from(rest).cast(), &block, 0, count * 8);
            let mut piece = std::ptr::null_mut();
            let start = CMTime::new(self.at as i64, RATE as i32);
            CMAudioSampleBufferCreateReadyWithPacketDescriptions(None, &block, &self.format, count as isize, start, std::ptr::null(), NonNull::from(&mut piece));
            CFRetained::from_raw(NonNull::new(piece).ok_or(fail)?)
        };
        self.at += count;
        Ok(Some(piece))
    }
}

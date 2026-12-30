//! Mixes the sound of a video: every clip in its place, with its own volume, fades and speed.

use crate::encode::Format;
use crate::media::{asset, number, said, settings};
use objc2::rc::{autoreleasepool, Retained};
use objc2_av_foundation::{AVAssetReader, AVAssetReaderAudioMixOutput, AVAudioTimePitchAlgorithmSpectral, AVMediaTypeAudio, AVMutableComposition};
use objc2_core_audio_types::{kAudioFormatFlagIsFloat, kAudioFormatFlagIsPacked, kAudioFormatLinearPCM, AudioStreamBasicDescription};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{kCMTimeZero, CMAudioFormatDescriptionCreate, CMAudioSampleBufferCreateReadyWithPacketDescriptions, CMBlockBuffer, CMFormatDescription, CMSampleBuffer, CMTime, CMTimeRange};
use objc2_foundation::{NSArray, NSString};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::ptr::NonNull;
use std::rc::Rc;

/// Samples per second. Everything is brought to this and to two channels.
pub const RATE: usize = 48_000;
/// The encoder gets the sound in pieces of this many samples.
const PIECE: usize = 8192;

/// One clip, as the page describes it. Times are in seconds.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub path: String,
    /// When it is heard in the video.
    pub start: f64,
    pub duration: f64,
    /// Where it starts in its own file.
    pub from: f64,
    pub rate: f64,
    pub volume: f64,
    pub fade_in: f64,
    pub fade_out: f64,
}

/// All clips on top of each other, as left and right samples in turn, for a video of this length.
pub fn mix(root: &Path, clips: &[Clip], length: f64) -> (Vec<f32>, Vec<String>) {
    let mut mixed = vec![0.0; (length * RATE as f64).round() as usize * 2];
    let mut problems = Vec::new();
    // The same piece of a file is often there many times, as with a sound that plays in a loop.
    let mut known: HashMap<(String, [u64; 3]), Rc<Vec<f32>>> = HashMap::new();
    for clip in clips {
        let sensible = [clip.start, clip.duration, clip.from, clip.volume, clip.fade_in, clip.fade_out].iter().all(|value| value.is_finite() && *value >= 0.0);
        if !sensible || clip.volume == 0.0 || !(0.05..=20.0).contains(&clip.rate) {
            continue;
        }
        let key = (clip.path.clone(), [clip.from, clip.duration, clip.rate].map(f64::to_bits));
        let sound = match known.get(&key) {
            Some(sound) => sound.clone(),
            None => {
                let read = crate::project::place(root, &clip.path).and_then(|path| decode(&path, clip.from, clip.duration * clip.rate, clip.rate));
                let sound = Rc::new(read.unwrap_or_else(|problem| {
                    problems.push(format!("{}: {problem}", clip.path));
                    Vec::new()
                }));
                known.insert(key, sound.clone());
                sound
            }
        };
        add(&mut mixed, &sound, clip);
    }
    soften(&mut mixed);
    (mixed, problems)
}

fn add(mixed: &mut [f32], sound: &[f32], clip: &Clip) {
    let first = (clip.start * RATE as f64).round() as usize;
    let count = (clip.duration * RATE as f64).round() as usize;
    let Some(room) = mixed.get_mut(first * 2..) else { return };
    let (rise, fall) = (clip.fade_in * RATE as f64, clip.fade_out * RATE as f64);
    for (at, (to, from)) in room.chunks_exact_mut(2).zip(sound.chunks_exact(2)).take(count).enumerate() {
        let up = if rise > 0.0 { (at as f64 / rise).min(1.0) } else { 1.0 };
        let down = if fall > 0.0 { ((count - at) as f64 / fall).min(1.0) } else { 1.0 };
        let level = (clip.volume * up * down) as f32;
        to[0] += from[0] * level;
        to[1] += from[1] * level;
    }
}

/// Clips on top of each other can be louder than a file can hold, and then they crackle. This turns
/// the loudest moments down, slowly enough that nobody hears it happen.
fn soften(mixed: &mut [f32]) {
    const LOUDEST: f32 = 0.99;
    if mixed.iter().all(|sample| sample.abs() <= LOUDEST) {
        return;
    }
    let mut levels: Vec<f32> = mixed.chunks_exact(2).map(|pair| (LOUDEST / pair[0].abs().max(pair[1].abs()).max(LOUDEST)).min(1.0)).collect();
    // Down within five thousandths of a second before the peak, and up again in a fifth of a second.
    let (down, up) = (1.0 / (0.005 * RATE as f32), 1.0 / (0.2 * RATE as f32));
    for at in (1..levels.len()).rev() {
        levels[at - 1] = levels[at - 1].min(levels[at] + down);
    }
    for at in 1..levels.len() {
        levels[at] = levels[at].min(levels[at - 1] + up);
    }
    for (pair, level) in mixed.chunks_exact_mut(2).zip(levels) {
        pair[0] *= level;
        pair[1] *= level;
    }
}

/// A piece of a sound or video file, played at `rate` times its speed. The pitch stays the same.
fn decode(path: &Path, from: f64, length: f64, rate: f64) -> Result<Vec<f32>, String> {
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

/// How loud a file is over time: 0 to 255, fifty times a second. For the picture in the timeline.
pub fn peaks(path: &Path) -> Result<Vec<u8>, String> {
    let samples = decode(path, 0.0, f64::MAX, 1.0)?;
    let loudest = |piece: &[f32]| (piece.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs())).min(1.0) * 255.0).round() as u8;
    Ok(samples.chunks(RATE / 50 * 2).map(loudest).collect())
}

/// Writes the mix as a file of its own.
pub fn save(samples: &[f32], path: &Path, format: Format) -> Result<(), String> {
    let write = |path: &Path, bytes: Vec<u8>| fs::write(path, bytes).map_err(|error| crate::explain(&error));
    let how: &[&str] = match format {
        Format::Mp3 => return write(path, mp3(samples)?),
        Format::M4a => &["-f", "m4af", "-d", "aac", "-b", "256000", "-q", "127"],
        Format::Flac => &["-f", "flac", "-d", "flac"],
        _ => return write(path, wav(samples)?),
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

/// 24 bits, two channels.
fn wav(samples: &[f32]) -> Result<Vec<u8>, String> {
    const FRAME: u32 = 6;
    let size = u32::try_from(samples.len() * 3).ok().filter(|size| *size < u32::MAX - 64).ok_or("This is too long for a WAV file.")?;
    let mut file = Vec::with_capacity(44 + size as usize);
    file.extend(b"RIFF");
    file.extend((36 + size).to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16_u32.to_le_bytes());
    file.extend([1, 0, 2, 0]);
    file.extend((RATE as u32).to_le_bytes());
    file.extend((RATE as u32 * FRAME).to_le_bytes());
    file.extend([FRAME as u8, 0, 24, 0]);
    file.extend(b"data");
    file.extend(size.to_le_bytes());
    for sample in samples {
        let value = (f64::from(sample.clamp(-1.0, 1.0)) * 8_388_607.0).round() as i32;
        file.extend(&value.to_le_bytes()[..3]);
    }
    Ok(file)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    /// A WAV file with one channel and a steady tone.
    pub fn tone(seconds: f64, hertz: f64, level: f64) -> Vec<u8> {
        let count = (seconds * 44_100.0) as u32;
        let mut file = Vec::new();
        file.extend(b"RIFF");
        file.extend((36 + count * 2).to_le_bytes());
        file.extend(b"WAVEfmt ");
        file.extend(16_u32.to_le_bytes());
        file.extend([1, 0, 1, 0]);
        file.extend(44_100_u32.to_le_bytes());
        file.extend(88_200_u32.to_le_bytes());
        file.extend([2, 0, 16, 0]);
        file.extend(b"data");
        file.extend((count * 2).to_le_bytes());
        for n in 0..count {
            let wave = (f64::from(n) / 44_100.0 * hertz * std::f64::consts::TAU).sin() * level;
            file.extend(((wave * 32_767.0) as i16).to_le_bytes());
        }
        file
    }

    fn clip(path: &str, start: f64, duration: f64) -> Clip {
        Clip { path: path.into(), start, duration, from: 0.0, rate: 1.0, volume: 1.0, fade_in: 0.0, fade_out: 0.0 }
    }

    /// The loudest sample between two moments.
    fn peak(mixed: &[f32], from: f64, to: f64) -> f32 {
        let at = |time: f64| (time * RATE as f64) as usize * 2;
        mixed[at(from)..at(to)].iter().fold(0.0, |peak: f32, sample| peak.max(sample.abs()))
    }

    /// How often the wave goes up through zero, per second.
    fn pitch(mixed: &[f32], from: f64, to: f64) -> f64 {
        let left: Vec<f32> = mixed[(from * RATE as f64) as usize * 2..(to * RATE as f64) as usize * 2].iter().step_by(2).copied().collect();
        left.windows(2).filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0).count() as f64 / (to - from)
    }

    #[test]
    fn clips_sound_where_they_should() {
        let room = Room::new("mix");
        room.put("a.wav", tone(2.0, 440.0, 0.5));
        let (mixed, problems) = mix(&room.0, &[clip("a.wav", 1.0, 1.5)], 4.0);
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(mixed.len(), 4 * RATE * 2);
        assert_eq!(peak(&mixed, 0.0, 0.999), 0.0);
        assert!((peak(&mixed, 1.01, 2.49) - 0.5).abs() < 0.02);
        assert_eq!(peak(&mixed, 2.51, 4.0), 0.0);
        assert!((pitch(&mixed, 1.1, 2.1) - 440.0).abs() < 2.0);
    }

    #[test]
    fn volume_and_fades() {
        let room = Room::new("fades");
        room.put("a.wav", tone(4.0, 440.0, 0.8));
        let (mixed, _) = mix(&room.0, &[Clip { volume: 0.5, fade_in: 1.0, fade_out: 1.0, ..clip("a.wav", 0.0, 4.0) }], 4.0);
        for (from, to, level) in [(0.24, 0.26, 0.1), (0.49, 0.51, 0.2), (1.5, 2.5, 0.4), (3.49, 3.51, 0.2), (3.98, 4.0, 0.01)] {
            assert!((peak(&mixed, from, to) - level).abs() < 0.02, "at {from}: {}", peak(&mixed, from, to));
        }
    }

    #[test]
    fn a_faster_clip_keeps_its_pitch() {
        let room = Room::new("rate");
        room.put("a.wav", tone(4.0, 440.0, 0.5));
        let (mixed, _) = mix(&room.0, &[Clip { rate: 2.0, ..clip("a.wav", 0.0, 2.0) }], 3.0);
        assert!(peak(&mixed, 0.2, 1.8) > 0.4);
        assert!(peak(&mixed, 2.1, 3.0) < 0.01);
        assert!((pitch(&mixed, 0.5, 1.5) - 440.0).abs() < 10.0, "{}", pitch(&mixed, 0.5, 1.5));
    }

    #[test]
    fn a_loud_mix_does_not_crackle() {
        let room = Room::new("loud");
        room.put("a.wav", tone(1.0, 440.0, 0.8));
        let (mixed, _) = mix(&room.0, &[clip("a.wav", 0.0, 1.0), clip("a.wav", 0.0, 1.0), clip("a.wav", 1.5, 0.5)], 2.0);
        assert!(peak(&mixed, 0.0, 1.0) <= 0.991 && peak(&mixed, 0.0, 1.0) > 0.9);
        assert!((peak(&mixed, 1.7, 1.99) - 0.8).abs() < 0.02, "what is not too loud stays as it is");
    }

    #[test]
    fn missing_files_are_named_and_the_rest_plays() {
        let room = Room::new("missing");
        room.put("a.wav", tone(1.0, 440.0, 0.5));
        room.put("b.wav", "not a sound");
        let (mixed, problems) = mix(&room.0, &[clip("b.wav", 0.0, 1.0), clip("../x.wav", 0.0, 1.0), clip("a.wav", 0.0, 1.0)], 1.0);
        assert!(peak(&mixed, 0.1, 0.9) > 0.4);
        assert!(problems.iter().any(|problem| problem.contains("../x.wav")), "{problems:?}");
    }

    #[test]
    fn every_kind_of_sound_file_sounds_the_same() {
        let room = Room::new("save");
        room.put("a.wav", tone(2.0, 440.0, 0.5));
        let (mixed, _) = mix(&room.0, &[clip("a.wav", 0.5, 1.5)], 2.0);
        for format in [Format::Wav, Format::Mp3, Format::M4a, Format::Flac] {
            let path = room.0.join(format!("b.{}", format.extension()));
            save(&mixed, &path, format).unwrap();
            let again = decode(&path, 0.0, f64::MAX, 1.0).unwrap();
            let length = again.len() as f64 / 2.0 / RATE as f64;
            assert!((length - 2.0).abs() < 0.1, "{format:?}: {length}");
            assert!(peak(&again, 0.05, 0.4) < 0.01, "{format:?} starts with silence");
            assert!((peak(&again, 0.8, 1.8) - 0.5).abs() < 0.03, "{format:?}: {}", peak(&again, 0.8, 1.8));
            assert!((pitch(&again, 0.8, 1.8) - 440.0).abs() < 3.0, "{format:?}");
        }
        assert_eq!(fs::read_dir(&room.0).unwrap().count(), 5, "nothing is left behind");
    }

    #[test]
    fn peaks_show_how_loud_it_is() {
        let room = Room::new("peaks");
        room.put("a.wav", tone(1.0, 440.0, 0.5));
        let peaks = peaks(&room.0.join("a.wav")).unwrap();
        assert!((49..=51).contains(&peaks.len()), "{}", peaks.len());
        assert!(peaks[5..45].iter().all(|peak| (120..=135).contains(peak)), "{peaks:?}");
    }
}

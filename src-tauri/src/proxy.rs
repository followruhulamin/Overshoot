//! Copies of videos that are quick to jump around in, and small pictures that are made only once.
//!
//! A video can only be shown from a key frame on, and cameras put those many seconds apart. Every
//! jump then decodes everything in between. The window plays a copy with a key frame every half
//! second instead. It has the same size and the same frames at the same moments. Renders and the
//! pictures of a review never use it.

use crate::media::{address, any, asset, name, number, said, settings};
use crate::{cache_dir, frames, sound, still};
use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2_av_foundation::{
    AVAssetReader, AVAssetReaderTrackOutput, AVAssetTrack, AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor, AVAssetWriterStatus, AVFileTypeQuickTimeMovie, AVMediaCharacteristicContainsAlphaChannel,
    AVMediaCharacteristicContainsHDRVideo, AVMediaCharacteristicUsesWideGamutColorSpace, AVMediaTypeAudio, AVMediaTypeVideo, AVVideoAllowFrameReorderingKey, AVVideoAverageBitRateKey, AVVideoCodecKey, AVVideoCodecTypeH264,
    AVVideoCompressionPropertiesKey, AVVideoHeightKey, AVVideoMaxKeyFrameIntervalDurationKey, AVVideoWidthKey,
};
use objc2_core_media::{kCMTimeZero, CMSampleBuffer};
use objc2_core_video::{kCVPixelBufferPixelFormatTypeKey, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange};
use objc2_foundation::{NSFileManager, NSFileSystemFreeSize, NSNumber, NSString};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

/// Seconds between key frames. A video with less than `FINE` between them is quick enough itself.
const STEP: f64 = 0.5;
const FINE: f64 = 1.1;
/// What all copies together, and all small pictures together, may take on the disk.
const MOST_COPIES: u64 = 20_000_000_000;
const MOST_PICTURES: u64 = 500_000_000;
/// The disk keeps at least this much room.
const SPARE: u64 = 10_000_000_000;

#[derive(Default)]
pub struct Previews {
    known: Mutex<HashMap<String, State>>,
    work: OnceLock<Sender<(PathBuf, String)>>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum State {
    /// Jumping around in the video itself is quick.
    Fine,
    /// It would be better with a copy.
    Slow,
    /// The copy is being made, or waits for its turn.
    Coming,
    /// No copy can be made of this one.
    Never,
}

impl Previews {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, State>> {
        self.known.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Another version of a file gets another name. The numbers have to stay the same in every version
/// of Overshoot, so this is not the hasher of the standard library.
fn key_of(path: &Path, more: &str) -> Option<String> {
    let info = fs::metadata(path).ok()?;
    let changed = info.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    let text = format!("{}|{}|{changed}|{more}", path.to_string_lossy(), info.len());
    let hash = |start: u64| text.bytes().fold(start, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3));
    Some(format!("{:016x}{:016x}", hash(0xcbf2_9ce4_8422_2325), hash(0x9e37_79b9_7f4a_7c15)))
}

fn copies(app: &AppHandle) -> Option<PathBuf> {
    Some(cache_dir(app).ok()?.join("previews"))
}

/// The copy with this key, when it is there. The key comes from a page, so it is looked at closely.
pub fn by_key(app: &AppHandle, key: &str) -> Option<PathBuf> {
    let sensible = key.len() == 32 && key.bytes().all(|byte| byte.is_ascii_hexdigit());
    let file = copies(app)?.join(format!("{key}.mov"));
    (sensible && file.is_file()).then_some(file)
}

/// The copy of a video and its key, when it is there.
pub fn ready(app: &AppHandle, video: &Path) -> Option<(PathBuf, String)> {
    let key = key_of(video, "")?;
    Some((by_key(app, &key)?, key))
}

fn state_of(app: &AppHandle, video: &Path, key: &str) -> State {
    let previews = app.state::<Previews>();
    if let Some(known) = previews.lock().get(key) {
        return *known;
    }
    let state = match frames::longest_jump(video) {
        Some(seconds) if seconds > FINE => State::Slow,
        _ => State::Fine,
    };
    let state = *previews.lock().entry(key.to_owned()).or_insert(state);
    state
}

/// The same as `ready`, for a video that somebody is going to jump around in: when a copy would
/// help, it is made now. The window hears `preview-ready` with the path of the video.
pub fn ask(app: &AppHandle, video: &Path) -> Option<(PathBuf, String)> {
    let key = key_of(video, "")?;
    if let Some(copy) = by_key(app, &key) {
        // The ones that were not used for the longest time are the first to go.
        let _ = fs::File::options().append(true).open(&copy).and_then(|file| file.set_modified(SystemTime::now()));
        return Some((copy, key));
    }
    let state = state_of(app, video, &key);
    let previews = app.state::<Previews>();
    if state == State::Slow && previews.lock().insert(key.clone(), State::Coming) == Some(State::Slow) {
        let work = previews.work.get_or_init(|| start(app.clone()));
        let _ = work.send((video.to_owned(), key));
    }
    None
}

/// One copy at a time, so the rest of the app stays quick.
fn start(app: AppHandle) -> Sender<(PathBuf, String)> {
    let (send, receive) = channel::<(PathBuf, String)>();
    std::thread::spawn(move || {
        for (video, key) in receive {
            let made = make(&app, &video, &key);
            if let Err(problem) = &made {
                eprintln!("No quick copy of {}: {problem}", video.display());
            }
            app.state::<Previews>().lock().insert(key, if made.is_ok() { State::Slow } else { State::Never });
            if made.is_ok() {
                let _ = app.emit_to("main", "preview-ready", &video);
            }
        }
    });
    send
}

fn make(app: &AppHandle, video: &Path, key: &str) -> Result<(), String> {
    let folder = copies(app).ok_or("There is no place for it.")?;
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    tidy(&folder, MOST_COPIES);
    let half = folder.join(format!(".{key}-{}.mov", std::process::id()));
    let _ = fs::remove_file(&half);
    let made = autoreleasepool(|_| copy(video, &half, &folder)).and_then(|()| fs::rename(&half, folder.join(format!("{key}.mov"))).map_err(|error| error.to_string()));
    if made.is_err() {
        let _ = fs::remove_file(&half);
    }
    made
}

/// Takes away the oldest files until the rest fits, and what a crash left behind.
fn tidy(folder: &Path, most: u64) {
    let mut files: Vec<_> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let info = entry.metadata().ok().filter(fs::Metadata::is_file)?;
            Some((info.modified().ok()?, info.len(), entry.path()))
        })
        .collect();
    files.sort();
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    for (changed, size, path) in files {
        let half = path.file_name().is_some_and(|name| name.to_string_lossy().starts_with('.'));
        let old = changed.elapsed().is_ok_and(|age| age > Duration::from_secs(24 * 3600));
        if (total > most && !half) || (half && old) {
            let _ = fs::remove_file(path);
            total -= size;
        }
    }
}

fn room_on(folder: &Path) -> u64 {
    // SAFETY: only reads what is known about a disk.
    unsafe {
        let about = NSFileManager::defaultManager().attributesOfFileSystemForPath_error(&NSString::from_str(&folder.to_string_lossy()));
        about.ok().and_then(|about| about.objectForKey(NSFileSystemFreeSize)?.downcast::<NSNumber>().ok()).map_or(0, |size| size.as_u64())
    }
}

fn copy(video: &Path, target: &Path, folder: &Path) -> Result<(), String> {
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
        let read = |track: &AVAssetTrack, how: &crate::media::Settings| {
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

/* Small pictures and sound, kept on the disk */

/// A small picture of a video for a list or a timeline: width and height (u32), its time (f64), then
/// RGBA. In a video that is slow to jump around in it is the nearest key frame, until there is a copy.
pub fn picture(app: &AppHandle, video: &Path, time: f64, longest: u32) -> Result<Vec<u8>, String> {
    let key = key_of(video, "");
    let copy = ready(app, video).map(|(copy, _)| copy);
    let exact = copy.is_some() || key.is_none_or(|key| state_of(app, video, &key) == State::Fine);
    keep(app, "pictures", key_of(video, &format!("{time:.3}|{longest}|{exact}")), || {
        let still = if exact { still::take(copy.as_deref().unwrap_or(video), time, longest)? } else { still::near(video, time, longest)? };
        Ok(still.bytes())
    })
}

/// How loud a file is over time, see `sound::peaks`.
pub fn peaks(app: &AppHandle, file: &Path) -> Result<Vec<u8>, String> {
    keep(app, "pictures", key_of(file, "peaks"), || sound::peaks(file))
}

fn keep(app: &AppHandle, folder: &str, key: Option<String>, work: impl FnOnce() -> Result<Vec<u8>, String>) -> Result<Vec<u8>, String> {
    static TIDY: OnceLock<()> = OnceLock::new();
    let Some((folder, key)) = cache_dir(app).ok().map(|cache| cache.join(folder)).zip(key) else { return work() };
    TIDY.get_or_init(|| tidy(&folder, MOST_PICTURES));
    let file = folder.join(&key);
    if let Ok(known) = fs::read(&file) {
        return Ok(known);
    }
    let made = work()?;
    // Losing this only means that it is made again.
    let half = folder.join(format!(".{key}-{}", std::process::id()));
    let _ = fs::create_dir_all(&folder).and_then(|()| fs::write(&half, &made)).and_then(|()| fs::rename(&half, &file));
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    #[test]
    fn another_version_has_another_key() {
        let room = Room::new("keys");
        room.put("a.mp4", "one");
        let file = room.0.join("a.mp4");
        let before = key_of(&file, "").unwrap();
        assert_eq!(before.len(), 32);
        assert_eq!(key_of(&file, ""), Some(before.clone()));
        assert_ne!(key_of(&file, "x"), Some(before.clone()));
        room.put("a.mp4", "another");
        assert_ne!(key_of(&file, ""), Some(before));
        assert_eq!(key_of(&room.0.join("b.mp4"), ""), None);
    }

    #[test]
    fn the_oldest_go_first() {
        let room = Room::new("tidy");
        for (at, name) in ["old", "newer", "newest"].into_iter().enumerate() {
            room.put(name, "0123456789");
            let time = SystemTime::now() - Duration::from_secs(100 - at as u64);
            fs::File::options().append(true).open(room.0.join(name)).unwrap().set_modified(time).unwrap();
        }
        tidy(&room.0, 20);
        assert!(!room.0.join("old").exists() && room.0.join("newer").exists() && room.0.join("newest").exists());
    }
}

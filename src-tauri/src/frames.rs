//! Reads the exact start time of every frame from an MP4 or MOV file.
//!
//! The player only knows a time, and right after a pause that time can be several frames
//! away from the picture on screen. With this table the app can turn a time into a frame
//! number, and a frame number into a time that lands safely in the middle of that frame.

use serde::Serialize;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Serialize, Debug, PartialEq)]
pub struct Frames {
    /// When each frame starts, in seconds, in the order they are shown.
    pub times: Vec<f64>,
    /// When the last frame ends, in seconds.
    pub end: f64,
    pub fps: f64,
    /// True when "time × fps" does not give the frame number, as in many screen and
    /// phone recordings. Other tools then have to go by the time.
    pub variable: bool,
}

/// More frames than this means the file is damaged (it would be 46 hours at 60 fps).
const MAX_FRAMES: usize = 10_000_000;

/// Returns `None` when the file has no usable frame table.
pub fn read(path: &Path) -> Option<Frames> {
    let moov = load_moov(&mut File::open(path).ok()?).ok()??;
    let movie_scale = timescale(child(&moov, b"mvhd")?)?;
    boxes(&moov)
        .filter(|(kind, _)| *kind == b"trak")
        .filter_map(|(_, trak)| video_track(trak, movie_scale))
        // A cover image can be stored as a video track with a single frame.
        .max_by_key(|frames| frames.times.len())
}

/// The most seconds there are between two frames that can be shown without the ones before them.
/// `None` when the file does not say.
pub fn longest_jump(path: &Path) -> Option<f64> {
    let moov = load_moov(&mut File::open(path).ok()?).ok()??;
    let jump = boxes(&moov).filter(|(kind, _)| *kind == b"trak").find_map(|(_, trak)| jump_in(trak));
    jump
}

fn jump_in(trak: &[u8]) -> Option<f64> {
    let mdia = child(trak, b"mdia")?;
    if child(mdia, b"hdlr")?.get(8..12)? != b"vide" {
        return None;
    }
    let scale = timescale(child(mdia, b"mdhd")?)?;
    let stbl = child(child(mdia, b"minf")?, b"stbl")?;
    let durations = runs(child(stbl, b"stts")?)?;
    // Without this table every frame stands on its own.
    let Some(table) = child(stbl, b"stss") else { return Some(0.0) };
    let mut starts = Vec::with_capacity(durations.len() + 1);
    let mut at = 0;
    for duration in &durations {
        starts.push(at);
        at += duration;
    }
    starts.push(at);
    let count = u32_at(table, 4)? as usize;
    let keys = table.get(8..)?.chunks_exact(4).take(count).filter_map(|entry| starts.get((u32_at(entry, 0)? as usize).checked_sub(1)?).copied());
    let stops: Vec<i64> = keys.chain([at]).collect();
    stops.windows(2).map(|pair| pair[1] - pair[0]).max().map(|ticks| ticks as f64 / scale)
}

/// The index of the file. It can sit before or after the picture data, so skip along the
/// top level boxes until it turns up instead of reading the whole video.
fn load_moov(file: &mut File) -> io::Result<Option<Vec<u8>>> {
    let len = file.metadata()?.len();
    let mut at = 0u64;
    while at + 8 <= len {
        file.seek(SeekFrom::Start(at))?;
        let mut head = [0; 16];
        file.read_exact(&mut head[..8])?;
        let (size, header) = match u32_at(&head, 0) {
            Some(0) => (len - at, 8),
            Some(1) => {
                file.read_exact(&mut head[8..])?;
                (u64_at(&head, 8).unwrap_or(0), 16)
            }
            size => (size.unwrap_or(0) as u64, 8),
        };
        if size < header {
            break;
        }
        if &head[4..8] == b"moov" {
            let mut body = Vec::new();
            file.take(size - header).read_to_end(&mut body)?;
            return Ok(Some(body));
        }
        at = at.saturating_add(size);
    }
    Ok(None)
}

fn video_track(trak: &[u8], movie_scale: f64) -> Option<Frames> {
    let mdia = child(trak, b"mdia")?;
    if child(mdia, b"hdlr")?.get(8..12)? != b"vide" {
        return None;
    }
    let scale = timescale(child(mdia, b"mdhd")?)?;
    let stbl = child(child(mdia, b"minf")?, b"stbl")?;

    // Frames are stored in decoding order. `ctts` moves each one to when it is shown.
    let durations = runs(child(stbl, b"stts")?)?;
    let offsets = child(stbl, b"ctts").and_then(runs).unwrap_or_default();
    let mut decoded_at = 0;
    let mut shown = Vec::with_capacity(durations.len());
    for (i, duration) in durations.iter().enumerate() {
        shown.push(decoded_at + offsets.get(i).unwrap_or(&0));
        decoded_at += duration;
    }
    shown.sort_unstable();

    let (first, last) = (*shown.first()?, *shown.last()?);
    let gaps = shown.windows(2).map(|pair| pair[1] - pair[0]);
    let (shortest, longest) = (gaps.clone().min(), gaps.max());
    let gap = match shown.len() {
        1 => durations[0] as f64,
        n => (last - first) as f64 / (n - 1) as f64,
    };
    if gap <= 0.0 {
        return None;
    }
    let fps = scale / gap;
    // One tick of difference is only rounding, for example 33, 33, 34 ms at 30 fps.
    let even = longest.unwrap_or(0) - shortest.unwrap_or(0) <= 1;

    let edits = child(trak, b"edts")
        .and_then(|edts| child(edts, b"elst"))
        .and_then(edit_list)
        .unwrap_or_default();
    let (times, end) = apply_edits(&shown, &edits, scale, movie_scale, gap);
    let starts_late = *times.first()? > 0.5 / fps;
    let spliced = edits.iter().filter(|edit| edit.start >= 0).count() > 1;

    Some(Frames { times, end, fps, variable: !even || starts_late || spliced })
}

struct Edit {
    /// Length in movie ticks. Zero means "until the end".
    length: u64,
    /// Where it starts in the track, or -1 for an empty gap.
    start: i64,
}

/// An edit list says which part of the track is really played. Most exports use it to skip
/// the first few ticks; trimmed clips use it to hide whole frames.
fn apply_edits(shown: &[i64], edits: &[Edit], scale: f64, movie_scale: f64, gap: f64) -> (Vec<f64>, f64) {
    let everything = [Edit { length: 0, start: 0 }];
    let edits = if edits.is_empty() { &everything[..] } else { edits };
    // A frame that is on screen for under a millisecond is a rounding leftover, not a frame.
    let sliver = scale / 1000.0;

    let mut times = Vec::with_capacity(shown.len());
    let mut offset = 0.0;
    for edit in edits {
        let mut length = edit.length as f64 / movie_scale;
        if edit.start >= 0 {
            let stop = if edit.length == 0 { f64::MAX } else { edit.start as f64 + length * scale };
            let start = edit.start as f64 + sliver;
            let first = shown.partition_point(|&at| at as f64 <= start).saturating_sub(1);
            for &at in shown[first..].iter().take_while(|&&at| at as f64 + sliver < stop) {
                times.push(offset + (at - edit.start).max(0) as f64 / scale);
            }
            if edit.length == 0 {
                length = (shown[shown.len() - 1] - edit.start) as f64 / scale + gap / scale;
            }
        }
        offset += length;
    }
    let last = times.last().copied().unwrap_or(0.0);
    (times, offset.max(last + 0.001))
}

/// Walks the boxes inside `data`. Stops at the first one that does not make sense.
fn boxes(mut data: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    std::iter::from_fn(move || {
        let (size, header) = match u32_at(data, 0)? as usize {
            0 => (data.len(), 8),
            1 => (u64_at(data, 8)? as usize, 16),
            size => (size, 8),
        };
        let item = (data.get(4..8)?, data.get(header..size)?);
        data = &data[size..];
        Some(item)
    })
}

fn child<'a>(data: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(data).find(|(kind, _)| *kind == name).map(|(_, body)| body)
}

/// `mvhd` and `mdhd` both keep their ticks per second after two dates.
fn timescale(header: &[u8]) -> Option<f64> {
    let at = if *header.first()? == 1 { 20 } else { 12 };
    u32_at(header, at).filter(|&scale| scale > 0).map(f64::from)
}

/// `stts` and `ctts` store "this value, this many times". Returns one value per frame.
fn runs(table: &[u8]) -> Option<Vec<i64>> {
    let count = u32_at(table, 4)? as usize;
    let mut values = Vec::new();
    for entry in table.get(8..)?.chunks_exact(8).take(count) {
        let (times, value) = (u32_at(entry, 0)? as usize, u32_at(entry, 4)? as i32);
        if values.len() + times > MAX_FRAMES {
            return None;
        }
        values.resize(values.len() + times, i64::from(value));
    }
    Some(values)
}

fn edit_list(table: &[u8]) -> Option<Vec<Edit>> {
    let long = *table.first()? == 1;
    let count = u32_at(table, 4)? as usize;
    table
        .get(8..)?
        .chunks_exact(if long { 20 } else { 12 })
        .take(count)
        .map(|entry| {
            Some(if long {
                Edit { length: u64_at(entry, 0)?, start: u64_at(entry, 8)? as i64 }
            } else {
                Edit { length: u32_at(entry, 0)?.into(), start: (u32_at(entry, 4)? as i32).into() }
            })
        })
        .collect()
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

fn u64_at(data: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(data.get(at..at + 8)?.try_into().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        [&(body.len() as u32 + 8).to_be_bytes()[..], kind, body].concat()
    }

    fn words(values: &[i32]) -> Vec<u8> {
        values.iter().flat_map(|value| value.to_be_bytes()).collect()
    }

    /// A video track with the given tables: `(how many, value)` pairs and `(length, start)` edits.
    fn track(scale: i32, stts: &[(i32, i32)], ctts: &[(i32, i32)], edits: &[(i32, i32)]) -> Vec<u8> {
        let table = |rows: &[(i32, i32)]| {
            let rows: Vec<i32> = rows.iter().flat_map(|&(a, b)| [a, b]).collect();
            [words(&[0, rows.len() as i32 / 2]), words(&rows)].concat()
        };
        let mut stbl = boxed(b"stts", &table(stts));
        if !ctts.is_empty() {
            stbl.extend(boxed(b"ctts", &table(ctts)));
        }
        let mdia = [
            boxed(b"mdhd", &words(&[0, 0, 0, scale, 0])),
            boxed(b"hdlr", &[&words(&[0, 0])[..], b"vide"].concat()),
            boxed(b"minf", &boxed(b"stbl", &stbl)),
        ]
        .concat();
        let mut trak = boxed(b"mdia", &mdia);
        if !edits.is_empty() {
            let rows: Vec<i32> = edits.iter().flat_map(|&(length, start)| [length, start, 0x10000]).collect();
            let elst = [words(&[0, edits.len() as i32]), words(&rows)].concat();
            trak.extend(boxed(b"edts", &boxed(b"elst", &elst)));
        }
        trak
    }

    fn rounded(frames: &Frames) -> Vec<f64> {
        frames.times.iter().map(|time| (time * 1000.0).round() / 1000.0).collect()
    }

    #[test]
    fn even_frames() {
        let frames = video_track(&track(30, &[(4, 1)], &[], &[]), 1000.0).unwrap();
        assert_eq!(rounded(&frames), [0.0, 0.033, 0.067, 0.1]);
        assert_eq!((frames.fps, frames.variable), (30.0, false));
    }

    #[test]
    fn reordered_frames_are_put_back_in_viewing_order() {
        // Stored as I P B B, shown as I B B P. The edit list skips the shared delay.
        let trak = track(30, &[(4, 1)], &[(1, 1), (1, 3), (2, 0)], &[(133, 1)]);
        let frames = video_track(&trak, 1000.0).unwrap();
        assert_eq!(rounded(&frames), [0.0, 0.033, 0.067, 0.1]);
        assert!(!frames.variable);
    }

    #[test]
    fn trimmed_clip_hides_frames() {
        // Ten frames at 10 fps, played from 0.25 s for 0.5 s: the first one is already running.
        let frames = video_track(&track(100, &[(10, 10)], &[], &[(500, 25)]), 1000.0).unwrap();
        assert_eq!(rounded(&frames), [0.0, 0.05, 0.15, 0.25, 0.35, 0.45]);
        assert_eq!(frames.end, 0.5);
    }

    #[test]
    fn a_sliver_of_a_frame_does_not_count() {
        // The cut is half a millisecond before the third frame, and half a millisecond after the fifth.
        let frames = video_track(&track(10_000, &[(10, 1000)], &[], &[(201, 1995)]), 1000.0).unwrap();
        assert_eq!(rounded(&frames), [0.001, 0.101]);
    }

    #[test]
    fn uneven_and_late_frames_are_flagged() {
        let uneven = video_track(&track(1000, &[(3, 33), (2, 90), (3, 33)], &[], &[]), 1000.0).unwrap();
        assert!(uneven.variable);
        let rounding = video_track(&track(1000, &[(2, 33), (1, 34), (2, 33)], &[], &[]), 1000.0).unwrap();
        assert!(!rounding.variable);
        let late = video_track(&track(30, &[(4, 1)], &[], &[(500, -1), (133, 0)]), 1000.0).unwrap();
        assert_eq!(rounded(&late)[0], 0.5);
        assert!(late.variable);
    }

    #[test]
    fn the_longest_way_between_key_frames() {
        // Ten frames at 10 fps, with frames 1, 3 and 8 as key frames.
        let with_keys = |keys: &[i32]| {
            let stbl = [boxed(b"stts", &words(&[0, 1, 10, 1])), boxed(b"stss", &[words(&[0, keys.len() as i32]), words(keys)].concat())].concat();
            let mdia = [boxed(b"mdhd", &words(&[0, 0, 0, 10, 0])), boxed(b"hdlr", &[&words(&[0, 0])[..], b"vide"].concat()), boxed(b"minf", &boxed(b"stbl", &stbl))].concat();
            boxed(b"mdia", &mdia)
        };
        assert_eq!(jump_in(&with_keys(&[1, 3, 8])), Some(0.5));
        assert_eq!(jump_in(&with_keys(&[1])), Some(1.0));
        assert_eq!(jump_in(&with_keys(&[0, 99])), None);
        assert_eq!(jump_in(&track(10, &[(10, 1)], &[], &[])), Some(0.0), "without a list every frame is one");
    }

    #[test]
    fn damaged_tables_do_not_panic() {
        assert!(video_track(&track(30, &[], &[], &[]), 1000.0).is_none());
        assert!(video_track(&track(30, &[(i32::MAX, 1)], &[], &[]), 1000.0).is_none());
        assert!(video_track(&track(0, &[(4, 1)], &[], &[]), 1000.0).is_none());
        let good = track(30, &[(4, 1)], &[(4, 0)], &[(133, 0)]);
        for cut in 0..good.len() {
            video_track(&good[..cut], 1000.0);
        }
    }
}

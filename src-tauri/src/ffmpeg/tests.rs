use super::*;
use crate::encode::{Format, Rate};
use crate::project::tests::Room;
use crate::sound::RATE;

/// On a Mac these only run when somebody has ffmpeg. On Windows they always do.
fn is_here() -> bool {
    cfg!(windows) || tool("ffprobe").arg("-version").output().is_ok()
}

const SIZE: (usize, usize) = (320, 180);

/// Every frame has a grey of its own, next to a patch of a known colour.
fn grey(frame: usize) -> u8 {
    30 + frame as u8 * 6
}

fn film(room: &Room, format: Format, name: &str, count: usize, sound: bool) -> PathBuf {
    let path = room.0.join(name);
    let samples = (0..count * RATE / 30).flat_map(|at| [(at as f32 * 440.0 * std::f32::consts::TAU / RATE as f32).sin() * 0.5; 2]).collect();
    let track = sound.then(|| sound::Track::new(samples).unwrap());
    let mut encoder = encode::Encoder::new(&path, SIZE, Rate::of(30.0), format, track).unwrap();
    for frame in 0..count {
        let mut picture = encoder.paper().sheet().unwrap();
        for (at, pixel) in picture.0.chunks_exact_mut(4).enumerate() {
            let level = grey(frame);
            pixel.copy_from_slice(&if at % SIZE.0 < 160 { [level, level, level, 255] } else if at / SIZE.0 < 90 { [0xd6, 0x7e, 0x1c, 255] } else { [0, 0, 64, 128] });
        }
        encoder.add(frame, &picture).unwrap();
    }
    encoder.finish(count).unwrap();
    path
}

fn pixel(rgba: &[u8], x: usize, y: usize) -> [u8; 4] {
    rgba[(y * SIZE.0 + x) * 4..][..4].try_into().unwrap()
}

fn is_close(a: &[u8], b: &[u8], by: u8) -> bool {
    a.iter().zip(b).all(|(a, b)| a.abs_diff(*b) <= by)
}

#[test]
fn every_frame_and_colour_comes_back() {
    if !is_here() {
        return;
    }
    let room = Room::new("ffmpeg-film");
    for (format, name) in [(Format::H264, "a.mp4"), (Format::Hevc, "b.mp4"), (Format::Prores, "c.mov")] {
        let path = film(&room, format, name, 30, true);
        let times = frames::read(&path).unwrap();
        assert_eq!((times.times.len(), times.fps.round(), times.variable), (30, 30.0, false), "{name}");
        assert!((times.end - 1.0).abs() < 0.03, "{name}: {}", times.end);
        // One after the other, as in a render, with a jump back.
        let mut reel = footage::Film::open(&path, 0.0, 0).unwrap().unwrap();
        for frame in 0..30 {
            let shown = reel.show(frame as f64 / 30.0).unwrap();
            assert!(is_close(&pixel(&shown[16..], 60, 90), &[grey(frame), grey(frame), grey(frame), 255], 3), "{name}, {frame}: {:?}", pixel(&shown[16..], 60, 90));
            assert!(is_close(&pixel(&shown[16..], 240, 40), &[0x1c, 0x7e, 0xd6, 255], 4), "{name}: {:?}", pixel(&shown[16..], 240, 40));
        }
        assert!(!reel.is_near(0.2) && reel.is_near(1.2));
        assert_eq!(reel.show(5.0).unwrap()[16..20], reel.show(29.0 / 30.0).unwrap()[16..20], "the last one stays");
        for frame in [0, 1, 13, 29] {
            let still = still::shoot(&path, (frame as f64 + 0.5) / 30.0, 0, true).unwrap();
            assert!(is_close(&pixel(&still.rgba, 60, 90), &[grey(frame); 3], 3), "{name}, {frame}: {:?}", pixel(&still.rgba, 60, 90));
            assert!((still.time - frame as f64 / 30.0).abs() < 0.001);
            let later = footage::Film::open(&path, frame as f64 / 30.0, 0).unwrap().unwrap().show(frame as f64 / 30.0).unwrap();
            assert!(is_close(&pixel(&later[16..], 60, 90), &[grey(frame); 3], 3), "{name} from {frame}");
        }
        let sound = sound::decode(&path, 0.0, f64::MAX, 1.0).unwrap();
        assert!((sound.len() as f64 / 2.0 / RATE as f64 - 1.0).abs() < 0.05, "{name}: {}", sound.len());
        assert!(sound[RATE / 2..RATE].iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs())) > 0.45);
    }
    let small = still::shoot(&room.0.join("a.mp4"), 0.5, 80, true).unwrap();
    assert_eq!((small.width, small.height, small.rgba.len()), (80, 45, 80 * 45 * 4));
    assert!(still::shoot(&room.0.join("a.mp4"), 0.5, 80, false).is_ok());
    assert!(fs::read_dir(&room.0).unwrap().count() == 3, "nothing is left behind");
}

#[test]
fn see_through_videos_stay_see_through() {
    if !is_here() {
        return;
    }
    let room = Room::new("ffmpeg-clear");
    let path = film(&room, Format::ProresAlpha, "a.mov", 6, false);
    let still = still::shoot(&path, 0.1, 0, true).unwrap();
    assert!(is_close(&pixel(&still.rgba, 240, 140), &[128, 0, 0, 128], 4), "{:?}", pixel(&still.rgba, 240, 140));
    assert!(proxy::needs_copy(&path));
    assert_eq!(proxy::kind(&path), "webm");
    let copy = room.0.join("copy.webm");
    proxy::copy(&path, &copy, &room.0).unwrap();
    assert!(copy.is_file());
    assert!(!proxy::needs_copy(&copy));
}

#[test]
fn copies_have_the_same_frames() {
    if !is_here() {
        return;
    }
    let room = Room::new("ffmpeg-copy");
    let path = film(&room, Format::Prores, "a.mov", 30, true);
    let copy = room.0.join("copy.mp4");
    assert!(proxy::needs_copy(&path));
    proxy::copy(&path, &copy, &room.0).unwrap();
    let (before, after) = (frames::read(&path).unwrap(), frames::read(&copy).unwrap());
    assert_eq!(before.times.len(), after.times.len());
    assert!(before.times.iter().zip(&after.times).all(|(a, b)| (a - b).abs() < 0.001));
    assert!(frames::longest_jump(&copy).unwrap() <= 0.51);
    let empty = room.0.join("empty.mp4");
    assert_eq!(proxy::stand_in_kind(&path), Some("mp4"));
    assert_eq!(proxy::stand_in_kind(&copy), None);
    proxy::stand_in(&path, &empty).unwrap();
    let (real, black) = (about(&path).unwrap(), about(&empty).unwrap());
    assert!((real.length - black.length).abs() < 0.001, "{} and {}", real.length, black.length);
    assert_eq!(black.film.as_ref().unwrap().size(0), SIZE);
    for frame in [0, 7, 29] {
        let still = still::shoot(&copy, (frame as f64 + 0.5) / 30.0, 0, true).unwrap();
        assert!(is_close(&pixel(&still.rgba, 60, 90), &[grey(frame); 3], 4), "{frame}: {:?}", pixel(&still.rgba, 60, 90));
    }
}

#[test]
fn sound_keeps_its_level_pitch_and_place() {
    if !is_here() {
        return;
    }
    let room = Room::new("ffmpeg-sound");
    room.put("a.wav", crate::sound::tests::tone(4.0, 440.0, 0.5));
    let path = room.0.join("a.wav");
    for (from, length, rate) in [(0.0, 2.0, 1.0), (1.0, 2.0, 1.0), (0.0, 4.0, 2.0), (0.0, 1.0, 0.25), (0.0, 4.0, 5.0)] {
        let sound = sound::decode(&path, from, length, rate).unwrap();
        let seconds = sound.len() as f64 / 2.0 / RATE as f64;
        assert!((seconds - length / rate).abs() < 0.06, "{rate}: {seconds}");
        let middle: Vec<f32> = sound[sound.len() / 8 * 2..sound.len() / 8 * 6].iter().step_by(2).copied().collect();
        let peak = middle.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
        assert!((peak - 0.5).abs() < 0.03, "{rate}: {peak}");
        let pitch = middle.windows(2).filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0).count() as f64 / (middle.len() as f64 / RATE as f64);
        assert!((pitch - 440.0).abs() < 12.0, "{rate}: {pitch}");
    }
    for format in [Format::Mp3, Format::M4a, Format::Flac] {
        let packed = room.0.join(format!("b.{}", format.extension()));
        sound::pack(&sound::decode(&path, 0.0, f64::MAX, 1.0).unwrap(), &packed, format).unwrap();
        assert!((sound::decode(&packed, 0.0, f64::MAX, 1.0).unwrap().len() as f64 / 2.0 / RATE as f64 - 4.0).abs() < 0.05, "{format:?}");
    }
    room.put("bad.wav", "not a sound");
    assert!(sound::decode(&room.0.join("bad.wav"), 0.0, 1.0, 1.0).is_err());
}

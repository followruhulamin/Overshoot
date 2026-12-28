//! Turns a composition into a video file in the `render` folder of the project.

use crate::capture::Camera;
use crate::encode::{Encoder, Format, Picture, Rate};
use crate::footage::Projector;
use crate::project::{place, relative, Workspace, SETTINGS};
use crate::sound::{self, Track};
use objc2::rc::Retained;
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

pub const FOLDER: &str = "render";

/// Where pictures are made. There is one camera, so there is one render at a time.
#[derive(Default)]
pub struct Darkroom {
    told: Mutex<Option<Sender<Value>>>,
    camera: Mutex<()>,
    stop: AtomicBool,
}

impl Darkroom {
    /// From now on, messages of the hidden page arrive here.
    pub fn listen(&self) -> Receiver<Value> {
        let (send, receive) = channel();
        *self.told.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(send);
        receive
    }

    fn camera(&self) -> Result<MutexGuard<'_, ()>, String> {
        match self.camera.try_lock() {
            Ok(free) => Ok(free),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => Ok(poisoned.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => Err("Overshoot is still busy with another render.".into()),
        }
    }
}

/// A message from the hidden page.
pub fn told(app: &AppHandle, body: &[u8]) {
    let Ok(message) = serde_json::from_slice::<Value>(body) else { return };
    if let Some(sender) = &*app.state::<Darkroom>().told.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) {
        let _ = sender.send(message);
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct Order {
    /// The composition, by its path in the project.
    pub comp: String,
    pub format: Format,
    /// 1 is the size of the composition, 2 is twice as large.
    pub scale: f64,
    /// Only the part between these two moments, in seconds.
    pub from: Option<f64>,
    pub to: Option<f64>,
    /// What the file is called. Otherwise it gets the name of the composition.
    pub name: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Rendered {
    pub path: PathBuf,
    /// The same, as a path in the project.
    pub file: String,
    pub frames: usize,
    pub width: usize,
    pub height: usize,
    /// How long the video is, and how long it took to make, in seconds.
    pub duration: f64,
    pub took: f64,
    /// Mistakes in the page. The video is there, but may not be what it should be.
    pub problems: Vec<String>,
}

#[tauri::command]
pub async fn render_video(order: Order, app: AppHandle) -> Result<Rendered, String> {
    let work = move || {
        let mut last = Instant::now();
        run(&app, &order, |done, total| {
            if done == total || last.elapsed() > Duration::from_millis(100) {
                last = Instant::now();
                let _ = app.emit_to("main", "render-progress", json!({ "done": done, "total": total }));
            }
        })
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn stop_render(room: State<'_, Darkroom>) {
    room.stop.store(true, Ordering::SeqCst);
}

/// Makes the video. `progress` hears how many frames are done, and out of how many.
pub fn run(app: &AppHandle, order: &Order, mut progress: impl FnMut(usize, usize)) -> Result<Rendered, String> {
    let room = app.state::<Darkroom>();
    let _camera = room.camera()?;
    room.stop.store(false, Ordering::SeqCst);
    let root = app.state::<Workspace>().root()?;
    if !place(&root, &order.comp)?.is_file() {
        return Err(format!("{} is not in the project any more.", order.comp));
    }
    if !(0.05..=8.0).contains(&order.scale) {
        return Err("This size can’t be rendered.".into());
    }
    let _awake = Awake::new("Overshoot is rendering a video.");
    let start = Instant::now();

    let camera = Camera::open(app, &order.comp, order.scale, order.format.is_clear())?;
    let page = &camera.page;
    let rate = Rate::of(page.fps);
    let frame = |time: f64| (time * rate.fps()).round().max(0.0) as usize;
    let end = frame(page.duration).max(1);
    let first = order.from.map_or(0, frame).min(end - 1);
    let last = order.to.map_or(end, frame).clamp(first + 1, end);
    let total = last - first;

    let mut unheard = Vec::new();
    let track = if page.sounds.is_empty() {
        None
    } else {
        let (mut samples, missing) = sound::mix(&root, &page.sounds, rate.at(last));
        unheard = missing;
        samples.drain(..((rate.at(first) * sound::RATE as f64).round() as usize * 2).min(samples.len()));
        Some(Track::new(samples)?)
    };

    let folder = root.join(FOLDER);
    fs::create_dir_all(&folder).map_err(|error| crate::explain(&error))?;
    let target = next_version(&folder, &base_name(&root, order), order.format.extension());
    // Hidden until it is finished, so nobody opens half a video.
    let half = folder.join(format!(".{}", target.file_name().unwrap_or_default().to_string_lossy()));
    let _ = fs::remove_file(&half);
    let encoder = Encoder::new(&half, (camera.width, camera.height), rate, order.format, track)?;
    let made = shoot(&camera, encoder, rate, first, total, &room.stop, &mut progress);
    app.state::<Projector>().clear();
    if let Err(problem) = made {
        let _ = fs::remove_file(&half);
        return Err(problem);
    }
    fs::rename(&half, &target).map_err(|error| crate::explain(&error))?;
    Ok(Rendered {
        file: relative(&root, &target),
        path: target,
        frames: total,
        width: camera.width,
        height: camera.height,
        duration: rate.at(total),
        took: start.elapsed().as_secs_f64(),
        problems: [camera.problems(), unheard].concat(),
    })
}

/// One thread takes the pictures while another one packs them into the file.
fn shoot(camera: &Camera, mut encoder: Encoder, rate: Rate, first: usize, total: usize, stop: &AtomicBool, progress: &mut impl FnMut(usize, usize)) -> Result<(), String> {
    let paper = encoder.paper();
    let (send, receive) = sync_channel::<Picture>(3);
    thread::scope(|scope| {
        let packing = scope.spawn(move || {
            for (at, picture) in receive.iter().enumerate() {
                encoder.add(at, &picture)?;
                if at + 1 == total {
                    return encoder.finish(total);
                }
            }
            Err("The render was stopped.".to_owned())
        });
        let mut problem = None;
        for at in 0..total {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let picture = paper.sheet().and_then(|picture| camera.take(rate.at(first + at), &picture).map(|()| picture));
            match picture.map(|picture| send.send(picture)) {
                Ok(Ok(())) => progress(at + 1, total),
                Ok(Err(_)) => break, // the other thread knows what went wrong
                Err(text) => {
                    problem = Some(text);
                    break;
                }
            }
        }
        drop(send);
        let packed = packing.join().unwrap_or_else(|_| Err("The video encoder stopped working.".into()));
        problem.map_or(packed, Err)
    })
}

/// `index.html` is called after the project, every other composition after itself.
fn base_name(root: &Path, order: &Order) -> String {
    let settings: Value = fs::read(root.join(SETTINGS)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    let stem = Path::new(&order.comp).file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let project = settings["name"].as_str().filter(|_| stem == "index").map(str::to_owned);
    let name = order.name.clone().filter(|name| !name.trim().is_empty()).or(project).unwrap_or(stem);
    let name: String = name.trim().chars().map(|letter| if letter.is_alphanumeric() || " -_.".contains(letter) { letter } else { '-' }).take(80).collect();
    name.trim_start_matches(['.', ' ']).to_owned()
}

/// `film-v3.mp4` when there is a `film-v2` of any kind. An old render is never replaced.
fn next_version(folder: &Path, name: &str, extension: &str) -> PathBuf {
    let prefix = format!("{}-v", name.to_lowercase());
    let number = |entry: fs::DirEntry| {
        let file = entry.file_name().to_string_lossy().trim_start_matches('.').to_lowercase();
        file.strip_prefix(&prefix)?.split(['.', '_', '-']).next()?.parse::<u32>().ok()
    };
    let last = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(number).max().unwrap_or(0);
    folder.join(format!("{name}-v{}.{extension}", last + 1))
}

/// Pictures of a composition at a few moments: width and height (u32), then RGBA for each.
#[tauri::command]
pub async fn picture_comp(comp: String, times: Vec<f64>, scale: f64, app: AppHandle) -> Result<Response, String> {
    let work = move || {
        let (width, height, pictures) = stills(&app, &comp, &times, scale)?;
        let mut bytes = Vec::with_capacity(8 + pictures.iter().map(Vec::len).sum::<usize>());
        bytes.extend((width as u32).to_le_bytes());
        bytes.extend((height as u32).to_le_bytes());
        bytes.extend(pictures.into_iter().flatten());
        Ok(Response::new(bytes))
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

pub fn stills(app: &AppHandle, comp: &str, times: &[f64], scale: f64) -> Result<(usize, usize, Vec<Vec<u8>>), String> {
    let (width, height, _, pictures) = with_camera(app, comp, scale, |camera| shots(camera, times.to_vec()))?;
    Ok((width, height, pictures))
}

/// The same for the command line. Without any moments it takes `count` of them, evenly spread.
pub fn stills_or_spread(app: &AppHandle, comp: &str, times: Vec<f64>, count: usize) -> Result<Shots, String> {
    with_camera(app, comp, 1.0, |camera| {
        let spread = || (0..count).map(|at| camera.page.duration * (at as f64 + 0.5) / count as f64).collect();
        shots(camera, if times.is_empty() { spread() } else { times })
    })
}

/// Width, height, the moments, and a picture for each.
type Shots = (usize, usize, Vec<f64>, Vec<Vec<u8>>);

fn shots(camera: &Camera, times: Vec<f64>) -> Result<Shots, String> {
    let pictures = times.iter().map(|time| camera.still(*time)).collect::<Result<_, _>>()?;
    Ok((camera.width, camera.height, times, pictures))
}

/// Everything that is wrong with a composition, one line for each.
pub fn inspect(app: &AppHandle, comp: &str) -> Result<Vec<String>, String> {
    with_camera(app, comp, 0.25, |camera| {
        // Some mistakes only happen once a scene is on.
        let _ = shots(camera, (0..5).map(|at| camera.page.duration * f64::from(at) / 5.0).collect())?;
        let running = camera.problems().into_iter().filter(|problem| !camera.page.checks.iter().any(|check| same_file(check, problem)));
        Ok(camera.page.checks.iter().cloned().chain(running.map(|problem| format!("{comp} error: {problem}"))).collect())
    })
}

/// A missing file is found twice: in the text, with its line, and by the page that asks for it.
fn same_file(check: &str, problem: &str) -> bool {
    let Some(file) = problem.split("could not load ").nth(1) else { return false };
    check.contains(&format!("“{}”", file.trim_start_matches('/')))
}

fn with_camera<T>(app: &AppHandle, comp: &str, scale: f64, work: impl FnOnce(&Camera) -> Result<T, String>) -> Result<T, String> {
    let room = app.state::<Darkroom>();
    let _camera = room.camera()?;
    let root = app.state::<Workspace>().root()?;
    if !place(&root, comp)?.is_file() {
        return Err(format!("{comp} is not in the project."));
    }
    let done = work(&Camera::open(app, comp, scale, false)?);
    app.state::<Projector>().clear();
    done
}

/// Keeps the Mac and its screen on. Without a screen nothing is drawn.
pub struct Awake(Retained<ProtocolObject<dyn NSObjectProtocol>>);

impl Awake {
    pub fn new(reason: &str) -> Self {
        let options = NSActivityOptions::UserInitiated | NSActivityOptions::IdleDisplaySleepDisabled | NSActivityOptions::LatencyCritical;
        Self(NSProcessInfo::processInfo().beginActivityWithOptions_reason(options, &NSString::from_str(reason)))
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        // SAFETY: this is the activity that began in `new`, and it ends only once.
        unsafe { NSProcessInfo::processInfo().endActivity(&self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    #[test]
    fn versions_count_up_and_replace_nothing() {
        let room = Room::new("versions");
        assert_eq!(next_version(&room.0, "Film", "mp4"), room.0.join("Film-v1.mp4"));
        for file in ["Film-v1.mp4", "film-v3.mov", "Film-v2_review/review.md", "Film-v12-old.txt", "Filming-v40.mp4", "Film-vx.mp4"] {
            room.put(file, "x");
        }
        assert_eq!(next_version(&room.0, "Film", "mp4"), room.0.join("Film-v13.mp4"));
    }

    #[test]
    fn names_come_from_the_project_or_the_composition() {
        let room = Room::new("names-render");
        room.put(SETTINGS, r#"{ "name": "Spring / Launch" }"#);
        let order = |comp: &str, name: Option<&str>| Order { comp: comp.into(), format: Format::H264, scale: 1.0, from: None, to: None, name: name.map(Into::into) };
        assert_eq!(base_name(&room.0, &order("index.html", None)), "Spring - Launch");
        assert_eq!(base_name(&room.0, &order("compositions/intro.html", None)), "intro");
        assert_eq!(base_name(&room.0, &order("index.html", Some("../../teaser"))), "-..-teaser");
        assert_eq!(base_name(&room.0, &order("index.html", Some(" "))), "Spring - Launch");
    }
}

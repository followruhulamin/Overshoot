//! Blender scenes in a project.
//!
//! Overshoot does not read `.blend` files. It asks the Blender on this Mac to render one, in the
//! background, and keeps the frames in `blender/frames/<name>/`. Those frames are what a layer
//! with `data-blender` shows. The `.blend` file itself is never changed.

use crate::explain;
use crate::project::{free_name, place, relative, write, Workspace};
use crate::render::Awake;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter, Manager, State};

pub const FRAMES: &str = "blender/frames";
const LIST: &str = "frames.json";
/// Lines that are meant for Overshoot start with this. Blender and its add-ons say a lot more.
const MARK: &str = "OVERSHOOT ";

/// The Blender that is rendering now. One at a time, because each uses all of the Mac.
#[derive(Default)]
pub struct Kiln {
    child: Mutex<Option<Child>>,
    busy: AtomicBool,
    stopped: AtomicBool,
}

impl Kiln {
    fn child(&self) -> MutexGuard<'_, Option<Child>> {
        self.child.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// What is in `frames.json`. The pages read it too.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Frames {
    /// The number in the name of the first picture.
    pub first: i64,
    pub count: usize,
    pub fps: f64,
    pub width: u32,
    pub height: u32,
    /// The kind of picture, as the end of a file name.
    #[serde(rename = "type")]
    pub kind: String,
    /// When the `.blend` file was last changed at the time these were rendered.
    #[serde(default)]
    pub blend: u64,
}

#[derive(Serialize, Debug)]
pub struct Scene {
    /// Blender is on this Mac.
    installed: bool,
    frames: Option<Frames>,
    /// The scene was changed after its frames were rendered.
    changed: bool,
    busy: bool,
}

/// Blender, wherever it was put.
fn find() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications"));
    let program = |app: PathBuf| Some(app.join("Contents/MacOS/Blender")).filter(|program| program.is_file());
    for folder in [Some(PathBuf::from("/Applications")), home].into_iter().flatten() {
        if let Some(found) = program(folder.join("Blender.app")) {
            return Some(found);
        }
        // "Blender 4.5.app", or a folder with it in there.
        let mut others: Vec<_> = fs::read_dir(&folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        others.retain(|path| path.file_name().is_some_and(|name| name.to_string_lossy().to_lowercase().starts_with("blender")));
        others.sort();
        if let Some(found) = others.into_iter().rev().find_map(|path| program(path.clone()).or_else(|| program(path.join("Blender.app")))) {
            return Some(found);
        }
    }
    let search = Command::new("/usr/bin/mdfind").arg("kMDItemCFBundleIdentifier == 'org.blenderfoundation.blender'").output().ok()?;
    String::from_utf8_lossy(&search.stdout).lines().find_map(|line| program(PathBuf::from(line)))
}

const MISSING: &str = "Blender was not found on this Mac. Get it for free at blender.org and put it in your Applications folder.";

fn folder_of(root: &Path, scene: &Path) -> PathBuf {
    root.join(FRAMES).join(scene.file_stem().unwrap_or_default())
}

fn changed_at(file: &Path) -> u64 {
    let time = fs::metadata(file).and_then(|info| info.modified()).ok();
    time.and_then(|time| time.duration_since(UNIX_EPOCH).ok()).unwrap_or_default().as_secs()
}

fn frames_in(folder: &Path) -> Option<Frames> {
    serde_json::from_slice(&fs::read(folder.join(LIST)).ok()?).ok()
}

#[tauri::command(async)]
pub fn blender_scene(path: String, workspace: State<'_, Workspace>, kiln: State<'_, Kiln>) -> Result<Scene, String> {
    let root = workspace.root()?;
    let file = place(&root, &path)?;
    let frames = frames_in(&folder_of(&root, &file));
    let changed = frames.as_ref().is_some_and(|frames| frames.blend < changed_at(&file));
    Ok(Scene { installed: find().is_some(), frames, changed, busy: kiln.busy.load(Ordering::SeqCst) })
}

/// Makes a small scene to start from, with the size and the length of the composition it is for.
#[tauri::command]
pub async fn new_blender(name: String, width: u32, height: u32, fps: f64, duration: f64, app: AppHandle) -> Result<String, String> {
    let work = move || {
        let root = app.state::<Workspace>().root()?;
        let program = find().ok_or(MISSING)?;
        let folder = root.join("blender");
        fs::create_dir_all(&folder).map_err(|error| explain(&error))?;
        place(&root, &format!("blender/{name}.blend"))?;
        let file = free_name(&folder, &format!("{name}.blend"));
        let wish = json!({ "file": file, "width": width, "height": height, "fps": fps, "frames": (duration * fps).round().max(1.0) });
        let output = Command::new(program)
            .args(["--background", "--factory-startup", "--python-exit-code", "1", "--python-expr", STARTER, "--", &wish.to_string()])
            .stdin(Stdio::null())
            .output()
            .map_err(|error| explain(&error))?;
        if !output.status.success() || !file.is_file() {
            return Err(format!("Blender could not make the scene. {}", reason(&String::from_utf8_lossy(&output.stderr))));
        }
        Ok(relative(&root, &file))
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn render_blender(path: String, app: AppHandle) -> Result<Frames, String> {
    let work = move || {
        let told = app.clone();
        let name = path.clone();
        run(&app, &path, move |done, total| {
            let _ = told.emit_to("main", "blender-progress", json!({ "path": name, "done": done, "total": total }));
        })
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn stop_blender(kiln: State<'_, Kiln>) {
    stop(&kiln);
}

/// Also when Overshoot itself stops: nobody would be waiting for the frames any more.
pub fn stop(kiln: &Kiln) {
    kiln.stopped.store(true, Ordering::SeqCst);
    if let Some(child) = &mut *kiln.child() {
        let _ = child.kill();
    }
}

/// Renders every frame of a scene. The old frames stay until all of the new ones are there.
pub fn run(app: &AppHandle, path: &str, mut progress: impl FnMut(usize, usize)) -> Result<Frames, String> {
    let root = app.state::<Workspace>().root()?;
    let file = place(&root, path)?;
    if !file.is_file() {
        return Err(format!("{path} is not in the project any more."));
    }
    let program = find().ok_or(MISSING)?;
    let kiln = app.state::<Kiln>();
    if kiln.busy.swap(true, Ordering::SeqCst) {
        return Err("Blender is still busy with another scene.".into());
    }
    kiln.stopped.store(false, Ordering::SeqCst);
    let _awake = Awake::new("Overshoot is rendering a Blender scene.");
    let made = bake(&program, &root, &file, &kiln, &mut progress);
    *kiln.child() = None;
    kiln.busy.store(false, Ordering::SeqCst);
    made
}

fn bake(program: &Path, root: &Path, file: &Path, kiln: &Kiln, progress: &mut impl FnMut(usize, usize)) -> Result<Frames, String> {
    let fail = |error: std::io::Error| explain(&error);
    let target = folder_of(root, file);
    let fresh = target.with_file_name(format!(".{}.new", file.file_stem().unwrap_or_default().to_string_lossy()));
    let _ = fs::remove_dir_all(&fresh);
    fs::create_dir_all(&fresh).map_err(fail)?;
    let blend = changed_at(file);

    // A scene can hold scripts of its own. Those stay off, as they do in Blender itself.
    let mut child = Command::new(program)
        .args(["--background", "--disable-autoexec"])
        .arg(file)
        .args(["--python-exit-code", "1", "--python-expr", RENDER, "--"])
        .arg(&fresh)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(fail)?;
    let (said, complained) = (child.stdout.take(), child.stderr.take());
    *kiln.child() = Some(child);
    let complaints = std::thread::spawn(move || {
        let lines = complained.map(|pipe| BufReader::new(pipe).lines().map_while(Result::ok).collect::<Vec<_>>());
        lines.unwrap_or_default().join("\n")
    });

    let mut frames: Option<Frames> = None;
    let mut done = 0;
    let mut heard = Vec::new();
    for line in said.into_iter().flat_map(|pipe| BufReader::new(pipe).lines().map_while(Result::ok)) {
        let Some(message) = line.strip_prefix(MARK) else {
            heard.push(line);
            if heard.len() > 60 {
                heard.remove(0);
            }
            continue;
        };
        if message == "frame" {
            done += 1;
        } else {
            frames = serde_json::from_str(message).ok();
        }
        progress(done, frames.as_ref().map_or(0, |frames| frames.count));
    }
    let ended = kiln.child().take().and_then(|mut child| child.wait().ok());
    let complaint = complaints.join().unwrap_or_default();

    let finished = match frames {
        Some(frames) if ended.is_some_and(|status| status.success()) && done >= frames.count => frames,
        _ => {
            let _ = fs::remove_dir_all(&fresh);
            if kiln.stopped.load(Ordering::SeqCst) {
                return Err("The render was stopped.".into());
            }
            return Err(format!("Blender could not render this scene. {}", reason(&format!("{}\n{complaint}", heard.join("\n")))));
        }
    };
    let list = Frames { blend, ..finished };
    write(&fresh.join(LIST), serde_json::to_string_pretty(&list).unwrap_or_default().as_bytes()).map_err(fail)?;
    if target.join(LIST).is_file() {
        fs::remove_dir_all(&target).map_err(fail)?; // frames from before, made by Overshoot
    }
    fs::create_dir_all(target.parent().unwrap_or(root)).map_err(fail)?;
    fs::rename(&fresh, &target).map_err(fail)?;
    Ok(list)
}

/// The line in what Blender said that tells what went wrong.
fn reason(said: &str) -> String {
    let lines: Vec<_> = said.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    let problem = lines.iter().rev().find(|line| line.contains("Error")).or(lines.last());
    problem.map(|line| line.chars().take(300).collect()).unwrap_or_default()
}

/// Runs inside Blender. Only changes the copy in memory.
const RENDER: &str = r"
import bpy, json, os, sys
folder = sys.argv[sys.argv.index('--') + 1]
scene = bpy.context.scene
render = scene.render
settings = render.image_settings
if hasattr(settings, 'media_type'):
    settings.media_type = 'IMAGE'
settings.file_format = 'PNG'
settings.color_mode = 'RGBA' if render.film_transparent else 'RGB'
settings.color_depth = '8'
render.use_file_extension = True
render.use_overwrite = True
render.use_placeholder = False
render.filepath = os.path.join(folder, '####')
scene.frame_step = 1
if scene.camera is None:
    raise RuntimeError('Error: this scene has no camera.')
size = render.resolution_percentage / 100
print('OVERSHOOT ' + json.dumps({
    'first': scene.frame_start,
    'count': scene.frame_end - scene.frame_start + 1,
    'fps': render.fps / render.fps_base,
    'width': int(render.resolution_x * size),
    'height': int(render.resolution_y * size),
    'type': 'png',
}), flush=True)
bpy.app.handlers.render_write.append(lambda *_: print('OVERSHOOT frame', flush=True))
bpy.ops.render.render(animation=True)
";

/// Also runs inside Blender. A cube that turns, on a clear background, ready to be replaced.
const STARTER: &str = r"
import bpy, json, math, sys
wish = json.loads(sys.argv[sys.argv.index('--') + 1])
scene = bpy.context.scene
render = scene.render
render.resolution_x, render.resolution_y = wish['width'], wish['height']
render.resolution_percentage = 100
render.fps = max(1, round(wish['fps']))
render.fps_base = render.fps / wish['fps']
render.film_transparent = True
scene.frame_start, scene.frame_end = 1, int(wish['frames'])
scene.view_settings.view_transform = 'Standard'
cube = bpy.data.objects.get('Cube')
if cube:
    bevel = cube.modifiers.new('Soft edges', 'BEVEL')
    bevel.width, bevel.segments = 0.12, 6
    for face in cube.data.polygons:
        face.use_smooth = True
    material = cube.active_material
    shader = next((node for node in material.node_tree.nodes if node.type == 'BSDF_PRINCIPLED'), None) if material and material.node_tree else None
    if shader:
        shader.inputs['Base Color'].default_value = (0.05, 0.22, 0.9, 1)
        shader.inputs['Roughness'].default_value = 0.3
    cube.rotation_euler = (0, 0, 0)
    cube.keyframe_insert('rotation_euler', frame=scene.frame_start)
    cube.rotation_euler = (0, 0, math.pi)
    cube.keyframe_insert('rotation_euler', frame=scene.frame_end)
bpy.ops.wm.save_as_mainfile(filepath=wish['file'], compress=False)
";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    #[test]
    fn frames_are_kept_by_the_name_of_the_scene() {
        let room = Room::new("blender-frames");
        let list = Frames { first: 1, count: 48, fps: 24.0, width: 1920, height: 1080, kind: "png".into(), blend: 7 };
        room.put("blender/logo.blend", "x");
        let folder = folder_of(&room.0, &room.0.join("blender/logo.blend"));
        assert_eq!(folder, room.0.join("blender/frames/logo"));
        assert_eq!(frames_in(&folder), None);
        room.put("blender/frames/logo/frames.json", serde_json::to_string(&list).unwrap());
        assert_eq!(frames_in(&folder), Some(list));
        room.put("blender/frames/old/frames.json", r#"{"first":1,"count":2,"fps":25,"width":10,"height":10,"type":"jpg"}"#);
        assert_eq!(frames_in(&room.0.join("blender/frames/old")).unwrap().blend, 0, "a list without a date still works");
    }

    #[test]
    fn finds_the_line_that_matters() {
        assert_eq!(reason("Read prefs\nTraceback\nRuntimeError: Error: this scene has no camera.\n\nBlender quit\n"), "RuntimeError: Error: this scene has no camera.");
        assert_eq!(reason("one\ntwo\n"), "two");
        assert_eq!(reason(""), "");
    }
}

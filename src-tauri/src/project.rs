//! A project is one folder with everything a video needs. This side lists, reads and writes its
//! files, tells the window when someone else changes them, and touches nothing outside the folder.

use crate::sort::{self, Move};
use crate::{data_dir, explain};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use objc2_foundation::{NSFileManager, NSString, NSURL};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// The name of a project and its main composition.
pub const SETTINGS: &str = ".overshoot/overshoot.json";
/// Where projects from before version 0.4 have it. It stays there.
const OLD_SETTINGS: &str = "overshoot.json";
/// Overshoot's own corner of a project. Everything in it but the settings can be made again.
pub const CORNER: &str = ".overshoot";
pub const FOLDERS: [&str; 11] =
    ["script", "compositions", "assets/images", "assets/video", "assets/audio", "assets/fonts", "assets/models", "three", "blender", "render", "review"];
/// The folders that every project has. A project only needs one for fonts when it brings its own, and
/// adding a font makes it.
fn usual_folders() -> impl Iterator<Item = &'static str> {
    FOLDERS.into_iter().filter(|folder| *folder != crate::fonts::FOLDER)
}
/// More files than this is not a video project, but somebody's whole disk.
const MOST_FILES: usize = 5000;
/// A text file that is larger was not written by hand.
const LARGEST_TEXT: u64 = 8 * 1024 * 1024;

/// The project that is open now.
#[derive(Default)]
pub struct Workspace(Mutex<Option<Opened>>);

struct Opened {
    root: PathBuf,
    /// Tells when files change, for as long as it is kept.
    _watcher: Option<RecommendedWatcher>,
}

impl Workspace {
    fn lock(&self) -> MutexGuard<'_, Option<Opened>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn root(&self) -> Result<PathBuf, String> {
        self.lock().as_ref().map(|open| open.root.clone()).ok_or_else(|| "No project is open.".into())
    }

    /// Opens a folder without a window, for the command line.
    pub fn enter(&self, root: PathBuf) {
        *self.lock() = Some(Opened { root, _watcher: None });
    }

    fn place(&self, inside: &str) -> Result<PathBuf, String> {
        place(&self.root()?, inside)
    }

    pub fn holds(&self, path: &Path) -> bool {
        self.root().is_ok_and(|root| path.canonicalize().is_ok_and(|path| path.starts_with(root)))
    }
}

/// A path in the project as a path on the disk. Refuses everything that leads out of the folder,
/// also by way of a link, because the pages of a project can ask for files too.
pub fn place(root: &Path, inside: &str) -> Result<PathBuf, String> {
    let refused = || format!("“{inside}” is not in the project folder.");
    let relative = Path::new(inside);
    if inside.is_empty() || !relative.components().all(|part| matches!(part, Component::Normal(_))) {
        return Err(refused());
    }
    let full = root.join(relative);
    let known = full.ancestors().find(|part| part.symlink_metadata().is_ok()).ok_or_else(refused)?;
    match known.canonicalize() {
        Ok(real) if real.starts_with(root) => Ok(full),
        _ => Err(refused()),
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Composition,
    Script,
    Image,
    Video,
    Audio,
    Font,
    Model,
    Blender,
    Code,
    Other,
}

impl Kind {
    pub fn of(path: &Path) -> Self {
        let ext = path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
        match ext.as_str() {
            "html" | "htm" => Self::Composition,
            "md" | "markdown" | "txt" | "rtf" | "doc" | "docx" | "pages" | "pdf" | "fountain" | "srt" | "vtt" => Self::Script,
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "heic" | "tif" | "tiff" | "bmp" => Self::Image,
            "mp4" | "mov" | "m4v" | "webm" | "mkv" | "avi" | "mxf" | "mts" => Self::Video,
            "mp3" | "wav" | "m4a" | "aac" | "aif" | "aiff" | "ogg" | "flac" | "opus" | "caf" => Self::Audio,
            "ttf" | "otf" | "ttc" | "woff" | "woff2" => Self::Font,
            "glb" | "gltf" | "obj" | "mtl" | "fbx" | "stl" | "ply" | "usdz" | "usd" | "usda" | "usdc" | "hdr" | "exr" | "dae" => Self::Model,
            "blend" => Self::Blender,
            "js" | "mjs" | "css" | "json" | "ts" | "glsl" | "lottie" => Self::Code,
            _ => Self::Other,
        }
    }

    /// Where a new file of this kind goes.
    pub fn folder(self) -> Option<&'static str> {
        Some(match self {
            Self::Script => "script",
            Self::Image => "assets/images",
            Self::Video => "assets/video",
            Self::Audio => "assets/audio",
            Self::Font => "assets/fonts",
            Self::Model => "assets/models",
            Self::Blender => "blender",
            Self::Composition | Self::Code | Self::Other => return None,
        })
    }
}

#[derive(Serialize, Debug)]
pub struct Entry {
    pub path: String,
    pub kind: Kind,
    pub size: u64,
    pub modified: u64,
}

/// Folders that hold no work of a person: made by a tool, and often huge.
pub fn is_machinery(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "__pycache__" | "venv")
}

/// Every file in the project, by path.
pub fn list(root: &Path) -> io::Result<Vec<Entry>> {
    let mut found = Vec::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder)?.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(info) = entry.metadata() else { continue };
            if is_machinery(&name) {
                continue;
            }
            if info.is_dir() {
                if relative(root, &path) != "blender/frames" {
                    folders.push(path);
                }
                continue;
            }
            if !info.is_file() || found.len() >= MOST_FILES {
                continue;
            }
            let mut kind = Kind::of(&path);
            if kind == Kind::Composition && !is_composition(&path, info.len()) {
                kind = Kind::Code;
            }
            let modified = info.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).unwrap_or_default().as_secs();
            found.push(Entry { path: relative(root, &path), kind, size: info.len(), modified });
        }
    }
    found.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));
    Ok(found)
}

fn is_composition(path: &Path, size: u64) -> bool {
    size <= LARGEST_TEXT && fs::read(path).is_ok_and(|bytes| bytes.windows(19).any(|part| part == b"data-composition-id"))
}

/// A path as the window knows it. "Render/a.mp4" and "render/a.mp4" are the same file on most Macs,
/// so the folders of a project go by their own name, however somebody wrote it.
pub fn relative(root: &Path, path: &Path) -> String {
    let inside = path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned();
    for folder in FOLDERS.iter().copied().chain(["assets"]) {
        let Some((start, rest)) = inside.split_at_checked(folder.len()) else { continue };
        if !start.eq_ignore_ascii_case(folder) || !(rest.is_empty() || rest.starts_with('/')) {
            continue;
        }
        if start != folder && is_same(&root.join(start), &root.join(folder)) {
            return format!("{folder}{rest}");
        }
        break;
    }
    inside
}

fn is_same(a: &Path, b: &Path) -> bool {
    let number = |path: &Path| fs::metadata(path).ok().map(|info| (info.dev(), info.ino()));
    number(a).is_some() && number(a) == number(b)
}

/// Written to a second file first, so nobody ever reads half a file.
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let half = path.with_file_name(format!(".{}.half", path.file_name().unwrap_or_default().to_string_lossy()));
    fs::write(&half, bytes)?;
    // A file keeps the rights it had.
    if let Ok(info) = fs::metadata(path) {
        let _ = fs::set_permissions(&half, info.permissions());
    }
    fs::rename(half, path)
}

/// `logo.png`, or `logo-2.png` when that name is taken.
pub fn free_name(folder: &Path, name: &str) -> PathBuf {
    let path = Path::new(name);
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let ext = path.extension().map(|ext| format!(".{}", ext.to_string_lossy())).unwrap_or_default();
    (1..)
        .map(|n| folder.join(if n == 1 { name.to_owned() } else { format!("{stem}-{n}{ext}") }))
        .find(|path| path.symlink_metadata().is_err())
        .expect("there is always a next number")
}

/* Opening */

#[derive(Serialize, Deserialize, Clone)]
struct Recent {
    path: PathBuf,
    name: String,
}

#[derive(Serialize)]
pub struct Project {
    path: PathBuf,
    /// The file with the settings, from the project folder.
    settings_path: &'static str,
    settings: Map<String, Value>,
    files: Vec<Entry>,
}

/// What somebody picked or dropped on the window.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Look {
    Project,
    Folder {
        name: String,
        plan: sort::Plan,
        /// Compositions that are there already, and the names of the files next to them.
        compositions: Vec<String>,
        taken: Vec<String>,
    },
    File,
}

#[tauri::command(async)]
pub fn pick_project(window: WebviewWindow) -> Option<PathBuf> {
    let dialog = window.dialog().file().set_parent(&window).set_title("Choose the folder for your project").set_can_create_directories(true);
    dialog.blocking_pick_folder()?.into_path().ok()
}

#[tauri::command(async)]
pub fn look_at(path: PathBuf) -> Result<Look, String> {
    let info = fs::metadata(&path).map_err(|error| explain(&error))?;
    if !info.is_dir() {
        return Ok(Look::File);
    }
    if settings_at(&path).is_some() {
        return Ok(Look::Project);
    }
    if let Some(reason) = too_wide(&path) {
        return Err(reason);
    }
    let fail = |error: io::Error| explain(&error);
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let plan = sort::plan(&path).map_err(fail)?;
    let compositions = list(&path).map_err(fail)?.into_iter().filter(|file| file.kind == Kind::Composition).map(|file| file.path).collect();
    let taken = fs::read_dir(&path).map_err(fail)?.flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    Ok(Look::Folder { name, plan, compositions, taken })
}

/// A project needs a folder of its own. In these places it would mix with everything else.
fn too_wide(path: &Path) -> Option<String> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let shared = ["", "Desktop", "Documents", "Downloads", "Movies", "Pictures", "Music", "Library"].iter().any(|name| path == home.join(name));
    let disk = path.parent().is_none() || path.parent() == Some(Path::new("/Volumes")) || path.parent() == Some(Path::new("/"));
    (shared || disk).then(|| "A project needs a folder of its own. Make a new folder in there and choose that one.".into())
}

/// Turns a folder into a project. `files` are written only where there is nothing yet, and `moves`
/// are the files the person agreed to have sorted.
#[tauri::command(async)]
pub fn create_project(path: PathBuf, files: Vec<(String, String)>, moves: Vec<Move>) -> Result<(), String> {
    if let Some(reason) = too_wide(&path) {
        return Err(reason);
    }
    let fail = |error: io::Error| format!("The project could not be made. {}", explain(&error));
    let root = path.canonicalize().map_err(fail)?;
    for folder in usual_folders() {
        fs::create_dir_all(root.join(folder)).map_err(fail)?;
    }
    sort::run(&root, &moves).map_err(fail)?;
    for (inside, text) in files {
        let file = place(&root, &inside)?;
        if file.symlink_metadata().is_err() {
            write(&file, text.as_bytes()).map_err(fail)?;
        }
    }
    Ok(())
}

/// Puts the files of the last sorting back where they were. Returns how many.
#[tauri::command(async)]
pub fn undo_sort(workspace: State<'_, Workspace>) -> Result<usize, String> {
    sort::undo(&workspace.root()?).map_err(|error| explain(&error))
}

#[tauri::command(async)]
pub fn open_project(path: PathBuf, app: AppHandle, workspace: State<'_, Workspace>) -> Result<Project, String> {
    let fail = |error: &io::Error| format!("Can’t open this project. {}", explain(error));
    let root = path.canonicalize().map_err(|error| fail(&error))?;
    let settings = settings(&root)?;
    for folder in usual_folders() {
        // On a disk that can't be written to, the project can still be looked at.
        let _ = fs::create_dir_all(root.join(folder));
    }
    let _ = furnish(&root);
    let files = list(&root).map_err(|error| fail(&error))?;
    let watcher = watch(&root, app.clone()).ok();
    *workspace.lock() = Some(Opened { root: root.clone(), _watcher: watcher });

    let name = settings.get("name").and_then(Value::as_str).unwrap_or("Project").to_owned();
    let mut recent = recents(&app);
    recent.retain(|one| one.path != root);
    recent.insert(0, Recent { path: root.clone(), name });
    recent.truncate(12);
    remember(&app, &root, &recent);
    Ok(Project { settings_path: settings_at(&root).unwrap_or(SETTINGS), path: root, settings, files })
}

/// Where the settings of this project are, when it is one.
fn settings_at(root: &Path) -> Option<&'static str> {
    [SETTINGS, OLD_SETTINGS].into_iter().find(|file| root.join(file).is_file())
}

pub fn settings(root: &Path) -> Result<Map<String, Value>, String> {
    let file = settings_at(root).ok_or_else(|| format!("There is no {SETTINGS} in this folder, so it is not an Overshoot project."))?;
    let bytes = fs::read(root.join(file)).map_err(|error| format!("{file} can’t be read. {}", explain(&error)))?;
    match serde_json::from_slice(&bytes) {
        Ok(Value::Object(settings)) => Ok(settings),
        _ => Err(format!("{file} can’t be read. It should hold a name and the main composition, like {{ \"name\": \"My video\", \"main\": \"index.html\" }}.")),
    }
}

/// The small command that lets an AI agent see frames and render the video.
fn furnish(root: &Path) -> io::Result<()> {
    let corner = root.join(CORNER);
    fs::create_dir_all(&corner)?;
    // Git keeps the settings, and nothing else in here.
    fs::write(corner.join(".gitignore"), "*\n!.gitignore\n!overshoot.json\n")?;
    let app = std::env::current_exe()?;
    let quoted = app.to_string_lossy().replace('\'', r"'\''");
    let script = format!("#!/bin/sh\n# Lets an AI agent look at this project and render it. Overshoot writes this file.\nexec '{quoted}' \"$@\" --project \"$(cd \"$(dirname \"$0\")/..\" && pwd)\"\n");
    let file = corner.join("cli");
    fs::write(&file, script)?;
    fs::set_permissions(file, fs::Permissions::from_mode(0o755))
}

/// Nothing is open after this, also no video, so the next start shows the first screen.
#[tauri::command(async)]
pub fn close_project(app: AppHandle, workspace: State<'_, Workspace>) {
    *workspace.lock() = None;
    if let Ok(folder) = data_dir(&app) {
        let _ = fs::remove_file(folder.join("last.txt"));
    }
}

fn recents(app: &AppHandle) -> Vec<Recent> {
    let read = || serde_json::from_slice(&fs::read(data_dir(app).ok()?.join("projects.json")).ok()?).ok();
    read().unwrap_or_default()
}

/// Only used to get back to work quickly, so a failure here is not worth an error.
fn remember(app: &AppHandle, last: &Path, recent: &[Recent]) {
    let Ok(folder) = data_dir(app) else { return };
    let _ = fs::create_dir_all(&folder);
    let _ = fs::write(folder.join("projects.json"), json!(recent).to_string());
    let _ = fs::write(folder.join("last.txt"), last.as_os_str().as_encoded_bytes());
}

/// Projects from before that are still there.
#[tauri::command(async)]
pub fn recent_projects(app: AppHandle) -> Value {
    json!(recents(&app).into_iter().filter(|one| settings_at(&one.path).is_some()).collect::<Vec<_>>())
}

/// Tells the window which files changed, a moment after the last change of a group.
fn watch(root: &Path, app: AppHandle) -> notify::Result<RecommendedWatcher> {
    let (sender, receiver) = channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if event.kind.is_access() {
            return;
        }
        for path in event.paths {
            let _ = sender.send(path);
        }
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        while let Ok(first) = receiver.recv() {
            let mut paths = BTreeSet::from([relative(&root, &first)]);
            loop {
                match receiver.recv_timeout(Duration::from_millis(80)) {
                    Ok(path) => paths.insert(relative(&root, &path)),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                };
            }
            paths.retain(|path| !path.split('/').any(is_machinery) && !path.ends_with(".half"));
            if !paths.is_empty() {
                let _ = app.emit("files-changed", paths);
            }
        }
    });
    Ok(watcher)
}

/* Files */

#[tauri::command(async)]
pub fn list_files(workspace: State<'_, Workspace>) -> Result<Vec<Entry>, String> {
    list(&workspace.root()?).map_err(|error| explain(&error))
}

pub fn text_of(path: &Path) -> Result<String, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let info = fs::metadata(path).map_err(|error| format!("Can’t open “{name}”. {}", explain(&error)))?;
    if info.len() > LARGEST_TEXT {
        return Err(format!("“{name}” is too large to edit here."));
    }
    let bytes = fs::read(path).map_err(|error| format!("Can’t open “{name}”. {}", explain(&error)))?;
    String::from_utf8(bytes).map_err(|_| format!("“{name}” is not a text file."))
}

#[tauri::command(async)]
pub fn read_text(path: String, workspace: State<'_, Workspace>) -> Result<String, String> {
    text_of(&workspace.place(&path)?)
}

/// `seen` is what the window thinks is in the file. When somebody else has changed it in the
/// meantime nothing is written, so an edit here can't wipe out the work of an agent.
#[tauri::command]
pub fn write_text(path: String, text: String, seen: Option<String>, workspace: State<'_, Workspace>) -> Result<bool, String> {
    let file = workspace.place(&path)?;
    if let Some(seen) = seen {
        match fs::read(&file) {
            Ok(now) if now != seen.as_bytes() => return Ok(false),
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(format!("“{path}” could not be saved. {}", explain(&error))),
            _ => {}
        }
    }
    write(&file, text.as_bytes()).map_err(|error| format!("“{path}” could not be saved. {}", explain(&error)))?;
    Ok(true)
}

/// Makes a file that is not there yet. Returns the path it got.
#[tauri::command(async)]
pub fn make_file(path: String, text: String, workspace: State<'_, Workspace>) -> Result<String, String> {
    let wanted = workspace.place(&path)?;
    let folder = wanted.parent().ok_or("This file has no folder.")?;
    let file = free_name(folder, &wanted.file_name().unwrap_or_default().to_string_lossy());
    write(&file, text.as_bytes()).map_err(|error| format!("“{path}” could not be made. {}", explain(&error)))?;
    Ok(relative(&workspace.root()?, &file))
}

#[tauri::command(async)]
pub fn pick_files(window: WebviewWindow) -> Vec<PathBuf> {
    let dialog = window.dialog().file().set_parent(&window).set_title("Add files to the project");
    dialog.blocking_pick_files().unwrap_or_default().into_iter().filter_map(|file| file.into_path().ok()).collect()
}

/// Copies files into the project, each into the folder for its kind. Files that are already in the
/// project stay where they are.
#[tauri::command(async)]
pub fn import_files(paths: Vec<PathBuf>, workspace: State<'_, Workspace>) -> Result<Vec<Entry>, String> {
    let root = workspace.root()?;
    let mut added = Vec::new();
    for path in paths {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let fail = |error: io::Error| format!("“{name}” could not be added. {}", explain(&error));
        let info = fs::metadata(&path).map_err(fail)?;
        if info.is_dir() {
            return Err(format!("“{name}” is a folder. Add the files in it instead."));
        }
        let kind = Kind::of(&path);
        let file = if workspace.holds(&path) {
            path.canonicalize().map_err(fail)?
        } else {
            let folder = root.join(kind.folder().unwrap_or("assets"));
            let same = folder.join(&name);
            if fs::metadata(&same).is_ok_and(|old| old.len() == info.len()) && same_content(&same, &path).map_err(fail)? {
                same
            } else {
                fs::create_dir_all(&folder).map_err(fail)?;
                let target = free_name(&folder, &name);
                fs::copy(&path, &target).map_err(fail)?;
                target
            }
        };
        added.push(Entry { path: relative(&root, &file), kind, size: info.len(), modified: 0 });
    }
    Ok(added)
}

fn same_content(a: &Path, b: &Path) -> io::Result<bool> {
    use std::io::Read;
    let [mut a, mut b] = [io::BufReader::with_capacity(1 << 20, fs::File::open(a)?), io::BufReader::with_capacity(1 << 20, fs::File::open(b)?)];
    let [mut left, mut right] = [vec![0; 1 << 16], vec![0; 1 << 16]];
    loop {
        let count = a.read(&mut left)?;
        if count == 0 {
            return Ok(true);
        }
        b.read_exact(&mut right[..count])?;
        if left[..count] != right[..count] {
            return Ok(false);
        }
    }
}

#[tauri::command(async)]
pub fn rename_file(path: String, name: String, workspace: State<'_, Workspace>) -> Result<String, String> {
    let from = workspace.place(&path)?;
    let folder = from.parent().ok_or("This file has no folder.")?;
    let to = place(&workspace.root()?, &relative(&workspace.root()?, &folder.join(&name)))?;
    if name.contains('/') || name.starts_with('.') {
        return Err("This name can’t be used for a file.".into());
    }
    // On most Macs "Logo.png" and "logo.png" are the same file, and changing only that is fine.
    if to.exists() && to.canonicalize().ok() != from.canonicalize().ok() {
        return Err(format!("There is already a file called “{name}”."));
    }
    fs::rename(&from, &to).map_err(|error| explain(&error))?;
    Ok(relative(&workspace.root()?, &to))
}

/// Into the Trash, so it can be brought back.
#[tauri::command(async)]
pub fn trash_file(path: String, workspace: State<'_, Workspace>) -> Result<(), String> {
    let file = workspace.place(&path)?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
    NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None).map_err(|error| error.localizedDescription().to_string())
}

#[tauri::command(async)]
pub fn reveal_file(path: Option<String>, workspace: State<'_, Workspace>) -> Result<(), String> {
    let mut open = Command::new("/usr/bin/open");
    match path {
        Some(path) => open.arg("-R").arg(workspace.place(&path)?),
        None => open.arg(workspace.root()?),
    };
    open.status().map_err(|error| explain(&error))?;
    Ok(())
}

/// In the app the Mac uses for this kind of file. Code goes to a text editor, never to a browser or
/// anything that would run it.
#[tauri::command(async)]
pub fn open_file(path: String, workspace: State<'_, Workspace>) -> Result<(), String> {
    let file = workspace.place(&path)?;
    let mut open = Command::new("/usr/bin/open");
    if matches!(Kind::of(&file), Kind::Composition | Kind::Code | Kind::Other) {
        open.arg("-t");
    }
    open.arg(file).status().map_err(|error| explain(&error))?;
    Ok(())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A fresh folder, removed again at the end of the test.
    pub struct Room(pub PathBuf);

    impl Room {
        pub fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("overshoot-project-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
        pub fn put(&self, inside: &str, content: impl AsRef<[u8]>) {
            let file = self.0.join(inside);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, content).unwrap();
        }
        pub fn all(&self) -> Vec<String> {
            list(&self.0).unwrap().into_iter().map(|entry| entry.path).collect()
        }
    }

    impl Drop for Room {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn nothing_leads_out_of_the_folder() {
        let room = Room::new("jail");
        let outside = Room::new("outside");
        outside.put("secret.txt", "x");
        room.put("assets/logo.png", "x");
        std::os::unix::fs::symlink(&outside.0, room.0.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.0.join("later.txt"), room.0.join("dangling")).unwrap();
        for good in ["assets/logo.png", "assets/new.png", "new/deep/file.txt"] {
            assert_eq!(place(&room.0, good).unwrap(), room.0.join(good));
        }
        for bad in ["", "..", "../x", "assets/../../x", "/etc/passwd", "./x", "link/secret.txt", "link/new.txt", "dangling"] {
            assert!(place(&room.0, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn lists_work_and_leaves_out_machinery() {
        let room = Room::new("list");
        room.put("index.html", "<div data-composition-id=\"main\">");
        room.put("notes.html", "<p>no video</p>");
        room.put("assets/images/Logo.PNG", "x");
        room.put("node_modules/x/index.js", "x");
        room.put(".git/config", "x");
        room.put("blender/logo.blend", "x");
        room.put("blender/frames/logo/0001.png", "x");
        let kinds: Vec<_> = list(&room.0).unwrap().into_iter().map(|entry| (entry.path, entry.kind)).collect();
        let expected = [("assets/images/Logo.PNG", Kind::Image), ("blender/logo.blend", Kind::Blender), ("index.html", Kind::Composition), ("notes.html", Kind::Code)];
        assert_eq!(kinds, expected.map(|(path, kind)| (path.to_owned(), kind)));
    }

    #[test]
    fn folders_go_by_their_own_name() {
        let room = Room::new("case");
        for file in ["Render/Film.mp4", "ASSETS/Images/Logo.PNG", "Assets/other.png", "Blender/frames/a/0001.png", "Rendering/x.mp4", "Script"] {
            room.put(file, "x");
        }
        let same = room.0.join("render").exists(); // not on a disk that tells "a" from "A"
        let expected = ["assets/images/Logo.PNG", "assets/other.png", "render/Film.mp4", "Rendering/x.mp4", "script"];
        if same {
            assert_eq!(room.all(), expected);
        }
        fs::create_dir_all(room.0.join("Other")).unwrap();
        assert_eq!(relative(&room.0, &room.0.join("Other/render/x")), "Other/render/x", "only at the top");
        assert_eq!(relative(&room.0, &room.0.join("Три/é.png")), "Три/é.png");
    }

    #[test]
    fn new_files_never_replace_old_ones() {
        let room = Room::new("names");
        assert_eq!(free_name(&room.0, "a.png"), room.0.join("a.png"));
        room.put("a.png", "1");
        room.put("a-2.png", "2");
        assert_eq!(free_name(&room.0, "a.png"), room.0.join("a-3.png"));
        assert_eq!(free_name(&room.0, "folder"), room.0.join("folder"));
    }

    #[test]
    fn a_new_project_keeps_what_was_there() {
        let room = Room::new("create");
        room.put("AGENTS.md", "mine");
        let files = [(SETTINGS, "{\"name\":\"A\"}"), ("AGENTS.md", "yours"), ("script/script.md", "# A")];
        create_project(room.0.clone(), files.map(|(path, text)| (path.into(), text.into())).to_vec(), vec![]).unwrap();
        assert_eq!(fs::read_to_string(room.0.join("AGENTS.md")).unwrap(), "mine");
        assert_eq!(room.all(), ["AGENTS.md", "script/script.md"]);
        assert!(usual_folders().all(|folder| room.0.join(folder).is_dir()));
        assert!(!room.0.join("assets/fonts").exists(), "only when there is a font");
        assert_eq!(settings(&room.0).unwrap()["name"], "A");
        assert!(create_project(room.0.clone(), vec![("../x".into(), "x".into())], vec![]).is_err());
    }

    #[test]
    fn the_settings_of_older_projects_stay_where_they_are() {
        let room = Room::new("settings");
        assert!(settings(&room.0).is_err());
        room.put(OLD_SETTINGS, "{\"name\":\"Old\"}");
        assert_eq!((settings_at(&room.0), settings(&room.0).unwrap()["name"].as_str()), (Some(OLD_SETTINGS), Some("Old")));
        room.put(SETTINGS, "{\"name\":\"New\"}");
        assert_eq!((settings_at(&room.0), settings(&room.0).unwrap()["name"].as_str()), (Some(SETTINGS), Some("New")));
    }

    #[test]
    fn whole_disks_and_shared_folders_are_not_projects() {
        let home = PathBuf::from(std::env::var("HOME").unwrap());
        for wide in [PathBuf::from("/"), PathBuf::from("/Volumes/Disk"), home.clone(), home.join("Desktop"), home.join("Documents")] {
            assert!(too_wide(&wide).is_some(), "{}", wide.display());
        }
        assert!(too_wide(&home.join("Desktop/My video")).is_none());
        assert!(too_wide(Path::new("/Volumes/Disk/Videos")).is_none());
    }

    #[test]
    fn the_command_for_agents_can_be_run() {
        let room = Room::new("furnish");
        furnish(&room.0).unwrap();
        let file = room.0.join(".overshoot/cli");
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
        assert!(fs::read_to_string(file).unwrap().contains("--project"));
        assert!(room.all().is_empty(), "it does not show in the project");
    }

    #[test]
    fn compares_whole_files() {
        let room = Room::new("same");
        room.put("a", vec![7; 200_000]);
        room.put("b", vec![7; 200_000]);
        let mut other = vec![7; 200_000];
        other[199_999] = 8;
        room.put("c", other);
        assert!(same_content(&room.0.join("a"), &room.0.join("b")).unwrap());
        assert!(!same_content(&room.0.join("a"), &room.0.join("c")).unwrap());
    }
}

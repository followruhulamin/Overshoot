//! Renders that an AI agent starts with `.overshoot/cli` run in an Overshoot of their own. Each one
//! writes down how far it is, so the window that is open can show it and stop it.
//!
//! The notes are in the caches of this Mac and not in the project: a folder in a cloud would send
//! every one of them around. A render keeps its note locked, so one that nobody holds any more is
//! from a render that broke off.

use crate::cache_dir;
use crate::os::{lock_of, overwrite};
use crate::project::Workspace;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

/// Every note is this long, filled up with spaces, so a shorter one leaves nothing of the last behind.
const LENGTH: usize = 4096;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Note {
    /// The number of its process.
    id: u32,
    root: PathBuf,
    /// What is made: the composition, or the name it was given.
    name: String,
    /// Frames. The total is 0 until the first one is there.
    done: usize,
    total: usize,
    /// When the first frame was started, in milliseconds since 1970.
    since: u64,
}

fn folder(app: &AppHandle) -> Option<PathBuf> {
    cache_dir(app).ok().map(|folder| folder.join("renders"))
}

/// The note of a render of this process. It goes away with it.
pub struct Teller {
    note: Note,
    path: PathBuf,
    /// Nothing when it can't be written. The render goes on without it.
    file: Option<File>,
    /// Kept for as long as the render goes on, where the lock is a file of its own.
    _lock: Option<File>,
    last: Instant,
}

impl Teller {
    pub fn new(app: &AppHandle, root: &Path, name: &str) -> Self {
        Self::begin(folder(app).unwrap_or_default(), std::process::id(), root, name)
    }

    fn begin(folder: PathBuf, id: u32, root: &Path, name: &str) -> Self {
        let path = folder.join(format!("{id}.json"));
        let open = || {
            fs::create_dir_all(&folder)?;
            let _ = fs::remove_file(path.with_extension("stop"));
            let file = OpenOptions::new().write(true).create(true).truncate(true).open(&path)?;
            let apart = lock_of(&path);
            if apart == path {
                file.lock()?;
                return Ok((file, None));
            }
            let lock = File::create(apart)?;
            lock.lock()?;
            Ok::<_, std::io::Error>((file, Some(lock)))
        };
        let (file, lock) = open().map_or((None, None), |(file, lock)| (Some(file), lock));
        let note = Note { id, root: root.into(), name: name.into(), done: 0, total: 0, since: 0 };
        let teller = Self { note, path, file, _lock: lock, last: Instant::now() };
        teller.write();
        teller
    }

    fn write(&self) {
        let Some(file) = &self.file else { return };
        let mut text = serde_json::to_vec(&self.note).unwrap_or_default();
        if text.len() <= LENGTH {
            text.resize(LENGTH, b' ');
            let _ = overwrite(file, &text);
        }
    }

    /// Says how far it is, a few times a second at most. True when somebody wants it to stop.
    pub fn tell(&mut self, done: usize, total: usize) -> bool {
        let first = self.note.total == 0;
        if !first && done < total && self.last.elapsed() < Duration::from_millis(300) {
            return false;
        }
        if first {
            self.note.since = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64);
        }
        self.last = Instant::now();
        (self.note.done, self.note.total) = (done, total);
        self.write();
        self.path.with_extension("stop").exists()
    }
}

impl Drop for Teller {
    fn drop(&mut self) {
        if self.file.is_some() {
            forget(&self.path);
        }
    }
}

/// Takes away a note and what belongs to it.
fn forget(note: &Path) {
    for file in [note.to_path_buf(), note.with_extension("stop"), lock_of(note)] {
        let _ = fs::remove_file(file);
    }
}

/// The notes about a project, the oldest render first.
fn notes(folder: &Path, root: &Path) -> Vec<Note> {
    let mut found = Vec::new();
    for path in fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()) {
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        let Ok(file) = File::open(&path) else { continue };
        let held = if lock_of(&path) == path { file.try_lock().is_err() } else { File::open(lock_of(&path)).is_ok_and(|lock| lock.try_lock().is_err()) };
        if !held {
            // Nobody holds it. A new one is a moment away from being locked.
            let old = file.metadata().and_then(|info| info.modified()).is_ok_and(|time| time.elapsed().is_ok_and(|age| age > Duration::from_secs(5)));
            if old {
                forget(&path);
            }
            continue;
        }
        found.extend(fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Note>(&bytes).ok()).filter(|note| note.root == root));
    }
    found.sort_by_key(|note| (note.since == 0, note.since, note.id));
    found
}

/// Renders of the open project that another Overshoot is making.
#[tauri::command(async)]
pub fn renders_elsewhere(app: AppHandle, workspace: State<'_, Workspace>) -> Vec<Note> {
    let (Some(folder), Ok(root)) = (folder(&app), workspace.root()) else { return Vec::new() };
    notes(&folder, &root)
}

/// Asks one of them to stop. It hears that with its next frame.
#[tauri::command(async)]
pub fn stop_elsewhere(id: u32, app: AppHandle, workspace: State<'_, Workspace>) -> Result<(), String> {
    let folder = folder(&app).ok_or("The render can’t be reached.")?;
    if notes(&folder, &workspace.root()?).iter().any(|note| note.id == id) {
        fs::write(folder.join(format!("{id}.stop")), "").map_err(|error| crate::explain(&error))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    #[test]
    fn a_render_tells_how_far_it_is_until_it_ends() {
        let room = Room::new("elsewhere");
        let mine = Path::new("/a/film");
        let mut teller = Teller::begin(room.0.clone(), 7, mine, "index.html");
        assert_eq!(notes(&room.0, mine)[0].total, 0);
        assert!(!teller.tell(1, 90));
        let note = &notes(&room.0, mine)[0];
        assert_eq!((note.id, note.done, note.total, note.name.as_str()), (7, 1, 90, "index.html"));
        assert!(notes(&room.0, Path::new("/a/other")).is_empty(), "only of the project that is open");
        fs::write(room.0.join("7.stop"), "").unwrap();
        assert!(teller.tell(90, 90));
        drop(teller);
        assert!(notes(&room.0, mine).is_empty());
        assert_eq!(fs::read_dir(&room.0).unwrap().count(), 0, "nothing stays behind");
    }
}

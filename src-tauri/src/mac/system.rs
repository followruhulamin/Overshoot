//! Small things that are asked of macOS: Finder, the Trash, other apps, and paths.

use objc2::rc::Retained;
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2_foundation::{ns_string, NSActivityOptions, NSDictionary, NSFileManager, NSFileSystemFreeSize, NSNumber, NSProcessInfo, NSString, NSUserDefaults, NSURL};
use std::fs::{self, File};
use std::io;
use std::os::unix::fs::{FileExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;

pub const CURL: &str = "/usr/bin/curl";
/// What a file manager is called here.
pub const FILES: &str = "Finder";
pub const NO_BLENDER: &str = "Blender was not found on this Mac. Get it for free at blender.org and put it in your Applications folder.";

/// A program that runs behind the scenes.
pub fn quiet(program: impl AsRef<std::ffi::OsStr>) -> Command {
    Command::new(program)
}

/// macOS likes to turn "---" into a long dash while somebody types. In a script that is how a table
/// or a line across the page is made, so it has to stay what it is.
pub fn prepare() {
    let no = NSNumber::new_bool(false);
    let off = NSDictionary::from_slices(&[ns_string!("WebAutomaticDashSubstitutionEnabled")], &[no.as_ref()]);
    // SAFETY: the value is a number, which is what this setting is about.
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&off) };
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

/* Other apps */

/// Shows a file in its folder.
pub fn reveal(file: &Path) -> io::Result<()> {
    Command::new("/usr/bin/open").arg("-R").arg(file).status().map(|_| ())
}

/// Opens a folder, or a file in the app for its kind. `as_text` takes the text editor, whatever it is.
pub fn open(path: &Path, as_text: bool) -> io::Result<()> {
    let mut open = Command::new("/usr/bin/open");
    if as_text {
        open.arg("-t");
    }
    open.arg(path).status().map(|_| ())
}

/// True when a browser took the address.
pub fn browse(url: &str) -> io::Result<bool> {
    Command::new("/usr/bin/open").arg(url).status().map(|status| status.success())
}

/// Into the Trash, so it can be brought back.
pub fn trash(file: &Path) -> Result<(), String> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
    NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None).map_err(|error| error.localizedDescription().to_string())
}

/// Blender, wherever it was put.
pub fn blender() -> Option<PathBuf> {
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

/* Files */

/// The path without links and detours.
pub fn real(path: &Path) -> io::Result<PathBuf> {
    path.canonicalize()
}

/// A path as people and the window write it.
pub fn shown(path: &Path) -> PathBuf {
    path.into()
}

/// The same for a part of one.
pub fn slashed(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub fn is_same(a: &Path, b: &Path) -> bool {
    let number = |path: &Path| fs::metadata(path).ok().map(|info| (info.dev(), info.ino()));
    number(a).is_some() && number(a) == number(b)
}

/// The place for somebody's own folders, and the names of those that are shared by everything.
pub fn home() -> Option<(PathBuf, &'static [&'static str])> {
    Some((std::env::var_os("HOME")?.into(), &["", "Desktop", "Documents", "Downloads", "Movies", "Pictures", "Music", "Library"]))
}

pub fn is_disk(path: &Path) -> bool {
    path.parent().is_none() || path.parent() == Some(Path::new("/Volumes")) || path.parent() == Some(Path::new("/"))
}

pub fn room_on(folder: &Path) -> u64 {
    // SAFETY: only reads what is known about a disk.
    unsafe {
        let about = NSFileManager::defaultManager().attributesOfFileSystemForPath_error(&NSString::from_str(&folder.to_string_lossy()));
        about.ok().and_then(|about| about.objectForKey(NSFileSystemFreeSize)?.downcast::<NSNumber>().ok()).map_or(0, |size| size.as_u64())
    }
}

/// Whether a name can be that of a file here.
pub fn is_file_name(name: &str) -> bool {
    !name.contains('/')
}

pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
}

/// Replaces the start of a file.
pub fn overwrite(file: &File, bytes: &[u8]) -> io::Result<()> {
    file.write_all_at(bytes, 0)
}

/// The file that is locked while a note is in use. Others can still read one that is locked.
pub fn lock_of(note: &Path) -> PathBuf {
    note.into()
}

/// The small command that lets an AI agent see frames and render the video.
pub fn write_command(corner: &Path, app: &Path) -> io::Result<()> {
    let quoted = app.to_string_lossy().replace('\'', r"'\''");
    let script = format!("#!/bin/sh\n# Lets an AI agent look at this project and render it. Overshoot writes this file.\nexec '{quoted}' \"$@\" --project \"$(cd \"$(dirname \"$0\")/..\" && pwd)\"\n");
    let file = corner.join("cli");
    fs::write(&file, script)?;
    fs::set_permissions(file, fs::Permissions::from_mode(0o755))
}

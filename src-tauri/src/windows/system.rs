//! Small things that are asked of Windows: Explorer, the Recycle Bin, other apps, and paths.

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::FileExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
use windows::core::{Interface, PCWSTR};
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows::Win32::System::Console::{AttachConsole, GetStdHandle, ATTACH_PARENT_PROCESS, STD_OUTPUT_HANDLE};
use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};

pub const CURL: &str = "curl.exe";
/// What a file manager is called here.
pub const FILES: &str = "Explorer";
pub const NO_BLENDER: &str = "Blender was not found on this PC. Get it for free at blender.org and install it.";

/// A program that runs behind the scenes, without a black window for its text.
pub fn quiet(program: impl AsRef<OsStr>) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// An app has no place for text. Started from a terminal, it uses that of the terminal. When a script
/// reads along there is one already.
pub fn prepare() {
    // SAFETY: plain calls without anything to keep.
    unsafe {
        let there = GetStdHandle(STD_OUTPUT_HANDLE).is_ok_and(|handle| !handle.is_invalid() && !handle.0.is_null());
        if !there {
            let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }
}

/// Keeps the computer and its screen on, for as long as the thread that made it has it.
pub struct Awake(());

impl Awake {
    pub fn new(_: &str) -> Self {
        // SAFETY: only sets a flag for this thread.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) };
        Self(())
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        // SAFETY: as above.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    }
}

/// Keys such as Ctrl+R and F5 belong to Overshoot here, and not to the browser in its window. The
/// browser would load the page again, and with that close everything that is open.
pub fn leave_keys(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|view| {
        // SAFETY: Tauri hands out the view of this window, on the thread that it belongs to.
        let done = unsafe { view.controller().CoreWebView2().and_then(|view| view.Settings()).and_then(|settings| settings.cast::<ICoreWebView2Settings3>()).and_then(|settings| settings.SetAreBrowserAcceleratorKeysEnabled(false)) };
        if let Err(error) = done {
            eprintln!("The browser keeps its keys: {error}");
        }
    });
}

/* Other apps */

/// Explorer only understands paths that are written the way of Windows.
fn native(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\")
}

/// Shows a file in its folder.
pub fn reveal(file: &Path) -> io::Result<()> {
    // Explorer wants the quotes around the path alone, which is not how arguments are usually passed.
    Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", native(file))).spawn().map(|_| ())
}

/// Opens a folder, or a file in the app for its kind. `as_text` takes the text editor, whatever it is.
pub fn open(path: &Path, as_text: bool) -> io::Result<()> {
    Command::new(if as_text { "notepad.exe" } else { "explorer.exe" }).arg(native(path)).spawn().map(|_| ())
}

/// True when a browser took the address.
pub fn browse(url: &str) -> io::Result<bool> {
    Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", url]).status().map(|status| status.success())
}

/// Into the Recycle Bin, so it can be brought back.
pub fn trash(file: &Path) -> Result<(), String> {
    trash::delete(native(file)).map_err(|error| error.to_string())
}

/// The newest Blender, where its installer, Steam or the Microsoft Store puts it.
pub fn blender() -> Option<PathBuf> {
    let program = |folder: PathBuf| Some(folder.join("blender.exe")).filter(|program| program.is_file());
    let homes = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"].into_iter().filter_map(std::env::var_os).map(PathBuf::from);
    for home in homes {
        let mut versions: Vec<_> = fs::read_dir(home.join("Blender Foundation")).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        // "Blender 4.10" is newer than "Blender 4.9".
        versions.sort_by_key(|path| path.to_string_lossy().split(|letter: char| !letter.is_ascii_digit()).filter_map(|part| part.parse::<u32>().ok()).collect::<Vec<_>>());
        if let Some(found) = versions.into_iter().rev().find_map(program).or_else(|| program(home.join("Steam/steamapps/common/Blender"))) {
            return Some(found);
        }
    }
    let path = std::env::var_os("PATH")?;
    let found = std::env::split_paths(&path).find_map(program);
    found.or_else(|| program(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Microsoft/WindowsApps")))
}

/* Files */

/// The path without links and detours, and without the `\\?\` that Windows likes to put in front.
pub fn real(path: &Path) -> io::Result<PathBuf> {
    dunce::canonicalize(path)
}

/// A path as the window writes it. Windows understands both kinds of slash.
pub fn shown(path: &Path) -> PathBuf {
    slashed(path).into()
}

/// The same for a part of one.
pub fn slashed(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

pub fn is_same(a: &Path, b: &Path) -> bool {
    real(a).is_ok_and(|a| real(b).is_ok_and(|b| a == b))
}

/// The place for somebody's own folders, and the names of those that are shared by everything.
pub fn home() -> Option<(PathBuf, &'static [&'static str])> {
    Some((std::env::var_os("USERPROFILE")?.into(), &["", "Desktop", "Documents", "Downloads", "Videos", "Pictures", "Music", "OneDrive", "OneDrive/Desktop", "OneDrive/Documents", "OneDrive/Pictures", "AppData"]))
}

pub fn is_disk(path: &Path) -> bool {
    path.parent().is_none()
}

pub fn room_on(folder: &Path) -> u64 {
    let name: Vec<u16> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: the name ends with a zero, and both live until the call is over.
    let asked = unsafe { GetDiskFreeSpaceExW(PCWSTR(name.as_ptr()), Some(&mut free), None, None) };
    asked.map_or(0, |()| free)
}

/// Whether a name can be that of a file here. A colon leads to a hidden part of a file, and some names
/// have been devices since the days of DOS.
pub fn is_file_name(name: &str) -> bool {
    const DEVICES: [&str; 4] = ["con", "prn", "aux", "nul"];
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_lowercase();
    let port = stem.strip_prefix("com").or(stem.strip_prefix("lpt")).is_some_and(|number| number.chars().count() == 1 && number != "0" && number.chars().all(char::is_numeric));
    !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) && !name.chars().any(char::is_control) && !name.ends_with(['.', ' ']) && !port && !DEVICES.contains(&stem.as_str())
}

/// Virus scanners and search look at every new file for a moment, and it can't be moved while they do.
pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
    for wait in [5, 20, 50, 100, 200] {
        match fs::rename(from, to) {
            Err(error) if matches!(error.raw_os_error(), Some(5 | 32 | 33)) => std::thread::sleep(Duration::from_millis(wait)),
            done => return done,
        }
    }
    fs::rename(from, to)
}

/// Replaces the start of a file.
pub fn overwrite(file: &File, bytes: &[u8]) -> io::Result<()> {
    file.seek_write(bytes, 0).map(|_| ())
}

/// The file that is locked while a note is in use. Nobody can read a file that is locked, so it is
/// not the note itself.
pub fn lock_of(note: &Path) -> PathBuf {
    note.with_extension("lock")
}

/// The small command that lets an AI agent see frames and render the video: one for the shell that
/// comes with Git, which many agents use, and one for PowerShell and the Command Prompt.
pub fn write_command(corner: &Path, app: &Path) -> io::Result<()> {
    let quoted = slashed(app).replace('\'', r"'\''");
    let script = format!(
        "#!/bin/sh\n# Lets an AI agent look at this project and render it. Overshoot writes this file.\nexec '{quoted}' \"$@\" --project \"$(cd \"$(dirname \"$0\")/..\" && (pwd -W 2>/dev/null || pwd))\"\n"
    );
    fs::write(corner.join("cli"), script)?;
    let quoted = native(app).replace('%', "%%");
    let script = format!("@echo off\r\nrem Lets an AI agent look at this project and render it. Overshoot writes this file.\r\nsetlocal\r\nchcp 65001 >nul\r\n\"{quoted}\" %* --project \"%~dp0..\"\r\nexit /b %errorlevel%\r\n");
    fs::write(corner.join("cli.cmd"), script)
}

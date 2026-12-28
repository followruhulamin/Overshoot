//! Overshoot: point at a spot in a video, write a comment, save a review for an AI agent.
//!
//! Everything you see is drawn by the window in `../src`. This side opens videos, handles
//! updates, and is the only part that touches files.

mod frames;
mod review;
mod still;
mod stream;
mod updater;

use frames::Frames;
use review::{Draft, Saving, Stamp};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::http::{header, StatusCode};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

const VIDEO_TYPES: [&str; 3] = ["mp4", "m4v", "mov"];

/// The video that is open now.
#[derive(Default)]
struct Session {
    turn: usize,
    draft: Draft,
    draft_path: PathBuf,
    saving: Option<Saving>,
}

#[derive(Default)]
struct Open {
    session: Mutex<Session>,
    /// Counts the videos that were opened, so a slow one can't replace a later one.
    turn: AtomicUsize,
}

impl Open {
    fn lock(&self) -> MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Serialize)]
struct OpenVideo {
    path: PathBuf,
    name: String,
    /// Where the window can load the video from.
    url: String,
    /// Missing when the file has no readable frame table. The window then works by time only.
    frames: Option<Frames>,
    comments: Value,
    /// The file was replaced after these comments were written.
    changed: bool,
}

#[tauri::command(async)]
fn pick_video(window: WebviewWindow) -> Option<PathBuf> {
    let dialog = window.dialog().file().set_parent(&window).add_filter("Video", &VIDEO_TYPES);
    dialog.blocking_pick_file()?.into_path().ok()
}

#[tauri::command(async)]
fn pick_folder(window: WebviewWindow) -> Option<PathBuf> {
    let dialog = window.dialog().file().set_parent(&window).set_title("Where should the review go?");
    dialog.blocking_pick_folder()?.into_path().ok()
}

/// The video from last time, if it is still there.
#[tauri::command(async)]
fn last_video(app: AppHandle) -> Option<PathBuf> {
    let path = PathBuf::from(fs::read_to_string(data_dir(&app).ok()?.join("last.txt")).ok()?);
    path.is_file().then_some(path)
}

#[tauri::command(async)]
fn open_video(path: PathBuf, app: AppHandle, open: State<'_, Open>) -> Result<OpenVideo, String> {
    let turn = open.turn.fetch_add(1, Ordering::SeqCst) + 1;
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let supported = path.extension().is_some_and(|ext| VIDEO_TYPES.iter().any(|known| ext.eq_ignore_ascii_case(known)));
    if !supported {
        return Err(format!("Overshoot opens MP4, M4V and MOV videos. “{name}” is something else."));
    }
    let stamp = Stamp::of(&path).map_err(|error| format!("Can’t open “{name}”. {}", explain(&error)))?;

    let data = data_dir(&app)?;
    let draft_path = review::draft_path(&data.join("drafts"), &path);
    let mut draft = review::load_draft(&draft_path).unwrap_or_default();
    if !draft.comments.is_array() {
        draft.comments = json!([]);
    }
    let replaced = draft.stamp != stamp;
    let changed = replaced && draft.comments != json!([]);
    if replaced {
        // A new render gets its own review folder. The old one still describes the old render.
        draft.folder = None;
    }
    draft.video = path.clone();
    draft.stamp = stamp;

    let url = format!("video://localhost/{turn}");
    let opened = OpenVideo { frames: frames::read(&path), comments: draft.comments.clone(), name, url, changed, path };
    let mut session = open.lock();
    if open.turn.load(Ordering::SeqCst) != turn {
        return Err("Another video was opened.".into());
    }
    // Only used to reopen the video next time, so a failure here is not worth an error.
    let _ = fs::create_dir_all(&data);
    let _ = fs::write(data.join("last.txt"), opened.path.as_os_str().as_encoded_bytes());
    if let Some(unfinished) = session.saving.take() {
        unfinished.cancel();
    }
    *session = Session { turn, draft, draft_path, saving: None };
    Ok(opened)
}

/// One frame as raw pixels: width and height (u32), its start time (f64), then RGBA.
#[tauri::command(async)]
fn grab_frame(time: f64, longest: u32, open: State<'_, Open>) -> Result<Response, String> {
    let video = open.lock().draft.video.clone();
    let still = still::take(&video, time, longest)?;
    let mut bytes = Vec::with_capacity(16 + still.rgba.len());
    bytes.extend((still.width as u32).to_le_bytes());
    bytes.extend((still.height as u32).to_le_bytes());
    bytes.extend(still.time.to_le_bytes());
    bytes.extend(still.rgba);
    Ok(Response::new(bytes))
}

/// Not async on purpose: these run one after another, so an older save can't win from a newer one.
#[tauri::command]
fn save_comments(comments: Value, open: State<'_, Open>) -> Result<(), String> {
    let mut session = open.lock();
    session.draft.comments = comments;
    review::save_draft(&session.draft_path, &session.draft)
        .map_err(|error| format!("Your comments could not be saved. {}", explain(&error)))
}

/// Goes next to the video, or back to where this review was saved before, unless the
/// person picked another folder.
#[tauri::command(async)]
fn begin_review(folder: Option<PathBuf>, open: State<'_, Open>) -> Result<(), String> {
    let mut session = open.lock();
    let mine = session.draft.folder.as_deref();
    let parent = folder
        .as_deref()
        .or(mine.and_then(Path::parent))
        .or(session.draft.video.parent())
        .ok_or("No video is open.")?;
    let saving = Saving::begin(&session.draft.video, parent, mine).map_err(|error| explain(&error))?;
    session.saving = Some(saving);
    Ok(())
}

/// The picture is the raw body of the call. Its file name comes in the `name` header.
#[tauri::command(async)]
fn save_picture(request: Request<'_>, open: State<'_, Open>) -> Result<(), String> {
    let name = request.headers().get("name").and_then(|name| name.to_str().ok()).unwrap_or_default();
    let InvokeBody::Raw(png) = request.body() else {
        return Err("The picture did not arrive.".into());
    };
    let session = open.lock();
    let saving = session.saving.as_ref().ok_or("No review is being saved.")?;
    saving.add_picture(name, png).map_err(|error| explain(&error))
}

/// Returns the finished review folder.
#[tauri::command(async)]
fn finish_review(markdown: String, open: State<'_, Open>) -> Result<PathBuf, String> {
    let mut session = open.lock();
    let saving = session.saving.take().ok_or("No review is being saved.")?;
    if let Err(error) = saving.finish(&markdown) {
        saving.cancel();
        return Err(explain(&error));
    }
    session.draft.folder = Some(saving.folder.clone());
    // The review itself is safe by now. Losing this link only means the next save uses a new folder.
    let _ = review::save_draft(&session.draft_path, &session.draft);
    Ok(saving.folder)
}

#[tauri::command(async)]
fn cancel_review(open: State<'_, Open>) {
    if let Some(saving) = open.lock().saving.take() {
        saving.cancel();
    }
}

#[tauri::command(async)]
fn show_review(open: State<'_, Open>) {
    let folder = open.lock().draft.folder.clone();
    if let Some(folder) = folder {
        let _ = Command::new("/usr/bin/open").arg("-R").arg(folder.join("review.md")).status();
    }
}

#[tauri::command(async)]
fn copy_text(text: String, app: AppHandle) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|error| error.to_string())
}

/// File errors in words that help, instead of "Operation not permitted (os error 1)".
fn explain(error: &io::Error) -> String {
    match error.kind() {
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => "Overshoot may not write in this folder.".into(),
        ErrorKind::StorageFull => "The disk is full.".into(),
        ErrorKind::NotFound => "The file or folder is not there any more.".into(),
        _ => format!("{error}."),
    }
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let check_updates = MenuItemBuilder::with_id("check-updates", "Check for Updates…").build(app)?;
    let update_settings = MenuItemBuilder::with_id("update-settings", "Update Settings…").accelerator("Cmd+,").build(app)?;
    let open = MenuItemBuilder::with_id("open", "Open Video…").accelerator("Cmd+O").build(app)?;
    let save = MenuItemBuilder::with_id("save", "Save Review").accelerator("Cmd+S").build(app)?;
    MenuBuilder::new(app)
        .items(&[
            &SubmenuBuilder::new(app, "Overshoot")
                .about(None)
                .separator()
                .item(&check_updates)
                .item(&update_settings)
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?,
            &SubmenuBuilder::new(app, "File").item(&open).item(&save).separator().close_window().build()?,
            &SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?,
            &SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?,
        ])
        .build()
}

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Open::default())
        .manage(updater::PendingUpdate::default())
        .register_asynchronous_uri_scheme_protocol("video", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                // Only the video that is open now can be loaded, never any other file.
                let video = {
                    let session = app.state::<Open>().inner().lock();
                    (request.uri().path() == format!("/{}", session.turn)).then(|| session.draft.video.clone())
                };
                let range = request.headers().get(header::RANGE).and_then(|range| range.to_str().ok());
                responder.respond(match video.map(|video| stream::answer(&video, range)) {
                    Some(Ok(response)) => response,
                    _ => stream::plain(StatusCode::NOT_FOUND),
                });
            });
        })
        .menu(menu)
        .on_menu_event(|app, event| {
            let _ = app.emit("menu", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            pick_video,
            pick_folder,
            last_video,
            open_video,
            grab_frame,
            save_comments,
            begin_review,
            save_picture,
            finish_review,
            cancel_review,
            show_review,
            copy_text,
            updater::get_app_version,
            updater::get_update_settings,
            updater::save_update_settings,
            updater::check_for_update,
            updater::install_update,
            updater::open_url,
        ]);

    #[cfg(debug_assertions)]
    let builder = scripted(builder);

    builder.run(tauri::generate_context!()).expect("Overshoot could not start");
}

/// Debug builds can run a script inside the real window. That is how the app is tested from
/// start to finish: `OVERSHOOT_SCRIPT=test.js`. Results come back as "report" events.
#[cfg(debug_assertions)]
fn scripted(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    use tauri::{webview::PageLoadEvent, ActivationPolicy, Listener, LogicalPosition};
    let Ok(script) = std::env::var("OVERSHOOT_SCRIPT") else { return builder };
    builder
        .setup(|app| {
            // Stay out of the way of whoever is using this Mac: no focus, no Dock icon, and only a
            // strip at the edge of the screen. macOS puts a window to sleep when none of it shows.
            app.set_activation_policy(ActivationPolicy::Accessory);
            let window = app.get_webview_window("main").expect("the window is there");
            if let Some(screen) = window.current_monitor()? {
                let width = screen.size().to_logical::<f64>(screen.scale_factor()).width;
                window.set_position(LogicalPosition::new(width - 24.0, 60.0))?;
            }
            window.set_always_on_top(true)?;
            Ok(())
        })
        .on_page_load(move |webview, page| {
            if page.event() != PageLoadEvent::Finished {
                return;
            }
            webview.listen_any("report", |event| println!("{}", event.payload()));
            let _ = webview.eval(fs::read_to_string(&script).expect("the test script can be read"));
        })
}

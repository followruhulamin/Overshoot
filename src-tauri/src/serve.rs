//! `project://localhost/…`: the open project as a small website, for the pages that show it.
//!
//! Files come straight from the folder. Pages get a few lines of Overshoot added at the top on
//! their way out, and `/__overshoot/…` holds what those lines ask for: the scripts that move a
//! page through time, three.js, and exact frames of videos.
//!
//! These pages run scripts that are not from Overshoot. They have an address of their own, so they
//! can't reach the window around them, its commands, or any file outside of the project.

use crate::project::{list, place, relative, Workspace};
use crate::{fonts, footage, proxy, render, stream};
use percent_encoding::percent_decode_str;
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, State, Url};

const OURS: &str = "__overshoot/";
/// Where `import … from 'three'` finds its files. The script that brings three.js along writes it.
const IMPORTS: &str = include_str!("../../src/vendor/three/imports.json");

/// Pages on the stage of the editor. In these every element has a number, so they are not quite
/// the same as the files.
#[derive(Default)]
pub struct Stage(Mutex<Pages>);

#[derive(Default)]
struct Pages {
    last: u32,
    /// The stage loads a new page behind the one that shows, so there can be a few at a time.
    kept: VecDeque<(u32, String)>,
}

/// Keeps a page for the stage and returns its number. It loads as `<file>?stage=<number>`.
#[tauri::command]
pub fn set_stage(html: String, stage: State<'_, Stage>) -> u32 {
    let mut pages = stage.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    pages.last += 1;
    let number = pages.last;
    pages.kept.push_back((number, html));
    if pages.kept.len() > 6 {
        pages.kept.pop_front();
    }
    number
}

/// The files that pages asked for, also the ones that were not there. When another file changes, no
/// page has to load again.
#[derive(Default)]
pub struct Asked(Mutex<HashSet<String>>);

impl Asked {
    fn add(&self, path: &str) {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(path.to_lowercase());
    }

    fn has(&self, path: &str) -> bool {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains(&path.to_lowercase())
    }
}

/// Whether a page on the stage may look different after these files changed. Fonts always count: every
/// page gets a list of all of them.
#[tauri::command]
pub fn is_used(paths: Vec<String>, asked: State<'_, Asked>) -> bool {
    paths.iter().any(|path| stream::kind(Path::new(path)).starts_with("font/") || asked.has(path))
}

impl Stage {
    fn page(&self, number: &str) -> Option<String> {
        let number: u32 = number.parse().ok()?;
        let pages = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        pages.kept.iter().find(|(known, _)| *known == number).map(|(_, html)| html.clone())
    }
}

pub fn answer(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let mut response = reply(app, request).unwrap_or_else(|problem| {
        let mut response = with(problem.into_bytes(), "text/plain; charset=utf-8");
        *response.status_mut() = StatusCode::NOT_FOUND;
        response
    });
    let headers = response.headers_mut();
    // Files change all the time while somebody works on them.
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    // The editor shows pictures and fonts of the project. No other page may read them.
    let origin = request.headers().get(header::ORIGIN).filter(|origin| is_app(origin.to_str().unwrap_or_default())).cloned();
    if let Some(origin) = origin {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    response
}

/// Where the window itself comes from. Windows has no addresses of an app's own, so there it looks
/// like a website.
pub const WINDOW: &str = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };

fn is_app(origin: &str) -> bool {
    origin == WINDOW || (cfg!(debug_assertions) && origin.starts_with("http://127.0.0.1:"))
}

fn reply(app: &AppHandle, request: &Request<Vec<u8>>) -> Result<Response<Vec<u8>>, String> {
    let url = Url::parse(&request.uri().to_string()).map_err(|error| error.to_string())?;
    let path = percent_decode_str(url.path().trim_start_matches('/')).decode_utf8().map_err(|error| error.to_string())?.into_owned();
    let asked = |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    let root = app.state::<Workspace>().root()?;
    let missing = || format!("{path} is not in the project.");
    // The small pictures in the list of files have a `v`. Those are not in a page.
    if asked("v").is_none() {
        let wanted = if path.starts_with(OURS) { asked("path") } else { Some(path.clone()) };
        if let Some(wanted) = wanted {
            let app = app.state::<Asked>();
            app.add(&wanted);
            if let Some(file) = find(&root, &wanted) {
                app.add(&relative(&root, &file));
            }
        }
    }

    if let Some(ours) = path.strip_prefix(OURS) {
        return match ours {
            "fonts.css" => Ok(with(fonts::sheet(&root).into_bytes(), "text/css; charset=utf-8")),
            "files" => {
                let files: Vec<_> = list(&root).map_err(|error| error.to_string())?.into_iter().map(|file| file.path).collect();
                Ok(with(serde_json::to_vec(&files).unwrap_or_default(), "application/json"))
            }
            "tell" => {
                render::told(app, request.body());
                Ok(with(Vec::new(), "text/plain"))
            }
            "frame" => {
                let number = |name| asked(name).and_then(|text| text.parse::<f64>().ok()).unwrap_or(0.0);
                let file = place(&root, &asked("path").unwrap_or_default())?;
                let frame = footage::frame(app, &file, number("time"), number("longest") as u32)?;
                Ok(with(frame, "application/octet-stream"))
            }
            // A page on the stage asks for a copy of a video that is quick to jump around in.
            "preview" => {
                let video = find(&root, &asked("path").unwrap_or_default()).ok_or_else(missing)?;
                let address = proxy::ask(app, &video).map(|(copy, _)| format!("/{OURS}preview/{}", copy.file_name().unwrap_or_default().to_string_lossy()));
                Ok(with(serde_json::to_vec(&address).unwrap_or_default(), "application/json"))
            }
            #[cfg(windows)]
            "stand-in" => {
                let file = find(&root, &asked("path").unwrap_or_default()).ok_or_else(missing)?;
                let address = proxy::stand_in(app, &file)?.map(|name| format!("/{OURS}preview/{name}"));
                Ok(with(serde_json::to_vec(&address).unwrap_or_default(), "application/json"))
            }
            _ if ours.starts_with("preview/") => {
                let copy = ours.strip_prefix("preview/").and_then(|name| name.rsplit_once('.')).map(|(key, _)| key).and_then(|key| proxy::by_key(app, key)).ok_or_else(missing)?;
                let range = request.headers().get(header::RANGE).and_then(|range| range.to_str().ok());
                stream::answer(&copy, range).map_err(|error| error.to_string())
            }
            _ => {
                let file = if ours.starts_with("three/") { format!("vendor/{ours}") } else { ours.to_owned() };
                let asset = app.asset_resolver().get(file).ok_or_else(missing)?;
                Ok(with(asset.bytes, stream::kind(Path::new(ours))))
            }
        };
    }

    // `.env`, `.git` and the like are nobody's business, least of all that of a script in a page.
    if path.split('/').any(|part| part.starts_with('.')) {
        return Err(missing());
    }
    let file = find(&root, &path);
    // The text as its author wrote it, to look for mistakes in.
    if asked("raw").is_some() {
        return Ok(with(std::fs::read(file.ok_or_else(missing)?).map_err(|error| error.to_string())?, "text/plain; charset=utf-8"));
    }
    if stream::kind(Path::new(&path)).starts_with("text/html") {
        let marked = asked("stage").and_then(|number| app.state::<Stage>().page(&number));
        let html = match marked {
            Some(html) => html,
            None => String::from_utf8_lossy(&std::fs::read(file.ok_or_else(missing)?).map_err(|error| error.to_string())?).into_owned(),
        };
        return Ok(with(furnish(&html).into_bytes(), "text/html; charset=utf-8"));
    }
    let range = request.headers().get(header::RANGE).and_then(|range| range.to_str().ok());
    stream::answer(&file.ok_or_else(missing)?, range).map_err(|error| error.to_string())
}

fn with(body: Vec<u8>, kind: &str) -> Response<Vec<u8>> {
    let mut response = Response::new(body);
    response.headers_mut().insert(header::CONTENT_TYPE, kind.parse().unwrap());
    response
}

/// Paths count from the project folder, whatever file they are in. A browser puts the folder of
/// that file in front, so a path that leads nowhere is tried again without it.
fn find(root: &Path, path: &str) -> Option<PathBuf> {
    let mut rest = path;
    loop {
        if let Some(file) = place(root, rest).ok().filter(|file| file.is_file()) {
            return Some(file);
        }
        rest = rest.split_once('/')?.1;
    }
}

/// Adds what Overshoot needs to a page. All of it goes on the line where the page starts, so the
/// line numbers in error messages stay those of the file.
fn furnish(html: &str) -> String {
    let html = html.trim_start_matches('\u{feff}');
    let (at, standard) = opening(html);
    // A page that brings its own three.js keeps it.
    let own = html.contains("type=\"importmap\"") || html.contains("type='importmap'") || html.contains("type=importmap");
    let map = if own { String::new() } else { format!(r#"<script type="importmap">{IMPORTS}</script>"#) };
    let doctype = if standard { "" } else { "<!doctype html>" };
    let extra = format!(r#"<script src="/__overshoot/runtime/prelude.js"></script><link rel="stylesheet" href="/__overshoot/fonts.css">{map}"#);
    [doctype, &html[..at], &extra, &html[at..]].concat()
}

/// Where the content of the head begins, and whether the page has a doctype. Without one a browser
/// follows the rules of the nineties, in which the same page can look different.
fn opening(html: &str) -> (usize, bool) {
    let mut at = 0;
    let mut standard = false;
    loop {
        let rest = html[at..].trim_start();
        let start = html.len() - rest.len();
        let tag = |name: &str| {
            let bytes = rest.as_bytes();
            bytes.len() > name.len() && bytes[..name.len()].eq_ignore_ascii_case(name.as_bytes()) && !bytes[name.len()].is_ascii_alphanumeric()
        };
        let end = if rest.starts_with("<!--") {
            rest.find("-->").map(|end| end + 3)
        } else if ["<!doctype", "<html", "<head"].iter().any(|name| tag(name)) {
            rest.find('>').map(|end| end + 1)
        } else {
            None
        };
        let Some(end) = end else { return (at, standard) };
        standard |= tag("<!doctype");
        at = start + end;
        if tag("<head") {
            return (at, standard);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    #[test]
    fn additions_go_first_and_keep_the_line_numbers() {
        let page = "<!doctype html>\n<html lang=\"en\">\n<!-- <head> -->\n  <head>\n    <title>A</title>";
        let done = furnish(page);
        assert!(done.starts_with("<!doctype html>\n<html lang=\"en\">\n<!-- <head> -->\n  <head><script src=\"/__overshoot/runtime/prelude.js\">"), "{done}");
        assert_eq!(done.lines().count(), page.lines().count());
        assert!(done.contains("\"three\":"));
    }

    #[test]
    fn pages_without_a_head_work_too() {
        assert!(furnish("<div>x</div>").starts_with("<!doctype html><script"));
        assert!(furnish("<template id=\"a\">").starts_with("<!doctype html><script"));
        assert!(furnish("<header>x</header>").starts_with("<!doctype html><script"));
        assert!(furnish("\u{feff}<!DOCTYPE HTML><body>").starts_with("<!DOCTYPE HTML><script"));
        assert!(furnish("").starts_with("<!doctype html><script"));
        assert!(furnish("<!-- never closed").starts_with("<!doctype html><script"));
    }

    #[test]
    fn a_page_keeps_its_own_import_map() {
        let own = r#"<!doctype html><script type="importmap">{"imports":{"three":"https://cdn/three.js"}}</script>"#;
        assert_eq!(furnish(own).matches("importmap").count(), 1);
    }

    #[test]
    fn paths_count_from_the_project_folder() {
        let room = Room::new("find");
        room.put("assets/logo.png", "x");
        room.put("compositions/near.png", "x");
        assert_eq!(find(&room.0, "assets/logo.png"), Some(room.0.join("assets/logo.png")));
        assert_eq!(find(&room.0, "compositions/assets/logo.png"), Some(room.0.join("assets/logo.png")));
        assert_eq!(find(&room.0, "compositions/near.png"), Some(room.0.join("compositions/near.png")));
        assert_eq!(find(&room.0, "assets/other.png"), None);
        assert_eq!(find(&room.0, "../secret"), None);
    }

    #[test]
    fn only_the_app_itself_may_read_across() {
        assert!(is_app(WINDOW));
        assert!(!is_app("https://example.com") && !is_app("null") && !is_app("project://localhost") && !is_app("http://project.localhost"));
    }
}

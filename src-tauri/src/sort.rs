//! Sorts a folder full of files into the folders of a project.
//!
//! First a plan, which the person sees, then the moves, then a list to undo them with. A file that
//! another file points to stays where it is, because moving it would break that link: the textures
//! of a Blender scene, the footage of an After Effects project, the pictures of a web page.

use crate::project::{free_name, is_machinery, place, relative, Kind, CORNER, FOLDERS};
use aho_corasick::AhoCorasick;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

/// With more files than this, sorting would do more harm than good.
const MOST_FILES: usize = 2000;
/// How much of a file is searched for the names of others.
const SEARCHED: u64 = 256 * 1024 * 1024;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Move {
    pub from: String,
    pub to: String,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Stay {
    pub path: String,
    pub reason: String,
}

#[derive(Serialize, Debug, Default)]
pub struct Plan {
    /// How many files are in the folder.
    pub files: usize,
    pub moves: Vec<Move>,
    pub stays: Vec<Stay>,
    /// Too many files to sort.
    pub crowded: bool,
}

/// Files that hold the paths of other files.
fn points_to_others(path: &Path) -> bool {
    let ext = path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    matches!(
        ext.as_str(),
        "html" | "htm" | "css" | "js" | "mjs" | "ts" | "json" | "xml" | "svg" | "blend" | "aep" | "aepx" | "aet" | "prproj" | "drp" | "fcpxml" | "edl" | "c4d" | "ma" | "mb"
            | "gltf" | "mtl" | "obj" | "fbx" | "usd" | "usda" | "usdc" | "dae" | "psd" | "psb" | "ai" | "indd" | "motn" | "hip" | "nk" | "spp"
    )
}

/// Folder names that say no more than the folder a file is going to.
const PLAIN: [&str; 40] = [
    "asset", "assets", "image", "images", "img", "imgs", "picture", "pictures", "photo", "photos", "graphics", "video", "videos", "footage", "clips", "movies", "audio", "sound", "sounds",
    "music", "sfx", "voice", "voiceover", "vo", "font", "fonts", "typeface", "typefaces", "model", "models", "3d", "doc", "docs", "document", "documents", "script", "scripts", "text", "blend",
    "blender",
];

/// Folders where people and other apps put finished videos. Those go to the review.
const FINISHED: [&str; 12] = ["render", "renders", "rendered", "export", "exports", "exported", "output", "outputs", "final", "finals", "delivery", "deliverables"];

pub fn plan(root: &Path) -> io::Result<Plan> {
    let mut files = Vec::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let Ok(info) = entry.metadata() else { continue };
            if is_machinery(&name) || info.is_symlink() {
                continue;
            }
            // A Mac app or a photo library is a folder too, but it only works in one piece.
            let package = path.extension().is_some() && ["Contents", "database", "Data"].iter().any(|inner| path.join(inner).is_dir());
            if info.is_dir() && !package {
                folders.push(path);
            } else if info.is_file() {
                files.push(path);
            }
        }
        if files.len() > MOST_FILES {
            return Ok(Plan { files: files.len(), crowded: true, ..Plan::default() });
        }
    }
    files.sort();

    let settled = |path: &Path| FOLDERS.iter().any(|folder| Path::new(&relative(root, &root.join(path))).starts_with(folder));
    let candidates: Vec<&Path> = files
        .iter()
        .filter_map(|file| file.strip_prefix(root).ok())
        .filter(|file| !settled(file) && Kind::of(file).folder().is_some() && !is_about_the_folder(file))
        .collect();

    let mut plan = Plan { files: files.len(), ..Plan::default() };
    let pinned = links(root, &files, &candidates);
    let mut taken = HashSet::new();
    for file in candidates {
        let from = file.to_string_lossy().into_owned();
        if let Some(reason) = pinned.get(file) {
            plan.stays.push(Stay { path: from, reason: reason.clone() });
            continue;
        }
        let to = destination(root, file, &mut taken);
        plan.moves.push(Move { from, to });
    }
    Ok(plan)
}

/// README.md and its kind describe the folder they are in.
fn is_about_the_folder(file: &Path) -> bool {
    let name = file.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    file.parent() == Some(Path::new("")) && matches!(name.as_str(), "readme" | "agents" | "claude" | "license" | "licence" | "changelog")
}

/// `footage/day 1/a.mov` goes to `assets/video/day 1/a.mov`, and `exports/a.mov` to `render/a.mov`.
/// The names of folders that mean something are kept, the ones that only say "videos" are not
/// needed any more.
fn destination(root: &Path, file: &Path, taken: &mut HashSet<PathBuf>) -> String {
    let kind = Kind::of(file);
    let parts: Vec<_> = file.parent().into_iter().flat_map(Path::components).map(|part| part.as_os_str().to_string_lossy()).collect();
    let is_in = |names: &[&str], part: &str| names.contains(&part.to_lowercase().as_str());
    let finished = kind == Kind::Video && parts.iter().any(|part| is_in(&FINISHED, part));
    let mut target = PathBuf::from(if finished { "render" } else { kind.folder().expect("only files with a place are sorted") });
    for part in &parts {
        if !is_in(&PLAIN, part) && !(finished && is_in(&FINISHED, part)) {
            target.push(part.as_ref());
        }
    }
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let mut path = target.join(name.as_ref());
    for n in 2.. {
        // Most Macs see no difference between "Logo.png" and "logo.png".
        let key = PathBuf::from(path.to_string_lossy().to_lowercase());
        if !root.join(&path).exists() && taken.insert(key) {
            break;
        }
        let stem = file.file_stem().unwrap_or_default().to_string_lossy();
        let ext = file.extension().map(|ext| format!(".{}", ext.to_string_lossy())).unwrap_or_default();
        path = target.join(format!("{stem}-{n}{ext}"));
    }
    path.to_string_lossy().into_owned()
}

/// Which files have to stay, and why. Both ends of a link stay: the file with the path in it, and
/// the file the path leads to.
fn links(root: &Path, files: &[PathBuf], candidates: &[&Path]) -> BTreeMap<PathBuf, String> {
    let mut stay = BTreeMap::new();
    let names: Vec<String> = candidates.iter().map(|file| file.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect();
    // Other apps save paths as plain text, with two bytes per letter, or with %20 for a space.
    let mut patterns = Vec::new();
    for (index, name) in names.iter().enumerate() {
        let wide = |bytes: fn(u16) -> [u8; 2]| name.encode_utf16().flat_map(bytes).collect::<Vec<u8>>();
        for pattern in BTreeSet::from([name.clone().into_bytes(), name.replace(' ', "%20").into_bytes(), wide(u16::to_le_bytes), wide(u16::to_be_bytes)]) {
            patterns.push((pattern, index));
        }
    }
    let Ok(search) = AhoCorasick::new(patterns.iter().map(|(pattern, _)| pattern)) else { return stay };

    for file in files.iter().filter(|file| points_to_others(file)) {
        let short = file.strip_prefix(root).unwrap_or(file);
        let label = short.to_string_lossy().into_owned();
        let Some(content) = readable(file) else {
            // Packed too tightly to look into. Everything next to it could be in use.
            let around = short.parent().unwrap_or(Path::new(""));
            for candidate in candidates.iter().filter(|candidate| candidate.starts_with(around)) {
                stay.entry(candidate.to_path_buf()).or_insert(format!("may be used by {label}"));
            }
            continue;
        };
        let mut used = BTreeSet::new();
        for found in search.find_overlapping_iter(&content) {
            // "logo.png" is not a mention when the text says "big-logo.png".
            let before = found.start().checked_sub(1).map(|at| content[at]);
            if before.is_some_and(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')) {
                continue;
            }
            used.insert(patterns[found.pattern().as_usize()].1);
        }
        used.retain(|&index| candidates[index] != short);
        if used.is_empty() {
            continue;
        }
        for index in used {
            stay.entry(candidates[index].to_path_buf()).or_insert(format!("used by {label}"));
        }
        if candidates.contains(&short) {
            stay.insert(short.to_path_buf(), "uses files next to it".into());
        }
    }
    stay
}

/// The content of a file, unpacked when it is a gzip file. Null when it is packed another way.
fn readable(file: &Path) -> Option<Vec<u8>> {
    let mut start = [0; 4];
    let mut content = Vec::new();
    let mut open = fs::File::open(file).ok()?;
    let count = open.read(&mut start).ok()?;
    let whole = io::Cursor::new(start[..count].to_vec()).chain(open);
    match start {
        [0x1f, 0x8b, ..] => GzDecoder::new(whole).take(SEARCHED).read_to_end(&mut content).ok()?,
        [0x28, 0xb5, 0x2f, 0xfd] => return None, // Zstandard, which newer versions of Blender use
        _ => whole.take(SEARCHED).read_to_end(&mut content).ok()?,
    };
    Some(content)
}

/// Moves the files and writes down where they came from.
pub fn run(root: &Path, moves: &[Move]) -> io::Result<()> {
    if moves.is_empty() {
        return Ok(());
    }
    let mut done = Vec::new();
    let mut result = Ok(());
    for one in moves {
        let (Ok(from), Ok(wanted)) = (place(root, &one.from), place(root, &one.to)) else {
            result = Err(io::Error::new(io::ErrorKind::InvalidInput, "a file outside of the project can’t be sorted"));
            break;
        };
        let folder = wanted.parent().unwrap_or(root);
        let moved = fs::create_dir_all(folder).and_then(|()| {
            let to = free_name(folder, &wanted.file_name().unwrap_or_default().to_string_lossy());
            fs::rename(&from, &to).map(|()| to)
        });
        match moved {
            Ok(to) => done.push(Move { from: one.from.clone(), to: to.strip_prefix(root).unwrap_or(&to).to_string_lossy().into_owned() }),
            Err(error) => {
                result = Err(error);
                break;
            }
        }
    }
    fs::create_dir_all(root.join(CORNER))?;
    fs::write(root.join(CORNER).join("sorted.json"), serde_json::to_vec_pretty(&done)?)?;
    if result.is_err() {
        // All or nothing. A folder that is half sorted is worse than one that is not.
        let _ = undo(root);
        return result;
    }
    for one in &done {
        tidy(root, Path::new(&one.from));
    }
    Ok(())
}

/// Takes away the folders that sorting has emptied.
fn tidy(root: &Path, file: &Path) {
    for folder in file.ancestors().skip(1).filter(|folder| !folder.as_os_str().is_empty()) {
        if FOLDERS.iter().any(|ours| Path::new(ours).starts_with(folder)) {
            return;
        }
        let full = root.join(folder);
        let only_settings = fs::read_dir(&full).is_ok_and(|entries| entries.flatten().all(|entry| entry.file_name() == ".DS_Store"));
        if !only_settings {
            return;
        }
        let _ = fs::remove_file(full.join(".DS_Store"));
        if fs::remove_dir(&full).is_err() {
            return;
        }
    }
}

/// Puts the files back. Those that were moved again or have a new neighbour in their old place are
/// left alone.
pub fn undo(root: &Path) -> io::Result<usize> {
    let list = root.join(CORNER).join("sorted.json");
    let moves: Vec<Move> = serde_json::from_slice(&fs::read(&list)?)?;
    let mut count = 0;
    for one in moves.iter().rev() {
        let (Ok(from), Ok(to)) = (place(root, &one.from), place(root, &one.to)) else { continue };
        if !to.is_file() || from.exists() {
            continue;
        }
        if let Some(folder) = from.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::rename(to, from)?;
        tidy(root, Path::new(&one.to));
        count += 1;
    }
    fs::remove_file(list)?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;
    use std::io::Write;

    fn moved(plan: &Plan) -> Vec<(&str, &str)> {
        plan.moves.iter().map(|one| (one.from.as_str(), one.to.as_str())).collect()
    }

    #[test]
    fn every_kind_has_its_folder() {
        let room = Room::new("sort-kinds");
        for file in ["logo.png", "take 1.mov", "vo.wav", "Inter.ttf", "robot.glb", "scene.blend", "script.docx", "notes.md", "README.md", "archive.zip", "footage/day 1/a.mp4", "music/loop.mp3"] {
            room.put(file, "x");
        }
        let plan = plan(&room.0).unwrap();
        assert_eq!(
            moved(&plan),
            [
                ("Inter.ttf", "assets/fonts/Inter.ttf"),
                ("footage/day 1/a.mp4", "assets/video/day 1/a.mp4"),
                ("logo.png", "assets/images/logo.png"),
                ("music/loop.mp3", "assets/audio/loop.mp3"),
                ("notes.md", "script/notes.md"),
                ("robot.glb", "assets/models/robot.glb"),
                ("scene.blend", "blender/scene.blend"),
                ("script.docx", "script/script.docx"),
                ("take 1.mov", "assets/video/take 1.mov"),
                ("vo.wav", "assets/audio/vo.wav"),
            ]
        );
        assert_eq!((plan.files, plan.stays.len()), (12, 0));
    }

    #[test]
    fn files_with_the_same_name_both_survive() {
        let room = Room::new("sort-same");
        for file in ["img/Logo.png", "images/logo.png", "assets/images/icon.png", "icon.png"] {
            room.put(file, file);
        }
        let plan = plan(&room.0).unwrap();
        assert_eq!(moved(&plan), [("icon.png", "assets/images/icon-2.png"), ("images/logo.png", "assets/images/logo.png"), ("img/Logo.png", "assets/images/Logo-2.png")]);
        run(&room.0, &plan.moves).unwrap();
        assert_eq!(room.all(), ["assets/images/icon-2.png", "assets/images/icon.png", "assets/images/Logo-2.png", "assets/images/logo.png"]);
        assert_eq!(fs::read_to_string(room.0.join("assets/images/Logo-2.png")).unwrap(), "img/Logo.png");
        assert!(!room.0.join("img").exists(), "empty folders go away");
    }

    #[test]
    fn linked_files_stay_together() {
        let room = Room::new("sort-links");
        room.put("page.html", "<img src=\"photo%20one.jpg\">");
        room.put("photo one.jpg", "x");
        room.put("logo.png", "x");
        room.put("big-logo.png", "x");
        room.put("style.css", "url(big-logo.png)");
        room.put("scene.blend", b"BLENDER-v500\0//wood.png\0");
        room.put("wood.png", "x");
        room.put("alone.blend", b"BLENDER-v500");
        room.put("comp.aep", "footage.mov".encode_utf16().flat_map(u16::to_be_bytes).collect::<Vec<_>>());
        room.put("footage.mov", "x");
        let plan = plan(&room.0).unwrap();
        assert_eq!(moved(&plan), [("alone.blend", "blender/alone.blend"), ("logo.png", "assets/images/logo.png")]);
        let stays: Vec<_> = plan.stays.iter().map(|one| format!("{}: {}", one.path, one.reason)).collect();
        assert_eq!(
            stays,
            ["big-logo.png: used by style.css", "footage.mov: used by comp.aep", "photo one.jpg: used by page.html", "scene.blend: uses files next to it", "wood.png: used by scene.blend"]
        );
    }

    #[test]
    fn looks_into_packed_files_or_stays_careful() {
        let room = Room::new("sort-packed");
        let mut packed = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        packed.write_all(b"<Media>shot.mov</Media>").unwrap();
        room.put("film/cut.prproj", packed.finish().unwrap());
        room.put("film/shot.mov", "x");
        room.put("film/other.mov", "x");
        room.put("scene/room.blend", [0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]);
        room.put("scene/wall.png", "x");
        room.put("logo.png", "x");
        let plan = plan(&room.0).unwrap();
        assert_eq!(moved(&plan), [("film/other.mov", "assets/video/film/other.mov"), ("logo.png", "assets/images/logo.png")]);
        assert_eq!(plan.stays.iter().map(|one| one.path.as_str()).collect::<Vec<_>>(), ["film/shot.mov", "scene/room.blend", "scene/wall.png"]);
    }

    #[test]
    fn a_folder_that_is_sorted_already_has_nothing_to_move() {
        let room = Room::new("sort-done");
        for file in ["assets/images/a.png", "render/film.mp4", "script/script.md", "blender/x.blend", ".git/logo.png", "node_modules/a/b.png"] {
            room.put(file, "x");
        }
        let plan = plan(&room.0).unwrap();
        assert!(plan.moves.is_empty() && plan.stays.is_empty());
        assert_eq!(plan.files, 4);
    }

    #[test]
    fn finished_videos_go_to_the_review() {
        let room = Room::new("sort-finished");
        for file in ["renders/film v10.mp4", "Exports/June/teaser.mov", "Exports/cover.png", "output.mp4", "render/old.mp4"] {
            room.put(file, "x");
        }
        assert_eq!(
            moved(&plan(&room.0).unwrap()),
            [
                ("Exports/June/teaser.mov", "render/June/teaser.mov"),
                ("Exports/cover.png", "assets/images/Exports/cover.png"),
                ("output.mp4", "assets/video/output.mp4"),
                ("renders/film v10.mp4", "render/film v10.mp4"),
            ]
        );
    }

    #[test]
    fn sorting_can_be_undone() {
        let room = Room::new("sort-undo");
        for file in ["a/b/one.png", "two.wav", "three.md"] {
            room.put(file, file);
        }
        let before = room.all();
        run(&room.0, &plan(&room.0).unwrap().moves).unwrap();
        assert_ne!(room.all(), before);
        fs::remove_file(room.0.join("assets/audio/two.wav")).unwrap(); // gone in the meantime
        assert_eq!(undo(&room.0).unwrap(), 2);
        assert_eq!(room.all(), ["a/b/one.png", "three.md"]);
        assert!(undo(&room.0).is_err(), "only once");
    }

    #[test]
    fn a_failed_sort_puts_everything_back() {
        let room = Room::new("sort-fail");
        room.put("one.png", "x");
        let moves = [("one.png", "assets/images/one.png"), ("missing.png", "assets/images/missing.png")].map(|(from, to)| Move { from: from.into(), to: to.into() });
        assert!(run(&room.0, &moves).is_err());
        assert_eq!(room.all(), ["one.png"]);
        let outside = [Move { from: "one.png".into(), to: "../one.png".into() }];
        assert!(run(&room.0, &outside).is_err());
        assert_eq!(room.all(), ["one.png"]);
    }
}

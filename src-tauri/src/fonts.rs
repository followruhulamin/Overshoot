//! The fonts a project can use: the ones on this Mac, and the files in `assets/fonts`.
//!
//! A font file only has to be in that folder. The pages then know it by the name it gives itself,
//! without anything to install or write down.

use crate::os::fonts::{installed, look_into};
use crate::project::{relative, Kind, Workspace};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::State;

pub const FOLDER: &str = "assets/fonts";
/// Letters that can stay as they are in an address.
pub const ADDRESS: &AsciiSet = &NON_ALPHANUMERIC.remove(b'/').remove(b'-').remove(b'_').remove(b'.').remove(b'~');

#[derive(Serialize, Debug, PartialEq)]
pub struct Family {
    pub name: String,
    /// As in CSS: 400 is regular and 700 is bold.
    pub weights: Vec<u16>,
    pub italic: bool,
    /// Comes with the project, from `assets/fonts`.
    pub own: bool,
}

/// One face in a font file.
#[derive(Debug, Clone, PartialEq)]
pub struct Face {
    pub family: String,
    /// The lightest and the boldest it can be. The same twice, except in a variable font.
    pub weight: (u16, u16),
    pub italic: bool,
}

#[tauri::command(async)]
pub fn list_fonts(workspace: State<'_, Workspace>) -> Vec<Family> {
    let own = workspace.root().map(|root| faces(&root)).unwrap_or_default();
    let mut list = families(own.into_iter().map(|(_, face)| face), true);
    let known: BTreeSet<String> = list.iter().map(|family| family.name.clone()).collect();
    list.extend(families(installed(), false).into_iter().filter(|family| !known.contains(&family.name)));
    list
}

fn families(faces: impl IntoIterator<Item = Face>, own: bool) -> Vec<Family> {
    let mut found: BTreeMap<String, (String, BTreeSet<u16>, bool)> = BTreeMap::new();
    for face in faces {
        // Fonts with a dot in front belong to macOS itself. A page can't ask for them by name.
        if face.family.starts_with('.') {
            continue;
        }
        let (_, weights, italic) = found.entry(face.family.to_lowercase()).or_insert_with(|| (face.family.clone(), BTreeSet::new(), false));
        weights.extend((1..=9).map(|n| n * 100).filter(|weight| (face.weight.0..=face.weight.1).contains(weight)));
        weights.insert(face.weight.0);
        *italic |= face.italic;
    }
    found.into_values().map(|(name, weights, italic)| Family { name, weights: weights.into_iter().collect(), italic, own }).collect()
}

/// Every face in the font folder of a project, with its file.
fn faces(root: &Path) -> Vec<(PathBuf, Face)> {
    let mut found = Vec::new();
    let mut folders = vec![root.join(FOLDER)];
    while let Some(folder) = folders.pop() {
        let mut entries: Vec<_> = fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                folders.push(path);
            } else if Kind::of(&path) == Kind::Font {
                found.extend(read(&path).into_iter().map(|face| (path.clone(), face)));
            }
        }
    }
    found
}

fn read(path: &Path) -> Vec<Face> {
    let mut list = look_into(path);
    // A variable font lists every weight that has a name. They are all the same face.
    let mut seen = Vec::new();
    list.retain(|face| {
        let new = !seen.contains(face);
        seen.push(face.clone());
        new
    });
    if list.is_empty() {
        list.push(guess(path));
    }
    list
}

/// For files the system can't look into: "OpenSans-SemiBoldItalic.woff2" says enough.
fn guess(path: &Path) -> Face {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let (family, style) = stem.split_once(['-', '_']).unwrap_or((&stem, ""));
    let style = style.to_lowercase();
    const NAMES: [(&str, u16); 14] = [
        ("thin", 100), ("extralight", 200), ("ultralight", 200), ("semibold", 600), ("demibold", 600), ("extrabold", 800), ("ultrabold", 800), ("light", 300), ("medium", 500), ("black", 900), ("heavy", 900), ("bold", 700),
        ("book", 400), ("regular", 400),
    ];
    let weight = NAMES.iter().find(|(name, _)| style.contains(name)).map_or(400, |(_, weight)| *weight);
    Face { family: family.to_owned(), weight: (weight, weight), italic: style.contains("italic") || style.contains("oblique") }
}

/// A style sheet that makes the font files of a project known to a page.
pub fn sheet(root: &Path) -> String {
    let rule = |(path, face): (PathBuf, Face)| {
        let name = face.family.replace(['\\', '"', '\n'], " ");
        let weight = if face.weight.0 == face.weight.1 { face.weight.0.to_string() } else { format!("{} {}", face.weight.0, face.weight.1) };
        let style = if face.italic { "italic" } else { "normal" };
        let address = utf8_percent_encode(&relative(root, &path), ADDRESS).to_string();
        format!("@font-face {{ font-family: \"{name}\"; font-weight: {weight}; font-style: {style}; src: url(\"/{address}\"); }}\n")
    };
    faces(root).into_iter().map(rule).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::Room;

    #[cfg(target_os = "macos")]
    #[test]
    fn knows_the_fonts_of_this_mac() {
        let list = families(installed(), false);
        let helvetica = list.iter().find(|family| family.name == "Helvetica Neue").expect("comes with every Mac");
        assert!(helvetica.italic && helvetica.weights.starts_with(&[100, 200, 300, 400, 500]) && helvetica.weights.contains(&700), "{helvetica:?}");
        assert!(list.iter().all(|family| !family.name.starts_with('.')));
        assert!(list.windows(2).all(|pair| pair[0].name.to_lowercase() < pair[1].name.to_lowercase()));
    }

    #[cfg(windows)]
    #[test]
    fn knows_the_fonts_of_windows() {
        let list = families(installed(), false);
        let arial = list.iter().find(|family| family.name == "Arial").expect("comes with Windows");
        assert!(arial.italic && arial.weights.contains(&400) && arial.weights.contains(&700), "{arial:?}");
        let variable = list.iter().find(|family| family.name == "Bahnschrift");
        assert!(variable.is_none_or(|family| family.weights.len() > 3), "{variable:?}");
    }

    #[test]
    fn font_files_get_a_rule_each() {
        let room = Room::new("fonts");
        // A font that comes with the system, and a file that only looks like one.
        room.put("assets/fonts/my georgia.ttf", fs::read(if cfg!(windows) { "C:/Windows/Fonts/georgiaz.ttf" } else { "/System/Library/Fonts/Supplemental/Georgia Bold Italic.ttf" }).unwrap());
        room.put("assets/fonts/Broken-SemiBoldItalic.woff2", "not a font");
        let sheet = sheet(&room.0);
        assert!(sheet.contains("font-family: \"Georgia\"; font-weight: 700; font-style: italic; src: url(\"/assets/fonts/my%20georgia.ttf\")"), "{sheet}");
        assert!(sheet.contains("font-family: \"Broken\"; font-weight: 600; font-style: italic;"), "{sheet}");
        assert_eq!(sheet.lines().count(), 2);
    }

    #[test]
    fn variable_fonts_have_a_range() {
        let face = |weight| Face { family: "Inter".into(), weight, italic: false };
        let list = families([face((100, 900))], true);
        assert_eq!(list[0].weights, [100, 200, 300, 400, 500, 600, 700, 800, 900]);
        assert_eq!(families([face((400, 400)), face((700, 700))], true)[0].weights, [400, 700]);
    }

}

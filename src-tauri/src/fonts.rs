//! The fonts a project can use: the ones on this Mac, and the files in `assets/fonts`.
//!
//! A font file only has to be in that folder. The pages then know it by the name it gives itself,
//! without anything to install or write down.

use crate::project::{relative, Kind, Workspace};
use objc2::rc::autoreleasepool;
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFURL};
use objc2_core_text::{
    kCTFontFamilyNameAttribute, kCTFontSlantTrait, kCTFontTraitsAttribute, kCTFontVariationAxesAttribute, kCTFontVariationAxisIdentifierKey, kCTFontVariationAxisMaximumValueKey,
    kCTFontVariationAxisMinimumValueKey, kCTFontWeightTrait, CTFontCollection, CTFontDescriptor, CTFontManagerCreateFontDescriptorsFromURL,
};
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
struct Face {
    family: String,
    /// The lightest and the boldest it can be. The same twice, except in a variable font.
    weight: (u16, u16),
    italic: bool,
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

fn installed() -> Vec<Face> {
    autoreleasepool(|_| {
        // SAFETY: CoreText may be used from any thread, and everything here is its own to manage.
        let list = unsafe { CTFontCollection::from_available_fonts(None).matching_font_descriptors() };
        list.map(|list| descriptors(&list).iter().filter_map(|one| face(one)).collect()).unwrap_or_default()
    })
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
    let mut list = autoreleasepool(|_| {
        // SAFETY: as above.
        let list = CFURL::from_file_path(path).and_then(|url| unsafe { CTFontManagerCreateFontDescriptorsFromURL(&url) });
        list.map(|list| descriptors(&list).iter().filter_map(|one| face(one)).collect::<Vec<_>>()).unwrap_or_default()
    });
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

fn descriptors(list: &CFArray) -> Vec<CFRetained<CTFontDescriptor>> {
    // SAFETY: the two calls that make these lists promise that they only hold font descriptors.
    let list = unsafe { list.cast_unchecked::<CTFontDescriptor>() };
    list.iter().collect()
}

fn face(descriptor: &CTFontDescriptor) -> Option<Face> {
    // SAFETY: the names are constants, and every value is checked for its type before it is used.
    unsafe {
        let family = descriptor.attribute(kCTFontFamilyNameAttribute)?.downcast::<CFString>().ok()?.to_string();
        let traits = descriptor.attribute(kCTFontTraitsAttribute).and_then(|traits| traits.downcast::<CFDictionary>().ok());
        let part = |name: &CFString| traits.as_deref().and_then(|traits| value(traits, name)).unwrap_or(0.0);
        let weight = css_weight(part(kCTFontWeightTrait));
        let axes = descriptor.attribute(kCTFontVariationAxesAttribute).and_then(|axes| axes.downcast::<CFArray>().ok());
        let range = axes.and_then(|axes| {
            const WEIGHT: f64 = 0x7767_6874 as f64; // "wght"
            let axes = axes.cast_unchecked::<CFDictionary>();
            let axis = axes.iter().find(|axis| value(axis, kCTFontVariationAxisIdentifierKey) == Some(WEIGHT))?;
            Some((value(&axis, kCTFontVariationAxisMinimumValueKey)? as u16, value(&axis, kCTFontVariationAxisMaximumValueKey)? as u16))
        });
        Some(Face { family, weight: range.unwrap_or((weight, weight)), italic: part(kCTFontSlantTrait) > 0.01 })
    }
}

fn value(dictionary: &CFDictionary, name: &CFString) -> Option<f64> {
    // SAFETY: the keys of these dictionaries are strings. The value is checked.
    let dictionary = unsafe { dictionary.cast_unchecked::<CFString, CFType>() };
    dictionary.get(name)?.downcast::<CFNumber>().ok()?.as_f64()
}

/// CoreText counts from -1 to 1, CSS from 100 to 900.
fn css_weight(weight: f64) -> u16 {
    const STEPS: [(f64, u16); 9] = [(-0.8, 100), (-0.6, 200), (-0.4, 300), (0.0, 400), (0.23, 500), (0.3, 600), (0.4, 700), (0.56, 800), (0.62, 900)];
    STEPS.iter().min_by(|a, b| (a.0 - weight).abs().total_cmp(&(b.0 - weight).abs())).map_or(400, |step| step.1)
}

/// For files macOS can't look into: "OpenSans-SemiBoldItalic.woff2" says enough.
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

    #[test]
    fn knows_the_fonts_of_this_mac() {
        let list = families(installed(), false);
        let helvetica = list.iter().find(|family| family.name == "Helvetica Neue").expect("comes with every Mac");
        assert!(helvetica.italic && helvetica.weights.starts_with(&[100, 200, 300, 400, 500]) && helvetica.weights.contains(&700), "{helvetica:?}");
        assert!(list.iter().all(|family| !family.name.starts_with('.')));
        assert!(list.windows(2).all(|pair| pair[0].name.to_lowercase() < pair[1].name.to_lowercase()));
    }

    #[test]
    fn font_files_get_a_rule_each() {
        let room = Room::new("fonts");
        // Two fonts that come with macOS, one of them with many faces in a single file.
        room.put("assets/fonts/my georgia.ttf", fs::read("/System/Library/Fonts/Supplemental/Georgia Bold Italic.ttf").unwrap());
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

    #[test]
    fn weights_from_coretext() {
        for (weight, css) in [(-0.8, 100), (0.0, 400), (0.24, 500), (0.4, 700), (1.0, 900)] {
            assert_eq!(css_weight(weight), css);
        }
    }
}

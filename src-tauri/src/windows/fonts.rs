//! Reads the fonts of Windows, and font files.

use crate::fonts::Face;
use fontdb::{Database, FaceInfo, Source, Style};
use std::path::Path;
use ttf_parser::Tag;

pub fn installed() -> Vec<Face> {
    let mut list = Database::new();
    list.load_system_fonts();
    faces(&list)
}

/// The faces in a font file. Nothing when it is packed, as the ones for websites are.
pub fn look_into(path: &Path) -> Vec<Face> {
    let mut list = Database::new();
    let _ = list.load_font_file(path);
    faces(&list)
}

fn faces(list: &Database) -> Vec<Face> {
    list.faces().filter_map(|info| face(list, info)).collect()
}

fn face(list: &Database, info: &FaceInfo) -> Option<Face> {
    let family = info.families.first()?.0.clone();
    let usual = info.weight.0;
    let range = list.with_face_data(info.id, |data, index| {
        let axes = ttf_parser::Face::parse(data, index).ok()?.variation_axes().into_iter().find(|axis| axis.tag == Tag::from_bytes(b"wght"))?;
        Some((axes.min_value as u16, axes.max_value as u16))
    });
    debug_assert!(matches!(info.source, Source::File(_) | Source::SharedFile(..) | Source::Binary(_)));
    Some(Face { family, weight: range.flatten().unwrap_or((usual, usual)), italic: info.style != Style::Normal })
}

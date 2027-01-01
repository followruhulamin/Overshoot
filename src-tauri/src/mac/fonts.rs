//! Asks CoreText about fonts.

use crate::fonts::Face;
use objc2::rc::autoreleasepool;
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFURL};
use objc2_core_text::{
    kCTFontFamilyNameAttribute, kCTFontSlantTrait, kCTFontTraitsAttribute, kCTFontVariationAxesAttribute, kCTFontVariationAxisIdentifierKey, kCTFontVariationAxisMaximumValueKey,
    kCTFontVariationAxisMinimumValueKey, kCTFontWeightTrait, CTFontCollection, CTFontDescriptor, CTFontManagerCreateFontDescriptorsFromURL,
};
use std::path::Path;

pub fn installed() -> Vec<Face> {
    autoreleasepool(|_| {
        // SAFETY: CoreText may be used from any thread, and everything here is its own to manage.
        let list = unsafe { CTFontCollection::from_available_fonts(None).matching_font_descriptors() };
        list.map(|list| descriptors(&list).iter().filter_map(|one| face(one)).collect()).unwrap_or_default()
    })
}
/// The faces in a font file. Nothing when macOS can't look into it.
pub fn look_into(path: &Path) -> Vec<Face> {
    autoreleasepool(|_| {
        // SAFETY: as above.
        let list = CFURL::from_file_path(path).and_then(|url| unsafe { CTFontManagerCreateFontDescriptorsFromURL(&url) });
        list.map(|list| descriptors(&list).iter().filter_map(|one| face(one)).collect::<Vec<_>>()).unwrap_or_default()
    })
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
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weights_from_coretext() {
        for (weight, css) in [(-0.8, 100), (0.0, 400), (0.24, 500), (0.4, 700), (1.0, 900)] {
            assert_eq!(css_weight(weight), css);
        }
    }
}

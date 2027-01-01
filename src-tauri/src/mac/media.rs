//! What the parts that read and write sound and video have in common.

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::Message;
use objc2_av_foundation::AVURLAsset;
use objc2_core_foundation::CFString;
use objc2_foundation::{NSDictionary, NSError, NSNumber, NSString, NSURL};
use std::path::Path;

/// How AVFoundation wants to be told what to do.
pub type Settings = NSDictionary<NSString, AnyObject>;

pub fn settings(list: &[(&NSString, Retained<AnyObject>)]) -> Retained<Settings> {
    let (names, values): (Vec<_>, Vec<_>) = list.iter().cloned().unzip();
    NSDictionary::from_retained_objects(&names, &values)
}

pub fn any<T: Message>(object: Retained<T>) -> Retained<AnyObject> {
    // SAFETY: every object is an `AnyObject`.
    unsafe { Retained::cast_unchecked(object) }
}

pub fn number(value: impl Into<i64>) -> Retained<AnyObject> {
    any(NSNumber::new_i64(value.into()))
}

/// CoreFoundation and Foundation have the same strings under two names.
pub fn name(text: &CFString) -> &NSString {
    // SAFETY: Apple promises that one can be used as the other.
    unsafe { &*std::ptr::from_ref(text).cast::<NSString>() }
}

pub fn address(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

pub fn asset(path: &Path) -> Retained<AVURLAsset> {
    // SAFETY: a plain call that only reads the address.
    unsafe { AVURLAsset::URLAssetWithURL_options(&address(path), None) }
}

/// What macOS says went wrong.
pub fn said(error: Option<Retained<NSError>>) -> String {
    let Some(error) = error else { return "Something went wrong with this file.".into() };
    let reason = error.localizedFailureReason().map(|reason| format!(" {reason}")).unwrap_or_default();
    format!("{}{reason}", error.localizedDescription())
}

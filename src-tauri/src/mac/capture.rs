//! Takes pictures of a window, exactly as macOS puts it on a screen. An app may take pictures of its own
//! windows, so nobody is asked for permission to record the screen.

use crate::capture::{AWAY, CELL, CELLS};
use crate::encode::Picture;
use objc2::rc::autoreleasepool;
use objc2::runtime::NSObjectProtocol;
use objc2::{msg_send, sel};
use objc2_app_kit::{NSColor, NSWindow, NSWindowAnimationBehavior, NSWindowCollectionBehavior};
use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{kCGColorSpaceSRGB, CGBitmapContextCreate, CGBlendMode, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo, CGImageByteOrderInfo};
use objc2_core_video::{CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress};
use objc2_foundation::{NSNumber, NSObjectNSKeyValueCoding, NSString};
use objc2_web_kit::WKWebView;
use std::ffi::{c_char, c_void};
use std::path::PathBuf;
use std::ptr::NonNull;
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;
use tauri::{AppHandle, WebviewWindow, WebviewWindowBuilder, Wry};

/// The window starts hidden, and comes up behind all others.
pub const VISIBLE: bool = false;

pub type Builder<'a> = WebviewWindowBuilder<'a, Wry, AppHandle<Wry>>;

/// What the window needs on top of the usual.
pub fn prepare(builder: Builder<'_>, _: Option<PathBuf>) -> Builder<'_> {
    builder
}

/// Whatever the system makes on the way is given back at the end.
pub fn tidily<T>(work: impl FnOnce() -> T) -> T {
    autoreleasepool(|_| work())
}

/// What takes the pictures of one window.
pub struct Lens {
    shoot: Shoot,
    coming: Receiver<u32>,
    number: u32,
    clear: bool,
}

impl Lens {
    pub fn new(window: &WebviewWindow, clear: bool) -> Result<Self, String> {
        let shoot = shoot().ok_or("This version of macOS does not let Overshoot take pictures of its own window.")?;
        let (send, coming) = channel();
        window.with_webview(move |webview| {
            // SAFETY: Tauri hands out the web view and the window it has just made, on the main
            // thread, and both live for as long as the window does.
            let (view, window) = unsafe { (&*webview.inner().cast::<WKWebView>(), &*webview.ns_window().cast::<NSWindow>()) };
            hide(view, window, clear);
            let _ = send.send(window.windowNumber() as u32);
        })
        .map_err(|error| error.to_string())?;
        Ok(Self { shoot, coming, number: 0, clear })
    }

    /// Waits until the window is there.
    pub fn wait(&mut self) -> Result<(), String> {
        self.number = self.coming.recv_timeout(Duration::from_secs(10)).map_err(|_| "The window for the render did not open.")?;
        Ok(())
    }

    pub fn resize(&self, window: &WebviewWindow, whole: (usize, usize)) -> Result<(), String> {
        let size = CGSize::new(whole.0 as f64, whole.1 as f64);
        let (send, done) = channel();
        window.with_webview(move |webview| {
            // SAFETY: as in `open`.
            let window = unsafe { &*webview.ns_window().cast::<NSWindow>() };
            window.setFrame_display(CGRect::new(CGPoint::new(AWAY, AWAY), size), true);
            let _ = send.send(());
        })
        .map_err(|error| error.to_string())?;
        let _ = done.recv_timeout(Duration::from_secs(10));
        Ok(())
    }

    pub fn draw(&self, window: &WebviewWindow, script: String) -> Result<(), String> {
        window.eval(script).map_err(|error| error.to_string())
    }

    /// What the window looks like right now.
    pub fn look(&self, _: &WebviewWindow, whole: (usize, usize)) -> Option<Image> {
        let everything = CGRect::new(CGPoint::new(f64::INFINITY, f64::INFINITY), CGSize::new(0.0, 0.0));
        const THIS_WINDOW: u32 = 1 << 3;
        const WITHOUT_FRAME_AND_ONE_PIXEL_PER_POINT: u32 = 1 | 1 << 4;
        // SAFETY: the arguments are those of `CGWindowListCreateImage`, and the image is ours.
        unsafe { NonNull::new((self.shoot)(everything, THIS_WINDOW, self.number, WITHOUT_FRAME_AND_ONE_PIXEL_PER_POINT)).map(|image| Image { image: CFRetained::from_raw(image), whole, clear: self.clear }) }
    }
}

pub struct Image {
    image: CFRetained<CGImage>,
    whole: (usize, usize),
    clear: bool,
}

impl Image {
    /// False while macOS still zooms the window in, because then every pixel is a little off.
    pub fn is_settled(&self) -> bool {
        let (width, height) = (CGImage::width(Some(&self.image)), CGImage::height(Some(&self.image)));
        width % self.whole.0 == 0 && height == self.whole.1 * (width / self.whole.0)
    }
    /// How bright each cell of the strip is.
    pub fn cells(&self) -> Option<[u8; CELLS]> {
        let zoom = CGImage::width(Some(&self.image)) as f64 / self.whole.0 as f64;
        let (width, height) = (CELLS * CELL.0, CELL.1);
        let place = CGRect::new(CGPoint::new(0.0, (self.whole.1 - CELL.1) as f64 * zoom), CGSize::new(width as f64 * zoom, height as f64 * zoom));
        let strip = CGImage::with_image_in_rect(Some(&self.image), place)?;
        let mut pixels = [0_u8; CELLS * CELL.0 * CELL.1 * 4];
        // SAFETY: `pixels` has room for exactly this many.
        let paper = unsafe { CGBitmapContextCreate(pixels.as_mut_ptr().cast(), width, height, 8, width * 4, colours().as_deref(), CGImageAlphaInfo::NoneSkipLast.0) }?;
        CGContext::draw_image(Some(&paper), CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(width as f64, height as f64)), Some(&strip));
        drop(paper);
        Some(std::array::from_fn(|at| pixels[(CELL.1 / 2 * width + at * CELL.0 + CELL.0 / 2) * 4]))
    }

    /// For a video. The encoder made the picture with this size.
    pub fn develop(&self, (width, height): (usize, usize), picture: &mut Picture) -> Result<(), String> {
        // SAFETY: between the lock and the unlock the pixels stay where they are, and there is room
        // for all of them.
        unsafe {
            CVPixelBufferLockBaseAddress(&picture.0, CVPixelBufferLockFlags(0));
            let (start, stride) = (CVPixelBufferGetBaseAddress(&picture.0).cast(), CVPixelBufferGetBytesPerRow(&picture.0));
            let alpha = if self.clear { CGImageAlphaInfo::PremultipliedFirst } else { CGImageAlphaInfo::NoneSkipFirst };
            let done = self.print((width, height), start, stride, alpha.0 | CGImageByteOrderInfo::Order32Little.0);
            CVPixelBufferUnlockBaseAddress(&picture.0, CVPixelBufferLockFlags(0));
            done
        }
    }
    /// The same as red, green, blue and alpha.
    pub fn rgba(&self, (width, height): (usize, usize)) -> Result<Vec<u8>, String> {
        let mut rgba = vec![255; width * height * 4];
        let alpha = if self.clear { CGImageAlphaInfo::PremultipliedLast } else { CGImageAlphaInfo::NoneSkipLast };
        // SAFETY: `rgba` has room for exactly this many pixels.
        unsafe { self.print((width, height), rgba.as_mut_ptr().cast(), width * 4, alpha.0)? };
        if !self.clear {
            rgba.iter_mut().skip(3).step_by(4).for_each(|alpha| *alpha = 255);
        }
        Ok(rgba)
    }

    /// Copies the picture without the strip, with the colour values that are written in the page:
    /// `#1c7ed6` comes out as `#1c7ed6`.
    ///
    /// # Safety
    /// `start` has to point to `height` rows of `stride` bytes, and those have to fit the width.
    unsafe fn print(&self, (wide, high): (usize, usize), start: *mut c_void, stride: usize, layout: u32) -> Result<(), String> {
        let paper = CGBitmapContextCreate(start, wide, high, 8, stride, colours().as_deref(), layout).ok_or("There is not enough memory for this picture.")?;
        CGContext::set_blend_mode(Some(&paper), CGBlendMode::Copy);
        let (width, height) = (self.whole.0 as f64, self.whole.1 as f64);
        // CoreGraphics counts from the bottom.
        CGContext::draw_image(Some(&paper), CGRect::new(CGPoint::new(0.0, high as f64 - height), CGSize::new(width, height)), Some(&self.image));
        Ok(())
    }
}

fn colours() -> Option<CFRetained<CGColorSpace>> {
    // SAFETY: a constant of CoreGraphics.
    CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))
}

/// Puts the window behind everything, without taking the attention of whoever is at this Mac.
fn hide(view: &WKWebView, window: &NSWindow, clear: bool) {
    // SAFETY: the two private switches are only used when this version of WebKit has them.
    unsafe {
        // Pages that can't be seen are put to sleep. This one is needed awake.
        if view.respondsToSelector(sel!(_setWindowOcclusionDetectionEnabled:)) {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
        }
        // Large pictures otherwise show up a frame or two late.
        let settings = view.configuration().preferences();
        if settings.respondsToSelector(sel!(_setLargeImageAsyncDecodingEnabled:)) {
            let _: () = msg_send![&settings, _setLargeImageAsyncDecodingEnabled: false];
        }
        if clear {
            view.setValue_forKey(Some(&NSNumber::new_bool(false)), &NSString::from_str("drawsBackground"));
        }
    }
    if clear {
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
    }
    window.setHasShadow(false);
    window.setAnimationBehavior(NSWindowAnimationBehavior::None);
    window.setIgnoresMouseEvents(true);
    window.setCollectionBehavior(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::Stationary | NSWindowCollectionBehavior::IgnoresCycle);
    window.setFrameOrigin(CGPoint::new(AWAY, AWAY));
    window.orderBack(None);
}

/// `CGWindowListCreateImage`. Newer versions of the developer tools no longer list it, because
/// apps that record the screen should use something else. For a window of our own it is by far the
/// fastest way, and the only one that works outside of the screen.
type Shoot = unsafe extern "C" fn(CGRect, u32, u32, u32) -> *mut CGImage;

fn shoot() -> Option<Shoot> {
    extern "C" {
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const ANYWHERE: *mut c_void = -2_isize as *mut c_void;
    // SAFETY: the name ends with a zero, and the type is the one from Apple's documentation.
    unsafe {
        let found = dlsym(ANYWHERE, c"CGWindowListCreateImage".as_ptr());
        (!found.is_null()).then(|| std::mem::transmute::<*mut c_void, Shoot>(found))
    }
}

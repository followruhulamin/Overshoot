//! Takes pictures of a composition, exactly as macOS puts it on a screen.
//!
//! The page is in a window of its own, far outside of every screen, and macOS is asked for a picture
//! of that window. So whatever a page can show is in the picture too: 3D, blur, blending, WebGL.
//! The ways WebKit offers for this leave some of that out. An app may take pictures of its own
//! windows, so nobody is asked for permission to record the screen.
//!
//! Below the page is a strip of black and white cells with the number of the frame. That is how the
//! camera knows for certain that the frame it asked for is the one in the picture.

use crate::encode::Picture;
use crate::fonts::ADDRESS;
use crate::render::Darkroom;
use crate::sound::Clip;
use objc2::rc::autoreleasepool;
use objc2::runtime::NSObjectProtocol;
use objc2::{msg_send, sel};
use objc2_app_kit::{NSColor, NSWindow, NSWindowAnimationBehavior, NSWindowCollectionBehavior};
use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{kCGColorSpaceSRGB, CGBitmapContextCreate, CGBlendMode, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo, CGImageByteOrderInfo};
use objc2_core_video::{CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress};
use objc2_foundation::{NSNumber, NSObjectNSKeyValueCoding, NSString};
use objc2_web_kit::WKWebView;
use percent_encoding::utf8_percent_encode;
use serde::Deserialize;
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_void};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// Counts the hidden windows. macOS takes a moment to close one, and until then its name is taken.
/// They run the scripts of a project, so they may not use any command.
static CAMERAS: AtomicUsize = AtomicUsize::new(0);

const CELLS: usize = 24;
const CELL: (usize, usize) = (16, 8);
/// Out of sight of every screen.
const AWAY: f64 = -20_000.0;

/// What the page says about itself once everything on it is there.
#[derive(Deserialize, Debug, Clone)]
pub struct Page {
    pub width: f64,
    pub height: f64,
    pub fps: f64,
    pub duration: f64,
    pub sounds: Vec<Clip>,
    /// What went wrong while the page loaded.
    pub problems: Vec<String>,
    /// Mistakes in the text of the file, and of the precomps in it.
    #[serde(default)]
    pub checks: Vec<String>,
}

impl Page {
    /// The page comes from the project, and its scripts can say anything.
    fn is_sensible(&self) -> bool {
        (1.0..=16_384.0).contains(&self.width) && (1.0..=16_384.0).contains(&self.height) && (1.0..=240.0).contains(&self.fps) && self.duration > 0.0 && self.duration <= 36_000.0
    }
}

pub struct Camera {
    window: WebviewWindow,
    shoot: Shoot,
    number: u32,
    told: Receiver<Value>,
    pub page: Page,
    /// The size of the pictures.
    pub width: usize,
    pub height: usize,
    /// The size of the window, with the strip.
    whole: (usize, usize),
    clear: bool,
    count: Cell<u32>,
    /// The newest list of mistakes. Some only happen when a scene is on.
    problems: RefCell<Vec<String>>,
}

/// Counted in whole pairs of pixels, because video needs an even size.
fn even(size: f64) -> usize {
    ((size + 0.001) as usize / 2 * 2).max(2)
}

impl Camera {
    /// Loads a composition. `clear` leaves out the white behind a page without a background.
    pub fn open(app: &AppHandle, comp: &str, scale: f64, clear: bool) -> Result<Self, String> {
        let shoot = shoot().ok_or("This version of macOS does not let Overshoot take pictures of its own window.")?;
        let told = app.state::<Darkroom>().listen();
        let address = format!("project://localhost/__overshoot/runtime/render.html?comp={}&scale={scale}", utf8_percent_encode(comp, ADDRESS));
        let address: Url = address.parse().map_err(|_| "This composition has a name that can’t be used.")?;
        let label = format!("camera-{}", CAMERAS.fetch_add(1, Ordering::Relaxed));
        let window = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(address))
            .title("Overshoot")
            .visible(false)
            .focused(false)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .position(AWAY, AWAY)
            .inner_size(1920.0, 1088.0)
            .build()
            .map_err(|error| error.to_string())?;

        let (send, number) = channel();
        let ready = window.with_webview(move |webview| {
            // SAFETY: Tauri hands out the web view and the window it has just made, on the main
            // thread, and both live for as long as the window does.
            let (view, window) = unsafe { (&*webview.inner().cast::<WKWebView>(), &*webview.ns_window().cast::<NSWindow>()) };
            hide(view, window, clear);
            let _ = send.send(window.windowNumber() as u32);
        });
        let opened = Self {
            shoot,
            number: 0,
            told,
            page: Page { width: 0.0, height: 0.0, fps: 0.0, duration: 0.0, sounds: Vec::new(), problems: Vec::new(), checks: Vec::new() },
            width: 0,
            height: 0,
            whole: (0, 0),
            clear,
            count: Cell::new(0),
            problems: RefCell::default(),
            window,
        };
        ready.map_err(|error| error.to_string())?;
        opened.meet(&number, scale)
    }

    /// Waits for the page, and gives the window the size that it needs.
    fn meet(mut self, number: &Receiver<u32>, scale: f64) -> Result<Self, String> {
        self.number = number.recv_timeout(Duration::from_secs(10)).map_err(|_| "The window for the render did not open.")?;
        let answer = self.told.recv_timeout(Duration::from_secs(60)).map_err(|_| "The composition took too long to load.")?;
        if let Some(problem) = answer["failed"].as_str() {
            return Err(problem.to_owned());
        }
        self.page = Page::deserialize(&answer["ready"]).map_err(|_| "The composition did not load.")?;
        self.problems = RefCell::new(self.page.problems.clone());
        if !self.page.is_sensible() {
            let Page { width, height, fps, duration, .. } = self.page;
            return Err(format!("The composition can’t be rendered. It is {width} × {height}, with {fps} frames per second, and {duration} seconds long."));
        }
        let (width, height) = (self.page.width * scale, self.page.height * scale);
        (self.width, self.height) = (even(width), even(height));
        self.whole = ((width.ceil() as usize).max(CELLS * CELL.0), height.ceil() as usize + CELL.1);
        let size = CGSize::new(self.whole.0 as f64, self.whole.1 as f64);
        let (send, done) = channel();
        let resized = self.window.with_webview(move |webview| {
            // SAFETY: as in `open`.
            let window = unsafe { &*webview.ns_window().cast::<NSWindow>() };
            window.setFrame_display(CGRect::new(CGPoint::new(AWAY, AWAY), size), true);
            let _ = send.send(());
        });
        resized.map_err(|error| error.to_string())?;
        let _ = done.recv_timeout(Duration::from_secs(10));
        Ok(self)
    }

    /// A picture of the composition at this moment, for a video.
    pub fn take(&self, time: f64, picture: &Picture) -> Result<(), String> {
        let image = self.wait_for(time)?;
        // SAFETY: between the lock and the unlock the pixels stay where they are, and the encoder
        // made the picture with the size of this camera.
        unsafe {
            CVPixelBufferLockBaseAddress(&picture.0, CVPixelBufferLockFlags(0));
            let (start, stride) = (CVPixelBufferGetBaseAddress(&picture.0).cast(), CVPixelBufferGetBytesPerRow(&picture.0));
            let alpha = if self.clear { CGImageAlphaInfo::PremultipliedFirst } else { CGImageAlphaInfo::NoneSkipFirst };
            let done = self.develop(&image, start, stride, alpha.0 | CGImageByteOrderInfo::Order32Little.0);
            CVPixelBufferUnlockBaseAddress(&picture.0, CVPixelBufferLockFlags(0));
            done
        }
    }

    /// The same as red, green, blue and alpha, for a picture file or the window.
    pub fn still(&self, time: f64) -> Result<Vec<u8>, String> {
        let image = self.wait_for(time)?;
        let mut rgba = vec![255; self.width * self.height * 4];
        let alpha = if self.clear { CGImageAlphaInfo::PremultipliedLast } else { CGImageAlphaInfo::NoneSkipLast };
        // SAFETY: `rgba` has room for exactly this many pixels.
        unsafe { self.develop(&image, rgba.as_mut_ptr().cast(), self.width * 4, alpha.0)? };
        if !self.clear {
            rgba.iter_mut().skip(3).step_by(4).for_each(|alpha| *alpha = 255);
        }
        Ok(rgba)
    }

    /// Asks the page for a moment, and looks until it is there.
    fn wait_for(&self, time: f64) -> Result<CFRetained<CGImage>, String> {
        let wanted = self.count.get() + 1;
        self.count.set(wanted);
        self.window.eval(format!("draw({wanted}, {time})")).map_err(|error| error.to_string())?;
        let start = Instant::now();
        loop {
            // Should macOS never show it in its own size, then a hair off is better than no video.
            let any_size = start.elapsed() > Duration::from_secs(3);
            if let Some(image) = autoreleasepool(|_| self.look().filter(|image| (any_size || self.is_settled(image)) && self.number_in(image) == Some(wanted))) {
                return Ok(image);
            }
            match self.told.recv_timeout(Duration::from_micros(500)) {
                Ok(message) if message["failed"].is_string() => return Err(format!("At {time:.2} seconds: {}", message["failed"].as_str().unwrap_or_default())),
                Ok(message) => self.hear(&message),
                Err(RecvTimeoutError::Disconnected) => return Err("Another render was started.".into()),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if start.elapsed() > Duration::from_secs(60) {
                return Err(format!("The picture at {time:.2} seconds took too long. A script in the composition may be waiting for something that never comes."));
            }
        }
    }

    fn hear(&self, message: &Value) {
        if let Ok(problems) = Vec::deserialize(&message["problems"]) {
            *self.problems.borrow_mut() = problems;
        }
    }

    /// Everything that went wrong in the page up to now.
    pub fn problems(&self) -> Vec<String> {
        while let Ok(message) = self.told.try_recv() {
            self.hear(&message);
        }
        self.problems.borrow().clone()
    }

    /// What the window looks like right now.
    fn look(&self) -> Option<CFRetained<CGImage>> {
        let everything = CGRect::new(CGPoint::new(f64::INFINITY, f64::INFINITY), CGSize::new(0.0, 0.0));
        const THIS_WINDOW: u32 = 1 << 3;
        const WITHOUT_FRAME_AND_ONE_PIXEL_PER_POINT: u32 = 1 | 1 << 4;
        // SAFETY: the arguments are those of `CGWindowListCreateImage`, and the image is ours.
        unsafe { NonNull::new((self.shoot)(everything, THIS_WINDOW, self.number, WITHOUT_FRAME_AND_ONE_PIXEL_PER_POINT)).map(|image| CFRetained::from_raw(image)) }
    }

    /// False while macOS still zooms the window in, because then every pixel is a little off.
    fn is_settled(&self, image: &CGImage) -> bool {
        let (width, height) = (CGImage::width(Some(image)), CGImage::height(Some(image)));
        width % self.whole.0 == 0 && height == self.whole.1 * (width / self.whole.0)
    }

    /// Reads the strip: white, black, the number with its largest part first, and a last cell that
    /// makes the number of white ones even.
    fn number_in(&self, image: &CGImage) -> Option<u32> {
        let zoom = CGImage::width(Some(image)) as f64 / self.whole.0 as f64;
        let (width, height) = (CELLS * CELL.0, CELL.1);
        let place = CGRect::new(CGPoint::new(0.0, (self.whole.1 - CELL.1) as f64 * zoom), CGSize::new(width as f64 * zoom, height as f64 * zoom));
        let strip = CGImage::with_image_in_rect(Some(image), place)?;
        let mut pixels = [0_u8; CELLS * CELL.0 * CELL.1 * 4];
        // SAFETY: `pixels` has room for exactly this many.
        let paper = unsafe { CGBitmapContextCreate(pixels.as_mut_ptr().cast(), width, height, 8, width * 4, colours().as_deref(), CGImageAlphaInfo::NoneSkipLast.0) }?;
        CGContext::draw_image(Some(&paper), CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(width as f64, height as f64)), Some(&strip));
        drop(paper);
        let cell = |at: usize| pixels[(CELL.1 / 2 * width + at * CELL.0 + CELL.0 / 2) * 4] > 127;
        let bits = (2..CELLS).map(cell);
        let even = bits.clone().filter(|bit| *bit).count() % 2 == 0;
        (cell(0) && !cell(1) && even).then(|| bits.take(CELLS - 3).fold(0, |number, bit| number << 1 | u32::from(bit)))
    }

    /// Copies the picture without the strip, with the colour values that are written in the page:
    /// `#1c7ed6` comes out as `#1c7ed6`.
    ///
    /// # Safety
    /// `start` has to point to `height` rows of `stride` bytes, and those have to fit the width.
    unsafe fn develop(&self, image: &CGImage, start: *mut c_void, stride: usize, layout: u32) -> Result<(), String> {
        let paper = CGBitmapContextCreate(start, self.width, self.height, 8, stride, colours().as_deref(), layout).ok_or("There is not enough memory for this picture.")?;
        CGContext::set_blend_mode(Some(&paper), CGBlendMode::Copy);
        let (width, height) = (self.whole.0 as f64, self.whole.1 as f64);
        // CoreGraphics counts from the bottom.
        CGContext::draw_image(Some(&paper), CGRect::new(CGPoint::new(0.0, self.height as f64 - height), CGSize::new(width, height)), Some(image));
        Ok(())
    }
}

impl Drop for Camera {
    /// Waits until the window is really gone. A new one can get the same place in memory, and then
    /// the late goodbye of the old window would close the new one.
    fn drop(&mut self) {
        let (send, gone) = channel();
        self.window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                let _ = send.send(());
            }
        });
        if self.window.destroy().is_ok() {
            let _ = gone.recv_timeout(Duration::from_secs(3));
        }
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

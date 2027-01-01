//! Takes pictures of a composition, exactly as the system puts it on a screen.
//!
//! The page is in a window of its own, far outside of every screen, and the system is asked for a
//! picture of that window. So whatever a page can show is in the picture too: 3D, blur, blending,
//! WebGL.
//!
//! Below the page is a strip of black and white cells with the number of the frame. That is how the
//! camera knows for certain that the frame it asked for is the one in the picture.

use crate::encode::Picture;
use crate::fonts::ADDRESS;
use crate::os::capture::{prepare, tidily, Image, Lens, VISIBLE};
use crate::render::Darkroom;
use crate::sound::Clip;
use percent_encoding::utf8_percent_encode;
use serde::Deserialize;
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// Counts the hidden windows. The system takes a moment to close one, and until then its name is taken.
/// They run the scripts of a project, so they may not use any command.
static CAMERAS: AtomicUsize = AtomicUsize::new(0);

pub const CELLS: usize = 24;
pub const CELL: (usize, usize) = (16, 8);
/// Out of sight of every screen.
pub const AWAY: f64 = -20_000.0;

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
    lens: Lens,
    told: Receiver<Value>,
    pub page: Page,
    /// The size of the pictures.
    pub width: usize,
    pub height: usize,
    /// The size of the window, with the strip.
    whole: (usize, usize),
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
        let told = app.state::<Darkroom>().listen();
        let address = format!("project://localhost/__overshoot/runtime/render.html?comp={}&scale={scale}", utf8_percent_encode(comp, ADDRESS));
        let address: Url = address.parse().map_err(|_| "This composition has a name that can’t be used.")?;
        let label = format!("camera-{}", CAMERAS.fetch_add(1, Ordering::Relaxed));
        let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(address))
            .title("Overshoot")
            .visible(VISIBLE)
            .focused(false)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .position(AWAY, AWAY)
            .inner_size(1920.0, 1088.0);
        let window = prepare(builder, crate::cache_dir(app).ok()).build().map_err(|error| error.to_string())?;

        let lens = Lens::new(&window, clear);
        let opened = Self {
            lens: match lens {
                Ok(lens) => lens,
                Err(problem) => {
                    let _ = window.destroy();
                    return Err(problem);
                }
            },
            told,
            page: Page { width: 0.0, height: 0.0, fps: 0.0, duration: 0.0, sounds: Vec::new(), problems: Vec::new(), checks: Vec::new() },
            width: 0,
            height: 0,
            whole: (0, 0),
            count: Cell::new(0),
            problems: RefCell::default(),
            window,
        };
        opened.meet(scale)
    }

    /// Waits for the page, and gives the window the size that it needs.
    fn meet(mut self, scale: f64) -> Result<Self, String> {
        self.lens.wait()?;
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
        self.lens.resize(&self.window, self.whole)?;
        Ok(self)
    }

    /// A picture of the composition at this moment, for a video.
    pub fn take(&self, time: f64, picture: &mut Picture) -> Result<(), String> {
        self.wait_for(time)?.develop((self.width, self.height), picture)
    }

    /// The same as red, green, blue and alpha, for a picture file or the window.
    pub fn still(&self, time: f64) -> Result<Vec<u8>, String> {
        self.wait_for(time)?.rgba((self.width, self.height))
    }

    /// Asks the page for a moment, and looks until it is there.
    fn wait_for(&self, time: f64) -> Result<Image, String> {
        let wanted = self.count.get() + 1;
        self.count.set(wanted);
        self.lens.draw(&self.window, format!("draw({wanted}, {time})"))?;
        let failed = |message: &Value| message["failed"].as_str().map(|problem| format!("At {time:.2} seconds: {problem}"));
        while let Ok(message) = self.told.try_recv() {
            if let Some(problem) = failed(&message) {
                return Err(problem);
            }
            self.hear(&message);
        }
        let start = Instant::now();
        loop {
            // Should the system never show it in its own size, then a hair off is better than no video.
            let any_size = start.elapsed() > Duration::from_secs(3);
            if let Some(image) = tidily(|| self.lens.look(&self.window, self.whole).filter(|image| (any_size || image.is_settled()) && number_in(image) == Some(wanted))) {
                return Ok(image);
            }
            match self.told.recv_timeout(Duration::from_micros(500)) {
                Ok(message) => match failed(&message) {
                    Some(problem) => return Err(problem),
                    None => self.hear(&message),
                },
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
}

/// Reads the strip: white, black, the number with its largest part first, and a last cell that makes
/// the number of white ones even.
fn number_in(image: &Image) -> Option<u32> {
    let cells = image.cells()?.map(|bright| bright > 127);
    let bits = cells[2..].iter().copied();
    let even = bits.clone().filter(|bit| *bit).count() % 2 == 0;
    (cells[0] && !cells[1] && even).then(|| bits.take(CELLS - 3).fold(0, |number, bit| number << 1 | u32::from(bit)))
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

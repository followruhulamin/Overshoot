//! Takes pictures of a window by way of WebView2, the browser that is part of Windows. It is asked for
//! them as the developer tools do it: that gives every pixel of the page after everything is drawn,
//! also of a window that nobody can see, and whatever the zoom of the screen is.

use crate::capture::{CELL, CELLS};
use crate::encode::Picture;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::mpsc::channel;
use std::time::Duration;
use tauri::{AppHandle, WebviewWindow, WebviewWindowBuilder, Wry};
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::HSTRING;

/// A browser doesn't draw in a window that is hidden. This one is out of sight anyway.
pub const VISIBLE: bool = true;

pub type Builder<'a> = WebviewWindowBuilder<'a, Wry, AppHandle<Wry>>;

/// Colours have to come out as they are written in the page, whatever the screen can show, and pages
/// that can't be seen must not be put to sleep. A browser with other settings needs a folder of its own.
pub fn prepare(builder: Builder<'_>, caches: Option<PathBuf>) -> Builder<'_> {
    let builder = builder.shadow(false).additional_browser_args(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --force-color-profile=srgb --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --hide-scrollbars",
    );
    match caches {
        Some(caches) => builder.data_directory(caches.join("camera")),
        None => builder,
    }
}

pub fn tidily<T>(work: impl FnOnce() -> T) -> T {
    work()
}

/// What takes the pictures of one window.
pub struct Lens {
    clear: bool,
}

/// Asks the browser for something, and waits for the answer.
fn ask(window: &WebviewWindow, method: &'static str, how: Value) -> Result<Value, String> {
    let (send, answer) = channel();
    window
        .with_webview(move |view| {
            let failed = send.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |done, text| {
                let _ = send.send(done.map(|()| text).map_err(|error| error.message()));
                Ok(())
            }));
            // SAFETY: Tauri hands out the view of this window, on the thread that it belongs to.
            let asked = unsafe { view.controller().CoreWebView2().and_then(|view| view.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(how.to_string()), &handler)) };
            if let Err(error) = asked {
                let _ = failed.send(Err(error.message()));
            }
        })
        .map_err(|error| error.to_string())?;
    let text = answer.recv_timeout(Duration::from_secs(60)).map_err(|_| "The window for the render does not answer.")??;
    serde_json::from_str(&text).map_err(|error| error.to_string())
}

impl Lens {
    pub fn new(window: &WebviewWindow, clear: bool) -> Result<Self, String> {
        if clear {
            ask(window, "Emulation.setDefaultBackgroundColorOverride", json!({ "color": { "r": 0, "g": 0, "b": 0, "a": 0 } }))?;
        }
        Ok(Self { clear })
    }

    pub fn wait(&mut self) -> Result<(), String> {
        Ok(())
    }

    /// Only the page gets this size. The window itself can't be larger than the screen allows.
    pub fn resize(&self, window: &WebviewWindow, (width, height): (usize, usize)) -> Result<(), String> {
        ask(window, "Emulation.setDeviceMetricsOverride", json!({ "width": width, "height": height, "deviceScaleFactor": 1, "mobile": false })).map(|_| ())
    }

    /// Comes back when the page has drawn. What goes wrong in there, the page tells by itself.
    pub fn draw(&self, window: &WebviewWindow, script: String) -> Result<(), String> {
        ask(window, "Runtime.evaluate", json!({ "expression": script, "awaitPromise": true })).map(|_| ())
    }

    pub fn look(&self, window: &WebviewWindow, whole: (usize, usize)) -> Option<Image> {
        let how = json!({ "format": "png", "optimizeForSpeed": true, "fromSurface": true, "captureBeyondViewport": false, "clip": { "x": 0, "y": 0, "width": whole.0, "height": whole.1, "scale": 1 } });
        let answer = ask(window, "Page.captureScreenshot", how).inspect_err(|problem| eprintln!("No picture: {problem}")).ok()?;
        let file = STANDARD.decode(answer["data"].as_str()?).ok()?;
        Image::read(&file, whole, self.clear)
    }
}

/// Red, green, blue and alpha for every pixel of the window. The colours are multiplied by alpha.
pub struct Image {
    width: usize,
    height: usize,
    whole: (usize, usize),
    rgba: Vec<u8>,
}

impl Image {
    fn read(file: &[u8], whole: (usize, usize), clear: bool) -> Option<Self> {
        let mut file = png::Decoder::new(std::io::Cursor::new(file)).read_info().ok()?;
        let mut pixels = vec![0; file.output_buffer_size()?];
        let info = file.next_frame(&mut pixels).ok()?;
        pixels.truncate(info.buffer_size());
        let (width, height) = (info.width as usize, info.height as usize);
        let rgba = match info.color_type {
            png::ColorType::Rgba => {
                for pixel in pixels.chunks_exact_mut(4) {
                    let alpha = u32::from(pixel[3]);
                    if !clear {
                        pixel[3] = 255;
                    } else if alpha < 255 {
                        for value in &mut pixel[..3] {
                            *value = ((u32::from(*value) * alpha + 127) / 255) as u8;
                        }
                    }
                }
                pixels
            }
            png::ColorType::Rgb => pixels.chunks_exact(3).flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 255]).collect(),
            _ => return None,
        };
        // Everything after this counts on there being enough.
        (width >= whole.0 && height >= whole.1).then_some(Self { width, height, whole, rgba })
    }

    pub fn is_settled(&self) -> bool {
        (self.width, self.height) == self.whole
    }

    /// How bright each cell of the strip is.
    pub fn cells(&self) -> Option<[u8; CELLS]> {
        let row = (self.whole.1 - CELL.1 / 2) * self.width;
        Some(std::array::from_fn(|at| self.rgba[(row + at * CELL.0 + CELL.0 / 2) * 4]))
    }

    /// For a video.
    pub fn develop(&self, size: (usize, usize), picture: &mut Picture) -> Result<(), String> {
        for (to, from) in picture.0.chunks_exact_mut(4).zip(self.rows(size).flat_map(|row| row.chunks_exact(4))) {
            to.copy_from_slice(&[from[2], from[1], from[0], from[3]]);
        }
        Ok(())
    }

    pub fn rgba(&self, size: (usize, usize)) -> Result<Vec<u8>, String> {
        Ok(self.rows(size).flatten().copied().collect())
    }

    /// The picture without the strip. A page that is an odd number of pixels wide loses the last one.
    fn rows(&self, (width, height): (usize, usize)) -> impl Iterator<Item = &[u8]> {
        self.rgba.chunks_exact(self.width * 4).take(height).map(move |row| &row[..width * 4])
    }
}

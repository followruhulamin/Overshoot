# How it is built

A [Tauri 2](https://tauri.app) app. The window is plain JavaScript modules, HTML and CSS without a build step. Everything that touches files, video or sound is Rust, with the frameworks that come with macOS. On Windows there is nothing like them that fits, so there it is ffmpeg, which comes with the installer.

## The window (`src/`)

| File | Role |
| --- | --- |
| `main.js`, `shell.js`, `ui.js` | The window, its tabs, menu and keys, and small shared parts |
| `home.js`, `setup.js`, `templates/` | First screen, making a project, and the files in a new one |
| `project.js`, `shared.js` | The open project, and text files that others change too |
| `script.js`, `markdown.js` | The Script tab |
| `editor.js` | The open composition: its text, what is selected, playback, undo |
| `stage.js`, `page.js` | The picture and the handles on it, and the page inside it |
| `preview.js` | Resolution, full screen, and the width of the sides |
| `timeline.js`, `inspector.js`, `picker.js`, `library.js` | Timeline, settings, colours and fonts, files |
| `notes.js` | Comments in the editor |
| `rendering.js` | The render dialog and its progress |
| `reviewer.js`, `player.js` | The Review tab, and moving a video frame by frame |
| `review.js`, `camera.js`, `marks.js` | The text and pictures of a review |
| `source.js` | Reads HTML with the place of every character, and makes small edits to it |
| `layers.js`, `edits.js`, `motion.js`, `shapes.js`, `check.js` | What the text means: layers, changes, motion, shapes, mistakes |
| `runtime/` | Runs inside every composition: `prelude.js` first, `runtime.js` shows a moment, `sound.js` plays the sound of the preview, `agent.js` is the hand of the editor, `render.js` is the page of a render |
| `platform.js` | What is different on Windows: Ctrl for ⌘, the names of things, and the addresses of files |
| `updater.js` | Updates |
| `vendor/three/` | three.js |

`source.js`, `layers.js`, `edits.js`, `motion.js`, `check.js`, `markdown.js`, `setup.js` and `review.js` use no screen and no files, so they are tested without the app.

## The Rust side (`src-tauri/src/`)

| File | Role |
| --- | --- |
| `main.rs` | Start, menu, and the list of commands |
| `project.rs`, `sort.rs` | Files of a project, watching them, and sorting |
| `serve.rs`, `stream.rs` | The address `project://`, and handing out files in pieces |
| `render.rs`, `capture.rs`, `encode.rs`, `animate.rs` | A render: order, camera, video file, GIF and APNG |
| `footage.rs`, `still.rs`, `frames.rs` | Exact frames, still pictures, and the frame times of a video |
| `sound.rs`, `fonts.rs` | Sound and fonts |
| `proxy.rs` | Copies of videos that are quick to jump around in |
| `blender.rs` | Runs Blender |
| `cli.rs`, `elsewhere.rs` | The commands for agents, and how far their renders are |
| `review.rs` | Saved reviews and drafts |
| `updater.rs` | Updates |
| `mac/` | The parts of the above that talk to macOS |
| `windows/` | The same parts for Windows: pictures of the page by way of WebView2, fonts, Explorer, paths |
| `ffmpeg/` | Video and sound for Windows. Its tests also run on a Mac that has ffmpeg |

The rest of the code calls `os::…` and doesn't know which of the two it gets. Something new in `mac/` needs a twin in `windows/`.

## An edit, from hand to file

1. The hand moves something on the stage. `stage.js` turns pixels of the screen into pixels of the video.
2. `edits.js` says which characters of the HTML change. `editor.js` puts them in the text and in the undo list.
3. The page on the stage gets the same change without loading again. When that isn't possible, a new page loads behind the old one and takes its place. The old one gives back its graphics memory at once (`runtime/prelude.js`).

When files change, the page only loads again if it asked for one of them (`is_used` in `serve.rs`), and not while nobody looks at Edit. Playing draws every frame of the video once, however quick the screen is.
4. `shared.js` writes the file a moment later, if it is still the file it knows.

## Two rules for video

- **Never trust the clock of a `<video>` element after a pause.** It can be a few frames off. `player.js` always goes to the middle of one exact frame.
- **Never take pictures from a `<video>` element.** It can return an old frame. `still.rs` gets the exact one.

## Safety

A project runs scripts that Overshoot didn't write.

- Pages of a project have an address of their own (`project://`) and sit in a sandboxed frame. They can't reach the window, its commands, or another page.
- Commands only listen to the window called `main`. The hidden camera window can't use any. On Windows a page in a frame can send messages too, so there a command also looks at where a message comes from. The commands of Tauri itself (events, notifications) don't.
- Every path is checked: nothing outside the project folder can be read or written, also not by way of a link. Files that start with a dot are never handed to a page.
- The window has a strict content policy: no scripts from elsewhere and no inline code.
- Scripts in `.blend` files stay off.
- Pages may load things from the internet, as a browser does. HyperFrames projects need that for GSAP.

## Where things are kept

| Place | What |
| --- | --- |
| The project folder | All work |
| `~/Library/Application Support/com.overshoot.macos/` | `drafts/` with comments that are not saved as a review yet, the list of recent projects, what was open last, and update settings |
| `~/Library/Caches/com.overshoot.macos/` | Quick copies of videos (at most 20 GB, and never when the disk is nearly full) and small pictures (at most 500 MB). Safe to delete |
| `%APPDATA%\com.overshoot.windows\`, `%LOCALAPPDATA%\com.overshoot.windows\` | The same two on Windows |

## What it needs

macOS 13 or newer. The release script builds for Apple silicon only. The window may use what Safari 16.4 knows, and nothing newer.

Windows 10 or 11, 64-bit, with WebView2. That is part of Windows 11, and the installer gets it when it is missing.

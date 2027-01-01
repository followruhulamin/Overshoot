# Testing, and what does not work

```sh
npm test     # node --test tests/*.test.js, then cargo test
```

- `tests/` covers everything without a screen: reading and changing HTML, layers, motion, Markdown, new projects, reviews.
- The Rust modules have their tests at the end of the file: paths, sorting, sound, frame times, versions, the command line.

## In the real app

A debug build can run a script in its own window, with all its modules at hand:

```sh
OVERSHOOT_SCRIPT=test.js OVERSHOOT_DATA=/tmp/overshoot-test src-tauri/target/debug/overshoot
```

- `OVERSHOOT_SCRIPT` runs before the window does. Results go to the terminal with `window.__TAURI__.event.emit('report', …)`.
- `OVERSHOOT_DATA` keeps the drafts and settings of a test apart from the real ones. Always set it.
- `OVERSHOOT_SIZE=960x620` tries another window size.

Release builds know none of these.

`scripts/smoke.mjs <the app> [folder with ffmpeg]` renders a small project in every format and checks the number of frames, the colours and the sound. `scripts/window.js` is a script for `OVERSHOOT_SCRIPT` that goes through Edit and Review with that project. Put the path of it in the place of `PROJECT`.

## Windows

`.github/workflows/windows.yml` does all of the above on a PC of GitHub, makes the installer, installs it, and renders with what was installed. It runs on every push to `main` that changes more than Markdown files, or by hand (Actions › Windows › Run workflow), and keeps the installer with the run. To work on it on a PC: `scripts/ffmpeg-windows.ps1`, `npm ci`, `npx tauri dev`.

A release for Windows alone may not be marked as the latest one: the Macs look there for their update.

```sh
gh release create v0.5.0 Overshoot_0.5.0_x64-setup.exe --latest=false
```

After a change to `runtime/`, `capture.rs`, `footage.rs` or `encode.rs`, render something and count: the number of frames, the colour of a known pixel, the sharp edges of the picture, and the sound at a known moment.

## Known limits

- Animated GIFs play by a clock of their own, so they are not exact in a render. Use a video.
- three.js draws with WebGL. The WebGPU renderer is not included.
- H.264 stops at 4096 × 2304. Use HEVC or ProRes for more.
- The screen has to stay on during a render.
- A sound with a changed speed, one longer than 5 minutes, or one that can't be decoded plays as an ordinary element in the preview. In a heavy scene it can start a little late. The render is exact.
- A volume above 1 is only louder in the finished video, not on the stage.
- Several layers can be moved together, but not sized together.
- What scripts move (GSAP, for example) can be seen and rendered, but not changed by hand. Neither can such layers be put in a precomp by the app.
- The order in the timeline knows `z-index` only when it is in the `style` of the layer itself.
- The app is not notarized by Apple, and there is no build for Intel Macs.
- The Windows installer is not signed, so Windows warns about it. The app tells about a new version there, and opens the download. It can't install it by itself yet.

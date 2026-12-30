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

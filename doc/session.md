# Session notes

What was worked on, and what comes next. The newest day is on top.

## 30 December 2026

### Done

- **The voice over can be heard.** In a heavy scene the preview jumped in every sound again and again, and a jump is silent. Sounds are now decoded beforehand and planned ahead with Web Audio (`runtime/sound.js`), so a slow picture can't disturb them.
- **Below the preview:** zoom, resolution (full, half, third, quarter) and full screen (`F`).
- **The sides** next to the preview can be pulled wider or narrower. A double-click brings back the usual width.
- **Colours in the timeline**, one for every kind of layer.
- **Render has two tabs.** Video also makes GIF and APNG, with loop, transparent background and frame rate. Audio only makes WAV, MP3, M4A and FLAC. The commands for agents can do all of it too.

- Released as v0.3.0.
- **Heavy projects use less memory and play smoothly.** Measured on a copy of a real project with a 3D film of 90 seconds: 1.9 → 0.9 GB after opening, 3.6 → 1.5 s to open, and 13 → 30 frames a second in its heaviest part. Hidden layers don't load, every frame is drawn once, only files that are used load the page again, and an old page gives back its graphics memory.
- **New projects** have their settings in `.overshoot/overshoot.json`, and `assets/fonts` is only made for the first font. Older projects stay as they are.
- Released as v0.4.0.
- **v0.4.1:** long texts in Script scroll again. The timeline does less work while playing, scrolling and zooming, keeps its waves and frames out of the graphics memory, and can put all sounds in one row.
- **v0.4.2:** renders of an AI agent show their progress in the open app and can be stopped there (`elsewhere.rs`). A click in the timeline ends typing, and a drag ends when the mouse was let go in another app.
- **v0.4.3:** after a click on the ruler the playhead moves first and the picture follows (measured: 12 ms, before it waited up to half a second for a new scene). Frames can't pile up on the graphics card, one that fails doesn't stop playback, and the handle and the line of the playhead are one piece.
- **v0.4.4:** the stripes of 3D bars and precomps are a small picture. As a repeating gradient they most likely kept the graphics process of WebKit busy for seconds after a side was pulled (a macOS report: 23 of 24 samples in `Gradient::paint`).

### Next

- v0.4.4 went out without a test. Find out whether the freeze after pulling at a side is gone.
- The first jump into a 3D scene still stops the window for up to half a second, because the scene gets ready then. Getting scenes ready beforehand would help.
- The timeline got stuck once while the app itself was fine. Three ways for that to happen are closed in v0.4.2, but it is not proven that it was one of them.
- Everything below the timeline was black at times in full screen. Never seen here. Less graphics memory and a height that follows the window should help. If it comes back, a screenshot is needed.
- After many saves in a row memory still goes up to about 2 GB for a while, until WebKit cleans up.
- Try full screen by hand: the test window stays at the edge of the screen, so only the layout and the keys were tested.

## 28 December 2026

Overshoot was an app to review finished videos. Now it is also the place where they are made: a project is a folder with HTML in it, as in HyperFrames, that you change by hand and an AI can change too.

### Done

**Projects**
- Choose a folder and Overshoot makes a project in it.
- A folder that already has files is sorted into the Overshoot layout. You see the plan first, and sorting can be undone.
- `AGENTS.md` and `CLAUDE.md` in the project tell an AI how everything works.
- HyperFrames projects open as they are.

**Script**
- An editor for `.md` files, for the script and notes.

**Edit**
- The picture, with text you can change right on it, and handles to move, size and turn layers.
- Font, size, weight, colour, alignment, spacing, shadow and the other text settings.
- Shapes: rectangle, ellipse, line, arrow, triangle, star and more.
- A full timeline: move, trim, split and order layers, sound waves, and 14 ready-made movements.
- Precomps, three.js scenes, and Blender files as layers.
- Click any point and leave a comment for the AI.
- Undo, and saving by itself. Changes by an AI appear while the project is open.

**Render**
- Exact renders to H.264, HEVC and ProRes, also with a clear background.
- Finished videos land in `render/`, and the newest one opens in Review.

**Review**
- Works as before, for single videos and for everything in `render/`.

**For AI agents**
- Commands without a window: `check`, `look`, `render` and `blender`.

- A video that was opened on its own has a Home button, and the File menu closes it too.

**Around it**
- About section with Ruhul Amin and www.ruhulamin.net.
- New README, and the full specification in [spec/](spec/README.md).
- Smoother playback of heavy videos (from a second session on the same day).
- Released as v0.2.0, and v0.2.1 with the Home button. The update inside the app works.

### Tested

- 89 tests of the window's code and 61 of the Mac side pass.
- The app itself was run by scripts: making and sorting projects, writing, editing, comments, renders, review, three.js and Blender. A real HyperFrames template opened, changed and rendered without problems.

### Next

1. **Try it on a real project** and fix what gets in the way.
2. **Updates by themselves.** The setting *Update App Automatically* does nothing yet: an update always waits for a click on *Update & Restart*.
3. **Try by hand what no test covers yet:** moving a file to the Bin, and zooming with the trackpad.

### Later, maybe

- Size several layers together.
- Exact animated GIFs in a render.
- Notarize the app, so macOS opens it without a warning.
- A build for Intel Macs, if somebody needs it. For now Overshoot needs Apple silicon.

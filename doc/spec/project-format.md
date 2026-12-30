# The project format

A project is a folder with an `.overshoot/overshoot.json` in it. Everything else is a normal file. The format of a composition is that of [HyperFrames](https://github.com/heygen-com/hyperframes) with a few attributes added, so a HyperFrames project opens as it is.

## The folder

| Path | What it is |
| --- | --- |
| `.overshoot/overshoot.json` | `{ "overshoot": 1, "name": "My video", "main": "index.html" }`. Projects from before version 0.4 have `overshoot.json` at the top, and it stays there |
| `index.html` | The main composition |
| `compositions/` | Precomps |
| `script/` | Markdown: script, ideas, to-dos |
| `assets/images`, `video`, `audio`, `models` | Everything the video uses |
| `assets/fonts` | Fonts that come with the project, for a Mac that doesn't have them. Made when the first font is added |
| `three/` | three.js scenes (`.js`) |
| `blender/` | `.blend` files. `blender/frames/<name>/` holds what Blender rendered, with a `frames.json` |
| `render/` | Finished videos |
| `review/` | Saved reviews, and `comments.json` with the comments made in the editor |
| `AGENTS.md`, `CLAUDE.md` | The guide for AI agents. `CLAUDE.md` only points to `AGENTS.md` |
| `.overshoot/` | Made by the app. All but `overshoot.json` is safe to delete, and Git leaves it out: `cli` for agents, `look/` with their pictures, `sorted.json` to undo sorting |

Capital letters in the names of these folders make no difference on a normal Mac disk: `Render/` counts as `render/`. Videos in `renders/`, where HyperFrames puts them, show up in Review as well.

**Every path in every file counts from the project folder**, also inside `compositions/`. A path that starts with `./` or `../` counts from the file it is in.

Overshoot keeps the part of `AGENTS.md` between `<!-- overshoot:start -->` and `<!-- overshoot:end -->` up to date when a project is opened. Everything around it belongs to the project.

## Making a project

Choosing a folder without these settings offers to make it a project: name, size (1920×1080, 1080×1920, 1080×1080, 1080×1350, 3840×2160), frame rate (24, 25, 30, 50, 60) and length. Files that exist are never replaced. A composition that is there already becomes the main one.

A home folder, Desktop, Documents and the like, or a whole disk, is refused: a project needs a folder of its own.

### Sorting

When the folder has loose files, Overshoot offers to sort them and shows every move first.

- Each kind of file goes to its own folder: fonts to `assets/fonts`, documents to `script`, and so on.
- Videos in a folder called `render(s)`, `export(s)`, `output(s)`, `final(s)` or `deliverables` go to `render/`.
- Names of folders that mean something are kept (`footage/day 1/a.mov` → `assets/video/day 1/a.mov`).
- **Files that point to each other stay where they are**: a web page and its pictures, a Blender scene and its textures, an After Effects project and its footage. The dialog says why.
- HTML, code and `README.md` stay. Hidden files, `node_modules` and app packages are never touched.
- With more than 2,000 files nothing is sorted.
- It is all or nothing. The message afterwards puts everything back.

## A composition

An HTML file with one element that has `data-composition-id`. Its children, and every element with a `data-start`, are layers. Later in the file means in front, and `z-index` counts first. The composition may be wrapped in a `<template>`.

### The composition itself

| Attribute | Meaning |
| --- | --- |
| `data-composition-id` | Its name |
| `data-width`, `data-height` | Size in pixels (1920 × 1080 when missing) |
| `data-fps` | Frames per second (30). 23.976, 29.97 and 59.94 are exact |
| `data-duration` | Length in seconds. Without it, it ends with its last layer |
| `data-composition-variables` | JSON list of settings: `[{ "id", "label", "type", "default" }]` |

### Time

| Attribute | Meaning |
| --- | --- |
| `data-start` | Seconds, or after another layer: `title`, `title + 0.5`, `title - 1` |
| `data-duration` | Seconds. Without it, media and precomps play to their own end and images show for 3 seconds |
| `data-hidden` | Not shown and not heard. Precomps, scenes and Blender frames in it only load once it is shown |
| `data-locked` | Can't be selected on the stage |
| `data-name` | Name in the timeline |

A layer without `data-start` shows all the time.

### Motion

| Attribute | Example |
| --- | --- |
| `data-in` | `rise 0.6s 0.2s expo-out word 0.05s`: name, length, delay, ease, pieces, time between pieces |
| `data-out` | The same. The delay counts back from the end |
| `data-animate` | `x: 0s -200, 0.8s 0 expo-out; opacity: 0s 0, 0.4s 1` |

- **Names:** `fade` `rise` `drop` `left` `right` `grow` `shrink` `pop` `spin` `blur` `wipe` `wipe-up` `draw` `type`. The usual length is 0.6 seconds.
- **Pieces** of a text: `word`, `letter`, `line`.
- **Keyframes** count from the start of the layer. `x`, `y`, `scale`, `scale-x`, `scale-y`, `rotate`, `opacity` and `blur` work on top of the design. Every other name is a CSS property.
- The ease after a value is how it gets there. **Eases:** `linear`, `ease`, `ease-in`, `ease-out`, `ease-in-out` (usual), `hold`, `sine` `quad` `cubic` `quart` `quint` `expo` `circ` `back` `elastic` `bounce` with `-in`, `-out` or `-in-out`, and `cubic-bezier(…)`. The names of GSAP work too.

CSS animations count from the start of their layer.

### Video and sound

| Attribute | Meaning |
| --- | --- |
| `data-media-start` (or `data-playback-start`) | Where in the file it begins, in seconds |
| `data-playback-rate` | Speed, 0.1 to 10. The pitch stays the same |
| `data-volume` | 0 to 1, more is louder. On a precomp it works for everything in it |
| `data-fade-in`, `data-fade-out` | Fades of the sound, in seconds |
| `muted`, `loop` | As in HTML |

### Shapes

A rectangle and an ellipse are a `<div>` with a background. Lines, arrows, triangles, stars and polygons are an `<svg data-shape="…">` with one path, which Overshoot makes again when the size changes. `data-points` and `data-depth` (0 to 1) belong to stars and polygons.

### Precomps

`data-composition-src="compositions/intro.html"` shows a composition as a layer, as large as fits. `data-variable-values='{ "person": "Grace" }'` changes its settings in this place. Inside the precomp, `data-var-text` and `data-var-src` show a setting as text or as a source, and `var(--name)` uses it in CSS. A composition can't contain itself.

### Scripts

A page can move things itself, as long as it only looks at the time it is given:

- `overshoot:seek` (or `hf-seek`) on `window`, with `detail.time`, `detail.duration` and `detail.waitUntil(promise)`.
- Paused timelines of GSAP and similar libraries in `window.__timelines['<composition id>']`.
- `Math.random()` gives the same numbers in every render.

What a script moves can't be changed by hand. The app says so.

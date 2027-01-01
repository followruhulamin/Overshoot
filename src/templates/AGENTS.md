<!-- overshoot:start -->
# {{name}}

This folder is an Overshoot project: a video made of HTML files. A person edits it by hand in the
Overshoot app, and you edit the same files as text. Both see each other's changes right away, so
**read a file again before you change it, and change only what you need to**.

## Where things are

| Path | What it is |
| --- | --- |
| `script/` | What the video should say and show. **Read this first.** |
| `{{main}}` | The main composition: the video itself |
| `compositions/` | Precomps: compositions that are used inside others |
| `assets/images`, `video`, `audio`, `models` | Everything the video uses |
| `assets/fonts` | Font files, only for fonts that are not on this computer. Make the folder when you need it |
| `three/` | three.js scenes |
| `blender/` | Blender files. `blender/frames/` holds their rendered pictures, don't edit those |
| `review/` | Comments from the person, with pictures. Work through these when asked |
| `render/` | Finished videos |
| `.overshoot/` | Overshoot's own files. Leave them alone, and use `cli` as below |

**Every path in every file counts from this folder**, also inside `compositions/`. Write
`assets/images/logo.png`, never `../assets/images/logo.png`.

## See what you do

You can't watch the video, but you can look at it. These work while the app is open or closed:

```sh
.overshoot/cli look                       # nine moments of the main composition in one picture
.overshoot/cli look {{main}} 0.5 2 4.2    # exact frames, one picture each
.overshoot/cli check                      # mistakes in every composition
.overshoot/cli render                     # make the video in render/
.overshoot/cli render --format gif         # or apng, wav, mp3 and others: see `.overshoot/cli help`
```

They print the paths of the pictures they make. **Look after every change, and run `check` before
you say that you are done.** `.overshoot/cli help` lists the other options.

In PowerShell or the Command Prompt of Windows it is `.overshoot\cli` instead of `.overshoot/cli`.

## A composition

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Intro</title>
    <style>
      #intro { background: #101418; color: #fff; font-family: 'Helvetica Neue', sans-serif; }
    </style>
  </head>
  <body>
    <div id="intro" data-composition-id="intro" data-width="1920" data-height="1080" data-fps="30" data-duration="6">
      <video id="city" src="assets/video/city.mp4" data-start="0" data-duration="6" data-volume="0.2"
        style="position: absolute; left: 0px; top: 0px; width: 1920px; height: 1080px; object-fit: cover"></video>
      <div id="title" data-start="0.5" data-duration="4" data-in="rise 0.6s word" data-out="fade 0.4s"
        style="position: absolute; left: 160px; top: 460px; width: 1600px; font-size: 120px; font-weight: 700; text-align: center">Good morning</div>
      <audio id="music" src="assets/audio/music.mp3" data-start="0" data-volume="0.6" data-fade-out="1"></audio>
    </div>
  </body>
</html>
```

- The element with `data-composition-id` is the stage. It needs `data-width`, `data-height` and
  `data-duration`. All sizes are in pixels of the video.
- Its children are the **layers**. Later in the file means in front.
- Give every layer an `id`. Place layers with `position: absolute` and `left`, `top`, `width` and
  `height` in px in their own `style`: that is what the person moves around by hand. Keep a look that
  several layers share in the `<style>` at the top.
- One text per layer. The person can then change its words, font and place on its own.

### When a layer shows

| Attribute | |
| --- | --- |
| `data-start` | When it appears, in seconds. Or after another layer: `data-start="title"`, `data-start="title + 0.5"` |
| `data-duration` | How long it shows. Leave it out for video, sound and precomps that play to their own end |
| `data-name` | The name in the timeline, when the `id` is not clear enough |
| `data-hidden` | Switches the layer off without deleting it |

A layer without `data-start` shows all the time.

### How a layer moves

`data-in` is how it arrives and `data-out` how it leaves. Write a name, how long it takes, how long
it waits first, an ease, and for text the pieces it moves in, with the time between them:

```html
<div data-in="rise">                        <!-- 0.6s, the usual ease -->
<div data-in="pop 0.5s 0.2s">               <!-- takes 0.5s, after waiting 0.2s -->
<div data-in="rise 0.6s expo-out word 0.05s">
<div data-out="fade 0.4s">
```

- Names: `fade` `rise` `drop` `left` `right` `grow` `shrink` `pop` `spin` `blur` `wipe` `wipe-up` `type` `draw`.
  `type` writes a text letter by letter. `draw` draws the lines of an `<svg>`.
- Pieces: `word`, `letter`, `line`.

`data-animate` holds keyframes: a property, then a time and a value for each key. Times count from
the start of the layer.

```html
<div data-animate="x: 0s -200, 0.8s 0 expo-out; opacity: 0s 0, 0.4s 1; background-color: 0s #111, 2s #f60">
```

- `x` and `y` move the layer from its place, in pixels. `scale` (1 is normal), `scale-x`, `scale-y`,
  `rotate` in degrees, `opacity` from 0 to 1, `blur` in pixels. Every other name is a CSS property.
- The ease after a value is how it gets there. `hold` jumps.
- Eases: `linear`, `ease-in-out` (usual) and `sine` `quad` `cubic` `quart` `quint` `expo` `circ` `back`
  `elastic` `bounce`, each with `-in`, `-out` or `-in-out`. Or `cubic-bezier(0.2, 0.8, 0.2, 1)`.

CSS animations work too, and count from the start of their layer. Prefer the attributes above: the
person can change those in the timeline.

### Video and sound

| Attribute | |
| --- | --- |
| `data-media-start` | Where in the file to begin, in seconds |
| `data-playback-rate` | Speed. 2 is twice as fast, the pitch stays the same |
| `data-volume` | 0 to 1. More than 1 makes it louder |
| `data-fade-in`, `data-fade-out` | Fades of the sound, in seconds |
| `muted`, `loop` | As in HTML |

Don't call `play()` or set `currentTime`. Overshoot does that.

### Shapes

A rectangle or a circle is an empty `<div>` with a `background` (and `border-radius: 50%`). Lines,
arrows, triangles and stars are an `<svg>`, with `data-shape` when the person should be able to
change the shape in the app:

```html
<svg id="line" data-shape="line" data-start="1" data-in="draw 0.8s" viewBox="0 0 600 20"
  style="position: absolute; left: 160px; top: 640px; width: 600px; height: 20px; fill: none; stroke: #ff5a36; stroke-width: 6px"><path d="M3 10H597" /></svg>
```

### Precomps

A composition of its own, used as one layer. Good for scenes, for things that come back, and for
anything that gets crowded.

```html
<div id="intro" data-composition-src="compositions/intro.html" data-start="0"
  style="position: absolute; left: 0px; top: 0px; width: 1920px; height: 1080px"></div>
```

A precomp can have settings. It names them, and each place that uses it can give other values:

```html
<!-- in compositions/name-tag.html -->
<div data-composition-id="name-tag" data-composition-variables='[{ "id": "person", "label": "Name", "default": "Ada" }, { "id": "accent", "type": "color", "default": "#ff5a36" }]' …>
  <p data-var-text="person" style="color: var(--accent)">Ada</p>
</div>

<!-- where it is used -->
<div data-composition-src="compositions/name-tag.html" data-variable-values='{ "person": "Grace" }' …></div>
```

### three.js

A layer shows a scene from `three/`. three.js is built in: import it by name.

```html
<div id="globe" data-three="three/globe.js" data-params='{ "colour": "#4f7cff" }' data-start="0" data-duration="5"
  style="position: absolute; left: 0px; top: 0px; width: 1920px; height: 1080px"></div>
```

```js
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/** The person can change these in the app. Numbers, colours, words, and true or false. */
export const params = { colour: '#4f7cff', speed: 0.5 };

export default async function ({ canvas, width, height, pixelRatio, duration, params }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  // … make the scene, wait for the models …
  return (time) => {
    mesh.rotation.y = time * params.speed; // from the time, never by adding a little every frame
    renderer.render(scene, camera);
  };
}
```

Use the `pixelRatio` you get, also for render targets of your own: that is how the person makes the preview
lighter. Heavy models, textures and several passes per frame slow the preview down.

### Blender

A layer can show a Blender scene. The person makes and renders it in Blender, or asks you to.

```html
<div id="logo" data-blender="blender/logo.blend" data-start="2" style="position: absolute; left: 0px; top: 0px; width: 1920px; height: 1080px"></div>
```

It shows the pictures in `blender/frames/logo/`. After a change to the `.blend` file, make new ones with
`.overshoot/cli blender blender/logo.blend`. Turn on *Film › Transparent* in Blender for a clear background.

## The one rule

**A frame may depend on its time and on nothing else.** Overshoot shows frames in any order, and
renders them one by one. So no `Date.now()`, no `setTimeout`, no `requestAnimationFrame`, and nothing
that needs the frame before it. `Math.random()` is safe: it gives the same numbers every time. Animated
GIFs run by a clock of their own, so use a video instead.

For your own drawing, listen for the time:

```js
window.addEventListener('overshoot:seek', ({ detail }) => draw(detail.time)); // detail.waitUntil(promise) when it takes a while
```

Timelines of a library such as GSAP work when they are paused and in `window.__timelines['<composition id>']`.
What a script moves can't be changed in the app, so use one only when the attributes can't do it.

## Comments from the person

`review/<name>_review/review.md` holds a list of comments, each with a moment, a spot and pictures.
Comments on a composition name the file and the line of the element. For comments on a finished video,
find the moment in the main composition. After you have fixed them, look at the same moments again.

## What to remember about this project

Overshoot keeps this guide up to date, and replaces it when the app can do more. Write what you learn
about this project, and the rules the person gives you, below the next line. That part stays yours.
<!-- overshoot:end -->

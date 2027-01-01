// Shows a composition at any moment. This runs inside every page that Overshoot shows: on the
// stage of the editor, in each precomp, and in the hidden window that renders the video.
//
// The one rule: what a page looks like depends on the time and nothing else. So `seek` works out
// every layer from scratch, and frames can be drawn in any order.

import { forPiece, readAnimate, readPreset, stylesAt } from '../motion.js';
import * as sound from './sound.js';

const MEDIA = 'video, audio';
const SPECIAL = '[data-start], [data-hidden], [data-composition-src], [data-three], [data-blender], video, audio';
const query = new URLSearchParams(location.search);
const number = (text) => {
  const value = Number.parseFloat(text ?? '');
  return Number.isFinite(value) ? value : null;
};
const problem = (text) => window.__overshootProblem(text);
/** Nothing that fails to load may keep the rest of the page waiting. */
const patience = (promise, limit = 15000) => Promise.race([promise, new Promise((done) => setTimeout(done, limit))]);

/** The frame this page is in, when the page around it is one of ours too. */
const frame = (() => {
  try {
    return window.frameElement;
  } catch {
    return null;
  }
})();
const host = frame?.closest('[data-composition-src]') ?? null;
const around = host?.ownerDocument.defaultView.__overshoot ?? null;
/** In a render every picture is exact. On the stage, sound and video may run on by themselves. */
const exact = around?.exact ?? query.has('render');
const scale = around?.scale ?? number(query.get('render')) ?? number(query.get('quality')) ?? 1;

let root = document.body;
let [width, height, fps, duration] = [1920, 1080, 30, 5];
/** Everything with a time of its own, or with something inside that needs the time. */
let clips = [];
/** Elements with motion on them. */
let moving = [];
let now = 0;
let playing = false;

/* Getting ready */

const base = document.createElement('style');
base.textContent = `
  html, body { margin: 0; overflow: hidden; }
  :where([data-composition-id]) { position: relative; overflow: hidden; }
  :where([data-composition-src], [data-three], [data-blender]) { position: absolute; inset: 0; }
  [data-composition-src] > iframe { position: absolute; left: 0; top: 0; border: 0; transform-origin: 0 0; color-scheme: auto; }
  [data-three] > canvas, [data-blender] > canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  *, *::before, *::after { transition: none !important; caret-color: auto; }
  [data-os-off], [data-os-off] *, video[data-os-copied] { visibility: hidden !important; }
  .os-word, .os-letter { display: inline-block; white-space: pre; }
`;
document.head.prepend(base);

async function prepare() {
  await unpack();
  root = document.querySelector('[data-composition-id]') ?? document.body;
  width = number(root.getAttribute('data-width')) ?? width;
  height = number(root.getAttribute('data-height')) ?? height;
  fps = number(root.getAttribute('data-fps')) ?? around?.fps ?? fps;
  if (!root.style.width && root !== document.body) base.textContent += `:where([data-composition-id]) { width: ${width}px; height: ${height}px; }`;
  // Before anything is measured: a precomp has its own size, whatever room it gets.
  if (frame) Object.assign(frame.style, { width: `${width}px`, height: `${height}px` });
  bindVariables();
  const loaded = new Promise((done) => (document.readyState === 'complete' ? done() : window.addEventListener('load', done)));
  await patience(Promise.all([adopt(document.body), loaded]));
  void root.offsetHeight; // asks for the fonts
  await patience(document.fonts.ready, 5000);
  build();
  await seek(0);
}

/** Fetches what an element and everything in it need: pictures, sound, precomps and scenes. */
function adopt(element) {
  // What it was before a change no longer counts.
  for (const one of [element, ...element.querySelectorAll('*')]) for (const known of [children, scenes, reels, loaded]) known.delete(one);
  const all = (selector) => [...(element.matches(selector) ? [element] : []), ...element.querySelectorAll(selector)];
  return Promise.all([
    ...all('img').map(picture),
    ...all(MEDIA).map(media),
    wake(all('[data-composition-src], [data-three], [data-blender]')),
  ]);
}

/** Precomps, scenes and Blender frames that are there, or on their way. */
const loaded = new WeakSet();

/** A hidden layer can hold a whole film. It only loads once it is shown, unless nobody wrote down how
 *  long it is: then only the precomp itself knows. */
const sleeps = (element) => Boolean(element.closest('[data-hidden]')) && !(element.matches('[data-composition-src]') && !element.closest('[data-duration]:not([data-composition-id])'));

/** Loads what is shown and was not loaded yet. */
function wake(elements = [...root.querySelectorAll('[data-composition-src], [data-three], [data-blender]')]) {
  const due = elements.filter((element) => !loaded.has(element) && !sleeps(element));
  for (const element of due) loaded.add(element);
  const load = (element) => (element.matches('[data-composition-src]') ? precomp : element.matches('[data-three]') ? scene : blenderFrames)(element);
  return Promise.all(due.map(load));
}

/** A precomp may be wrapped in a <template>. Then its scripts have to start one by one, in order. */
async function unpack() {
  if (document.querySelector('[data-composition-id]')) return;
  const template = [...document.querySelectorAll('template')].find(({ content }) => content.querySelector('[data-composition-id]'));
  if (!template) return;
  const content = document.importNode(template.content, true);
  const scripts = [...content.querySelectorAll('script')].map((script) => {
    const place = document.createComment('');
    script.replaceWith(place);
    return { script, place };
  });
  document.body.append(content);
  for (const { script, place } of scripts) {
    const fresh = document.createElement('script');
    for (const { name, value } of script.attributes) fresh.setAttribute(name, value);
    fresh.textContent = script.textContent;
    const loaded = fresh.src && new Promise((done) => (fresh.onload = fresh.onerror = done));
    place.replaceWith(fresh);
    await loaded;
  }
}

function bindVariables() {
  const values = window.__hyperframes.getVariables();
  for (const [name, value] of Object.entries(values)) root.style.setProperty(`--${name}`, String(value));
  for (const element of root.querySelectorAll('[data-var-text]')) {
    const value = values[element.getAttribute('data-var-text')];
    if (value !== undefined) element.textContent = value;
  }
  for (const element of root.querySelectorAll('[data-var-src]')) {
    const value = values[element.getAttribute('data-var-src')];
    if (value) element.setAttribute('src', value);
  }
}

/** Paths count from the project folder, in every file. */
const address = (path) => new URL(path, /^\.\.?\//.test(path) ? location.href : `${location.origin}/`);

function picture(image) {
  image.loading = 'eager';
  return image.decode().catch(() => {}); // a missing file is reported by its error event
}

/** On the stage a video is a copy of itself that is quick to jump around in, once there is one. */
async function preview(video) {
  const own = video.getAttribute('src') ?? video.querySelector('source')?.getAttribute('src');
  const url = own && new URL(own, location.href);
  if (!url || url.origin !== location.origin || url.pathname.startsWith('/__overshoot/')) return;
  const path = decodeURIComponent(url.pathname.slice(1));
  const copy = await fetch(`/__overshoot/preview?path=${encodeURIComponent(path)}`).then((answer) => (answer.ok ? answer.json() : null), () => null);
  if (!copy || (video.getAttribute('src') ?? own) !== own) return;
  excused.add(`<video> could not load /${path}`);
  video.src = copy;
}

/** The files that something else stands in for, by their element. */
const replaced = new WeakMap();
/** The browser may already have said that it can't load one of these. That is no mistake. */
const excused = new Set();

/** The browser in Windows can't open every file. A page still needs to know how large and how long it
 *  is, so something of the same size and length takes its place. */
async function standIn(element) {
  if (location.hostname !== 'project.localhost') return;
  const own = element.getAttribute('src') ?? element.querySelector('source')?.getAttribute('src');
  const url = own && new URL(own, location.href);
  if (!url || url.origin !== location.origin || url.pathname.startsWith('/__overshoot/')) return;
  const path = decodeURIComponent(url.pathname.slice(1));
  const other = await fetch(`/__overshoot/stand-in?path=${encodeURIComponent(path)}`).then((answer) => (answer.ok ? answer.json() : null), () => null);
  if (!other) return;
  replaced.set(element, path);
  excused.add(`<${element.localName}> could not load /${path}`);
  element.src = other;
}

async function media(element) {
  await load(element);
  if (!exact && element instanceof HTMLAudioElement) void sound.decode(element);
}

async function load(element) {
  element.preload = 'auto';
  element.controls = false;
  if (!exact && element instanceof HTMLVideoElement) await preview(element);
  await standIn(element);
  if (!element.currentSrc && !element.src && !element.querySelector('source')) return null;
  const enough = element instanceof HTMLVideoElement && !exact ? 2 : 1;
  if (element.readyState >= enough) return null;
  return new Promise((done) => {
    for (const type of [enough === 2 ? 'loadeddata' : 'loadedmetadata', 'error']) element.addEventListener(type, done, { once: true });
    element.load();
  });
}

const children = new WeakMap();

async function precomp(element) {
  const url = address(element.getAttribute('data-composition-src'));
  for (let page = window; page; page = parentOf(page)) {
    if (page.location.pathname === url.pathname) return problem(`${url.pathname.slice(1)} is inside itself. A precomp can’t contain the composition it is in.`);
  }
  const inner = document.createElement('iframe');
  Object.assign(inner.style, { width: `${width}px`, height: `${height}px` });
  inner.src = url.href;
  await new Promise((done) => {
    inner.onload = done;
    element.append(inner);
  });
  const child = inner.contentWindow?.__overshoot;
  if (!child) return problem(`The precomp ${url.pathname.slice(1)} could not be loaded.`);
  children.set(element, { child, inner });
  await child.ready;
  fit(element);
  resized.observe(element);
}

function parentOf(page) {
  try {
    return page.frameElement ? page.parent : null;
  } catch {
    return null;
  }
}

/** The whole precomp shows, as large as it can be in the room it has. */
function fit(element) {
  const { child, inner } = children.get(element);
  const room = { w: element.clientWidth, h: element.clientHeight };
  if (!room.w || !room.h) return;
  const size = Math.min(room.w / child.width, room.h / child.height);
  inner.style.transform = `translate(${(room.w - child.width * size) / 2}px, ${(room.h - child.height * size) / 2}px) scale(${size})`;
}
const resized = new ResizeObserver((entries) => entries.forEach(({ target }) => children.has(target) && fit(target)));

/* three.js */

const scenes = new WeakMap();

async function scene(element) {
  const path = element.getAttribute('data-three');
  const canvas = document.createElement('canvas');
  const size = { width: element.clientWidth || width, height: element.clientHeight || height };
  [canvas.width, canvas.height] = [size.width * scale, size.height * scale];
  element.append(canvas);
  try {
    const module = await import(address(path).href);
    if (typeof module.default !== 'function') throw new Error('has no “export default function”');
    const params = { ...module.params, ...JSON.parse(element.getAttribute('data-params') || '{}') };
    const drawn = await module.default({ canvas, ...size, pixelRatio: scale, duration: number(element.getAttribute('data-duration')) ?? duration, params });
    const draw = typeof drawn === 'function' ? drawn : drawn?.render?.bind(drawn);
    if (!draw) throw new Error('should return a function that draws the picture at a time');
    scenes.set(element, { draw, params, usual: module.params ?? {} });
  } catch (error) {
    problem(`${path}${error.line ? `:${error.line}` : ''}: ${error.message}`);
  }
}

/* Blender: the frames it rendered, as pictures */

const reels = new WeakMap();

async function blenderFrames(element) {
  const path = element.getAttribute('data-blender');
  const folder = address(`blender/frames/${path.split('/').at(-1).replace(/\.blend$/i, '')}/`).href;
  const canvas = document.createElement('canvas');
  element.append(canvas);
  const list = await fetch(`${folder}frames.json`).then((answer) => (answer.ok ? answer.json() : null), () => null);
  if (!list?.count) {
    if (exact) return problem(`${path} has no rendered frames yet.`);
    return blank(canvas, `${path.split('/').at(-1)}: render its frames to see them here`);
  }
  // Less than sharp only when the preview asks for it. A larger render has nothing to gain here.
  const size = Math.min(scale, 1);
  const [w, h] = exact ? [list.width, list.height] : [list.width, list.height].map((side) => Math.max(Math.round(side * size), 1));
  [canvas.width, canvas.height] = [w, h];
  reels.set(element, { ...list, width: w, height: h, small: w < list.width, folder, canvas, kept: new Map(), shown: null });
}

/** A quiet placeholder, only ever seen in the editor. */
function blank(canvas, text) {
  [canvas.width, canvas.height] = [960, Math.round((960 * height) / width)];
  const context = canvas.getContext('2d');
  context.fillStyle = 'rgb(128 128 128 / 0.25)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#fff';
  context.font = '500 24px system-ui';
  context.textAlign = 'center';
  context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 60);
}

function frameOf(reel, index) {
  if (!reel.kept.has(index)) {
    const file = `${reel.folder}${String(reel.first + index).padStart(4, '0')}.${reel.type}`;
    reel.kept.set(index, fetch(file).then((answer) => answer.blob()).then((blob) => (reel.small ? createImageBitmap(blob, { resizeWidth: reel.width, resizeHeight: reel.height, resizeQuality: 'medium' }) : createImageBitmap(blob))).catch(() => null));
  } else {
    // Back to the end of the line, so the ones that nobody needs go first.
    const known = reel.kept.get(index);
    reel.kept.delete(index);
    reel.kept.set(index, known);
  }
  // As many as fit in 256 MB, but always more than are fetched ahead.
  const most = Math.min(Math.max(Math.floor(256e6 / (reel.width * reel.height * 4)), 24), 90);
  while (reel.kept.size > most) {
    const [oldest, image] = reel.kept.entries().next().value;
    reel.kept.delete(oldest);
    void image.then((image) => image?.close());
  }
  return reel.kept.get(index);
}

async function showReel(reel, time) {
  const index = Math.min(Math.max(Math.floor(time * reel.fps + 1e-4), 0), reel.count - 1);
  if (playing) for (let ahead = 1; ahead < 12; ahead++) frameOf(reel, Math.min(index + ahead, reel.count - 1));
  if (reel.shown === index) return;
  reel.wanted = index;
  const image = await frameOf(reel, index);
  if (reel.wanted !== index || !image) return;
  const context = reel.canvas.getContext('2d');
  context.clearRect(0, 0, reel.canvas.width, reel.canvas.height);
  context.drawImage(image, 0, 0, reel.canvas.width, reel.canvas.height);
  reel.shown = index;
}

/* Time */

const starts = new Map();

/** When an element starts. "intro + 0.5" is half a second after the end of #intro. */
function startOf(element) {
  const timed = element.closest('[data-start]');
  if (!timed || !root.contains(timed)) return 0;
  if (starts.has(timed)) return starts.get(timed);
  const text = timed.getAttribute('data-start');
  const other = /^\s*([a-z_][\w-]*)\s*(?:([+-])\s*([\d.]+))?\s*$/i.exec(text);
  starts.set(timed, number(text) ?? 0);
  const before = other && document.getElementById(other[1]);
  if (before) starts.set(timed, startOf(before) + (lengthOf(before) ?? 0) + (other[3] ? Number(other[2] + other[3]) : 0));
  return starts.get(timed);
}

/** How long a file plays by itself. */
function naturalLength(element) {
  if (children.has(element)) return children.get(element).child.duration;
  if (reels.has(element)) return reels.get(element).count / reels.get(element).fps;
  if (element.matches(MEDIA) && Number.isFinite(element.duration) && !element.loop) return Math.max((element.duration - playsFrom(element)) / rateOf(element), 0);
  return null;
}

const lengthOf = (element) => number(element.getAttribute('data-duration')) ?? naturalLength(element) ?? (element.localName === 'img' ? 3 : null);
const playsFrom = (element) => number(element.getAttribute('data-media-start')) ?? number(element.getAttribute('data-playback-start')) ?? 0;
const rateOf = (element) => Math.min(Math.max(number(element.getAttribute('data-playback-rate')) ?? 1, 0.1), 10);

function endOf(element) {
  const timed = element.closest('[data-start]');
  if (!timed || !root.contains(timed)) return duration;
  return startOf(timed) + (lengthOf(timed) ?? Math.max(duration - startOf(timed), 0));
}

/** Everything that follows from what is written in the page. Runs again after each change to it. */
function build() {
  release(); // cutting up a text that is in pieces already would lose what it was
  starts.clear();
  const timed = [...root.querySelectorAll('[data-start]')];
  const lines = Object.values(window.__timelines).map((line) => (typeof line?.duration === 'function' ? line.duration() : line?.duration) ?? 0);
  duration = number(root.getAttribute('data-duration')) ?? (Math.max(0, ...timed.map((element) => startOf(element) + (lengthOf(element) ?? 0)), ...lines.filter(Number.isFinite)) || 5);
  clips = [...root.querySelectorAll(SPECIAL)].map((element) => ({
    element,
    start: startOf(element),
    end: endOf(element),
    hidden: element.hasAttribute('data-hidden'),
    from: playsFrom(element),
    rate: rateOf(element),
    footage: exact && element instanceof HTMLVideoElement && inProject(element) ? (footage.get(element) ?? new Footage(element)) : null,
  }));
  sound.keepOnly(new Set(clips.map(({ element }) => element)));
  moving = [...root.querySelectorAll('[data-in], [data-out], [data-animate]')].flatMap(movers);
  known = new Set([...known].filter((animation) => animation.effect?.target?.isConnected));
}

/* Motion */

function movers(element) {
  if (element.isContentEditable) return []; // somebody is writing in it, so it stands still
  const [start, end] = [startOf(element), endOf(element)];
  const read = (name, leaving) => {
    const preset = readPreset(element.getAttribute(name), leaving);
    return preset && !preset.duration && preset.problem ? null : preset;
  };
  const [arriving, leaving] = [read('data-in', false), read('data-out', true)];
  const { tracks } = readAnimate(element.getAttribute('data-animate'));
  const list = [];
  const whole = { tracks, arriving: arriving?.by ? null : arriving, leaving: leaving?.by ? null : leaving, length: end - start };
  if (tracks.length || whole.arriving || whole.leaving) list.push(mover(element, start, end, whole));
  const cut = [arriving, leaving].filter((preset) => preset?.by);
  if (cut.length) {
    const pieces = cutUp(element, cut.some(({ by }) => by === 'letter'));
    const count = (by) => 1 + Math.max(-1, ...pieces.map((piece) => piece[by]));
    for (const piece of pieces) {
      list.push(
        mover(piece.element, start, end, {
          tracks: [],
          arriving: arriving?.by ? forPiece(arriving, piece[arriving.by], count(arriving.by)) : null,
          leaving: leaving?.by ? forPiece(leaving, piece[leaving.by], count(leaving.by), true) : null,
          length: end - start,
        }),
      );
    }
  }
  return list;
}

/** One moving element, with how it looks when it is at rest. */
function mover(element, start, end, motion) {
  const look = getComputedStyle(element);
  const parts = (text) => (text && text !== 'none' ? text.split(' ') : null);
  const [shift, size] = [parts(look.translate), parts(look.scale)?.map(Number)];
  const drawn = [motion.arriving, motion.leaving].some((preset) => preset?.name === 'draw');
  return {
    element,
    start,
    end,
    motion,
    rest: {
      opacity: Number(look.opacity),
      translate: shift && [shift[0], shift[1] ?? '0px'],
      scale: size ? [size[0], size[1] ?? size[0]] : [1, 1],
      rotate: Number.parseFloat(parts(look.rotate)?.at(-1) ?? '0') || 0,
      filter: look.filter === 'none' ? '' : look.filter,
    },
    lines: drawn ? [...element.querySelectorAll('path, line, polyline, polygon, rect, circle, ellipse')] : [],
    /** What the page itself had written where a motion writes now. */
    written: new Map(),
  };
}

function put(one, styles) {
  const { style } = one.element;
  for (const [name, before] of one.written) {
    if (name in styles) continue;
    if (before) style.setProperty(name, before);
    else style.removeProperty(name);
    one.written.delete(name);
  }
  for (const [name, value] of Object.entries(styles)) {
    if (!one.written.has(name)) one.written.set(name, style.getPropertyValue(name));
    style.setProperty(name, value);
  }
  const drawn = styles['--draw'];
  for (const line of one.lines) {
    if (drawn === undefined) {
      for (const name of ['stroke-dasharray', 'stroke-dashoffset', 'visibility']) line.style.removeProperty(name);
      line.removeAttribute('pathLength');
    } else {
      line.setAttribute('pathLength', '1');
      line.style.strokeDasharray = `${drawn} 2`;
      line.style.strokeDashoffset = '0';
      line.style.visibility = Number(drawn) > 0 ? '' : 'hidden'; // a round end would leave a dot
    }
  }
}

/** Looks at an element as if nothing on it, or on what it is in, moves. */
function atRest(element, look) {
  const still = moving.filter((one) => one.element.contains(element)).map((one) => ({ one, styles: Object.fromEntries([...one.written.keys()].map((name) => [name, one.element.style.getPropertyValue(name)])) }));
  for (const { one } of still) put(one, {});
  const seen = look();
  for (const { one, styles } of still) put(one, styles);
  return seen;
}

/** Texts that are cut into words or letters, with their HTML from before. */
const cuts = new Map();

function cutUp(element, letters) {
  cuts.set(element, element.innerHTML);
  const pieces = [];
  let [word, letter] = [0, 0];
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (texts.nextNode()) nodes.push(texts.currentNode);
  const segments = letters ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  for (const node of nodes) {
    const parts = node.data.split(/(\s+)/).filter(Boolean);
    node.replaceWith(
      ...parts.map((part) => {
        if (!part.trim()) return part;
        const box = Object.assign(document.createElement('span'), { className: 'os-word' });
        if (letters) {
          for (const { segment } of segments.segment(part)) {
            const small = Object.assign(document.createElement('span'), { className: 'os-letter', textContent: segment });
            box.append(small);
            pieces.push({ element: small, word, letter: letter++, box });
          }
        } else {
          box.textContent = part;
          pieces.push({ element: box, word, letter: word, box });
        }
        word++;
        return box;
      }),
    );
  }
  // Words with the same height on the page are on the same line.
  let [line, top] = [-1, null];
  for (const piece of pieces) {
    const { offsetTop, offsetHeight } = piece.box;
    if (top === null || Math.abs(offsetTop - top) > offsetHeight / 2) [line, top] = [line + 1, offsetTop];
    piece.line = line;
  }
  return pieces;
}

/** Puts the page back to exactly what is written in the file. */
function release() {
  for (const one of moving) put(one, {});
  for (const [element, html] of cuts) element.innerHTML = html;
  cuts.clear();
  moving = [];
}

/** CSS animations. A finished one is no longer listed by the browser, so they are remembered. */
let known = new Set();

function seekAnimations() {
  for (const animation of document.getAnimations()) known.add(animation);
  for (const animation of known) {
    const target = animation.effect?.target;
    if (!target?.isConnected || animation.playState === 'idle') {
      known.delete(animation);
      continue;
    }
    // Like everything in a layer, a CSS animation counts from the moment the layer starts.
    const start = animation instanceof CSSAnimation ? startOf(target) : 0;
    animation.pause();
    animation.currentTime = Math.max(now - start, 0) * 1000;
  }
}

function seekTimelines() {
  for (const [id, line] of Object.entries(window.__timelines)) {
    if (!line) continue;
    const place = root.getAttribute('data-composition-id') === id ? null : root.querySelector(`[data-composition-id="${CSS.escape(id)}"]`);
    const time = Math.max(now - (place ? startOf(place) : 0), 0);
    line.pause?.();
    if (typeof line.totalTime === 'function') line.totalTime(time);
    else if (typeof line.seek === 'function') line.seek(time);
  }
}

/* Sound and video */

const footage = new WeakMap();
const inProject = (element) => (element.currentSrc || element.src).startsWith(`${location.origin}/`);
const pathOf = (element) => replaced.get(element) ?? decodeURIComponent(new URL(element.currentSrc || element.src).pathname.slice(1));

/** A video in a render: a canvas in its place, with exact frames from macOS. */
class Footage {
  #shown = null;

  constructor(video) {
    footage.set(video, this);
    this.video = video;
    this.canvas = document.createElement('canvas');
    video.setAttribute('data-os-copied', '');
    video.after(this.canvas);
  }

  async show(time, visible) {
    const { video, canvas } = this;
    canvas.style.visibility = visible ? 'visible' : 'hidden';
    if (!visible) return;
    this.#follow();
    const last = Math.max(video.duration - 0.001, 0);
    const at = Math.min(time, last);
    if (this.#shown === at) return;
    const longest = Math.ceil(Math.max(video.offsetWidth, video.offsetHeight) * scale * 2);
    const answer = await fetch(`/__overshoot/frame?path=${encodeURIComponent(pathOf(video))}&time=${at}&longest=${longest}`);
    if (!answer.ok) return problem(`${pathOf(video)}: ${await answer.text()}`);
    const bytes = await answer.arrayBuffer();
    const head = new DataView(bytes);
    const [w, h] = [head.getUint32(0, true), head.getUint32(4, true)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes, 16), w, h), 0, 0);
    this.#shown = at;
  }

  /** The canvas looks like the video does right now, also in the middle of a motion. */
  #follow() {
    const { video, canvas } = this;
    const look = getComputedStyle(video);
    for (const name of ['opacity', 'transform', 'transform-origin', 'translate', 'rotate', 'scale', 'filter', 'clip-path', 'mask', 'border', 'border-radius', 'padding', 'box-sizing', 'background-color', 'box-shadow', 'object-fit', 'object-position', 'mix-blend-mode', 'z-index', 'backface-visibility']) {
      canvas.style.setProperty(name, look.getPropertyValue(name));
    }
    Object.assign(canvas.style, { position: 'absolute', margin: '0', left: `${video.offsetLeft}px`, top: `${video.offsetTop}px`, width: `${video.offsetWidth}px`, height: `${video.offsetHeight}px` });
  }
}

/** How loud a clip is apart from its fades, from 0 to 1 and more. */
const levelOf = (element) => Math.max((number(element.getAttribute('data-volume')) ?? 1) * loudness(), 0);

/** How loud a clip is at a moment. */
function volumeAt({ element, start, end }) {
  const [rise, fall] = [number(element.getAttribute('data-fade-in')) ?? 0, number(element.getAttribute('data-fade-out')) ?? 0];
  const up = rise > 0 ? Math.min((now - start) / rise, 1) : 1;
  const down = fall > 0 ? Math.min((end - now) / fall, 1) : 1;
  return levelOf(element) * Math.max(up, 0) * Math.max(down, 0);
}

/** A precomp with a volume of its own turns down everything in it. */
const loudness = () => (host ? (number(host.getAttribute('data-volume')) ?? 1) * around.loudness() : 1);

/** The last jump of everything that plays: when it was, to what time, and how much it aims ahead. */
const jumps = new WeakMap();

/**
 * Lets sound or video run on by itself, close to `time`. A jump is silent and takes a moment, in
 * which the time goes on. So there is never one during another, they are rare, and each aims ahead
 * by what the one before it was late.
 */
function keepUp(element, time) {
  const late = time - element.currentTime;
  if (element.paused) {
    if (Math.abs(late) > 0.05) element.currentTime = time;
    jumps.set(element, { at: performance.now(), time, ahead: jumps.get(element)?.ahead ?? 0 });
    element.play().catch(() => {});
    return;
  }
  const last = jumps.get(element) ?? { at: -Infinity, time, ahead: 0 };
  const again = time < last.time - 0.001; // the video started over
  if (element.seeking || Math.abs(late) <= 0.15 || (!again && performance.now() - last.at < 1000)) return;
  const ahead = again || Math.abs(late) > 1 ? last.ahead : Math.min(Math.max(last.ahead + late, 0), 0.5);
  jumps.set(element, { at: performance.now(), time, ahead });
  element.currentTime = time + ahead * element.playbackRate;
}

function playMedia(clip, visible) {
  const { element, start, from, rate } = clip;
  const round = element.loop && element.duration > from ? element.duration - from : Infinity;
  const time = from + (((now - start) * rate) % round);
  const ended = Number.isFinite(element.duration) && time >= element.duration;
  if (clip.footage) return clip.footage.show(time + (rate / fps) * 0.5, visible);
  if (exact && element instanceof HTMLAudioElement) return null;

  if (element instanceof HTMLAudioElement && sound.canPlay(clip)) {
    if (!element.paused) element.pause();
    const soon = !clip.hidden && now < start && sound.isNear(clip, now) && !element.parentElement.closest('[data-os-off]');
    if (playing && (visible || soon)) sound.play(clip, now, Math.min(levelOf(element), 1));
    else sound.silence(element);
    return null;
  }
  if (playing && visible && !ended) {
    element.volume = Math.min(volumeAt(clip), 1);
    if (element.playbackRate !== rate) element.playbackRate = rate;
    keepUp(element, Math.max(time, 0));
    return null;
  }
  if (!element.paused) element.pause();
  if (element instanceof HTMLAudioElement) {
    // It waits at the right place, because going there takes too long once it has to be heard.
    const soon = visible && !ended ? time : now < start && start - now < 2 ? from : null;
    if (soon !== null && !element.seeking && Math.abs(element.currentTime - soon) > 0.02) element.currentTime = Math.max(soon, 0);
    return null;
  }
  if (!visible) return null;
  // The middle of a frame can't be mistaken for the one before it.
  const target = Math.min(Math.max(time + 0.5 / fps, 0), Math.max((element.duration || 0) - 0.001, 0));
  if (Math.abs(element.currentTime - target) < 0.002) return null;
  element.currentTime = target;
  return patience(new Promise((done) => element.addEventListener('seeked', done, { once: true })), 1000);
}

/* Showing a moment */

/** Shows the page at `time`. Resolves when everything on it is there. */
async function seek(time) {
  now = Math.min(Math.max(time, 0), Math.max(duration - 0.5 / fps, 0));
  const waits = [];
  const showing = new Set();
  // Clips begin and end at the nearest frame, so "0.333" and "0.334" are the same moment.
  const near = now + 0.499 / fps;
  for (const clip of clips) {
    const { element } = clip;
    const inside = !element.parentElement.closest('[data-os-off]');
    const on = !clip.hidden && near >= clip.start && near < clip.end;
    if (element.hasAttribute('data-os-off') === on) element.toggleAttribute('data-os-off', !on);
    if (on && inside) showing.add(clip);
  }
  for (const one of moving) if (near >= one.start && near < one.end) put(one, stylesAt(one.motion, Math.max(now - one.start, 0), one.rest));
  seekAnimations();
  seekTimelines();
  for (const type of ['overshoot:seek', 'hf-seek']) {
    window.dispatchEvent(new CustomEvent(type, { detail: { time: now, duration, waitUntil: (promise) => waits.push(Promise.resolve(promise).catch((error) => problem(error?.message ?? String(error)))) } }));
  }
  for (const clip of clips) {
    const { element, start, from, rate } = clip;
    const visible = showing.has(clip);
    const time = from + (now - start) * rate;
    if (element.matches(MEDIA)) waits.push(playMedia(clip, visible));
    const inner = children.get(element)?.child;
    if (inner && (visible || inner.playing)) waits.push(playing && visible ? inner.play(time) : inner.pause(time));
    if (!visible) continue;
    try {
      if (scenes.has(element)) waits.push(scenes.get(element).draw(time));
    } catch (error) {
      problem(`${element.getAttribute('data-three')}${error.line ? `:${error.line}` : ''}: ${error.message}`);
    }
    if (reels.has(element)) waits.push(showReel(reels.get(element), time));
  }
  await Promise.all(waits);
  if (!exact) await window.__overshootKeepUp?.();
}

/** Every sound with its place in time, for the sound track of the video. */
function sounds() {
  return clips.flatMap((clip) => {
    const { element, start, end, from, rate, hidden } = clip;
    if (hidden || element.closest('[data-hidden]')) return [];
    const level = number(element.getAttribute('data-volume')) ?? 1;
    if (children.has(element)) {
      return children.get(element).child.sounds().flatMap((sound) => {
        const begins = start + (sound.start - from) / rate;
        const [first, last] = [Math.max(begins, start), Math.min(begins + sound.duration / rate, end)];
        if (last <= first) return [];
        const cut = first - begins;
        return [{ ...sound, start: first, duration: last - first, from: sound.from + cut * rate * sound.rate, rate: sound.rate * rate, volume: sound.volume * level, fadeIn: Math.max(sound.fadeIn / rate - cut, 0), fadeOut: sound.fadeOut / rate }];
      });
    }
    if (!element.matches(MEDIA) || element.muted || element.hasAttribute('muted') || !inProject(element)) return [];
    const round = element.loop && element.duration > from ? (element.duration - from) / rate : Infinity;
    const times = Math.min(Math.ceil((end - start) / round) || 1, 1000);
    const [fadeIn, fadeOut] = [number(element.getAttribute('data-fade-in')) ?? 0, number(element.getAttribute('data-fade-out')) ?? 0];
    return Array.from({ length: times }, (_, i) => {
      const begins = i ? start + i * round : start;
      return { path: pathOf(element), start: begins, duration: Math.min(end - begins, round), from, rate, volume: level, fadeIn: i ? 0 : fadeIn, fadeOut: i < times - 1 ? 0 : fadeOut };
    });
  });
}

const problems = () => [...window.__overshootProblems.filter((text) => !excused.has(text)), ...clips.flatMap(({ element }) => children.get(element)?.child.problems() ?? [])];

window.__overshoot = {
  exact,
  scale,
  get width() { return width; },
  get height() { return height; },
  get fps() { return fps; },
  get duration() { return duration; },
  get time() { return now; },
  get playing() { return playing; },
  get clips() { return clips; },
  get root() { return root; },
  loudness,
  sounds,
  problems,
  release,
  build,
  adopt,
  wake,
  address,
  atRest,
  naturalLength,
  startOf,
  childOf: (element) => children.get(element)?.child ?? null,
  sceneOf: (element) => scenes.get(element) ?? null,
  /** Shows a moment and stands still. */
  pause(time = now) {
    playing = false;
    sound.rest();
    return seek(time);
  },
  /** Shows a moment on the way to the next. Sound and video run on until `pause`. */
  play(time) {
    playing = true;
    sound.wake();
    return seek(time);
  },
  ready: prepare().catch((error) => problem(error?.message ?? String(error))),
};

if (query.has('stage') && !around) await import('./agent.js');

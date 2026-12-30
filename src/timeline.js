// The timeline: every layer as a bar, in the order they lie on top of each other, with the one in
// front on top. Bars can be moved and cut, and keyframes have rows of their own.

import * as editor from './editor.js';
import { state } from './editor.js';
import * as change from './edits.js';
import { KINDS, partsOf, signOf } from './layers.js';
import { easing, readPreset } from './motion.js';
import * as notes from './notes.js';
import { fileAt, frameOf, onPreview, wavesOf } from './project.js';
import { clock } from './review.js';
import { get } from './source.js';
import * as stage from './stage.js';
import { $, clamp, drag, icon, iconButton, isTyping, make, menu, perFrame, remember, remembered, toast } from './ui.js';

const tracks = $('tracks');
const rows = $('rows');
const scale = $('scale');
/** The column with the names, in pixels. */
const NAMES = 232;
/** Empty room after the end, to make a composition longer. */
const REST = 160;
const REACH = 7;

/** Pixels for one second. */
let zoom = 100;
/** True until somebody zooms by hand. Then the timeline always shows all of it. */
let fitted = true;
/** Layers whose keyframes and parts show, by key, or false for a group that was closed. */
const opened = new Map();
/** Whether every sound has a row, or all of them share one. */
let soundsOpen = remembered('sounds-open', true);
/** What the hand is doing. The rows stay as they are until it lets go. */
let busy = false;
/** Rows are only made when they can be seen, except while a hand may take something far away. */
let whole = false;
let renaming = false;

const keyOf = (layer) => layer.id ?? `#${layer.index}`;
const xOf = (time) => time * zoom;
const laneWidth = () => Math.max(tracks.clientWidth - NAMES, 100);

/* The rows */

export function reset() {
  opened.clear();
  version++;
  made.clear();
  fitted = true;
  tracks.scrollTo(0, 0);
}

/** Shows all of the composition. */
export function fit() {
  fitted = true;
  render();
}

export function render() {
  if (!state.comp || busy || renaming) return;
  if (fitted) zoom = clamp((laneWidth() - 48) / state.comp.duration, 2, 1200);
  const { list } = allRows();
  rows.style.setProperty('--second', `${zoom}px`);
  $('tracks-inside').style.width = `${NAMES + xOf(state.comp.duration) + (fitted ? 48 : REST)}px`;
  $('empty-tracks').hidden = list.length > 0;
  $('end').style.left = `${NAMES + xOf(state.comp.duration)}px`;
  $('loop').ariaPressed = String(state.loop);
  $('snap').ariaPressed = String(snapping);
  $('times-zoom').value = String(Math.log2(zoom));
  showRows();
  drawRuler();
  moveHead();
  bringIntoView();
}

/** Every row there is, and where each one starts. Only worked out again when something changed. */
let known = { comp: null, version: -1, list: [], tops: [0] };
let version = 0;
function allRows() {
  if (known.comp === state.comp && known.version === version) return known;
  const list = visibleRows();
  const tops = [0];
  for (const one of list) tops.push(tops.at(-1) + (one.track ? 24 : 30));
  return (known = { comp: state.comp, version, list, tops });
}

const open = (layer, on) => {
  opened.set(keyOf(layer), on);
  version++;
};

/** The rows that were made, by the number of their element: { one, sign, element, … }. */
const made = new Map();
/** Air above and below what can be seen, so scrolling finds rows that are there already. */
const AROUND = 240;

/** Makes the rows that can be seen, and leaves alone what looks the same as before. */
function showRows() {
  const { list, tops } = allRows();
  const [from, to] = [tracks.scrollTop - 28 - AROUND, tracks.scrollTop + tracks.clientHeight + AROUND];
  let first = whole ? 0 : list.findIndex((_, i) => tops[i + 1] >= from);
  let last = whole ? list.length : list.findIndex((_, i) => tops[i] > to);
  if (first < 0) first = list.length;
  if (last < 0) last = list.length;
  const holding = new Set(state.selected.map((index) => editor.layerOf(index)?.index));
  const used = new Set();
  const shown = list.slice(first, last).map((one) => {
    if (one.sounds) {
      used.add('sounds');
      const holds = !one.open && one.sounds.some(({ index }) => holding.has(index));
      const sign = `${signatureOf(one)} ${holds}`;
      let row = made.get('sounds');
      if (row?.sign === sign) row.one = one;
      else {
        row = { one, sign };
        row.element = soundsRow(row, holds);
        made.set('sounds', row);
      }
      return row;
    }
    const { index } = one.layer;
    const key = one.track ? `${index} ${one.track.property}` : String(index);
    used.add(key);
    const selected = state.selected.includes(index);
    const look = one.track ? one.track.keys.map(({ time }) => isChosen({ index, property: one.track.property, time })) : [selected, !selected && holding.has(index)];
    const sign = `${signatureOf(one)} ${look}`;
    let row = made.get(key);
    if (row?.sign === sign) row.one = one; // the same look, but the text around it may have moved
    else {
      row = { one, sign, strip: row?.strip };
      row.element = one.track ? keyRow(row) : layerRow(row, ...look);
      made.set(key, row);
    }
    return row;
  });
  rows.style.paddingTop = `${tops[first] ?? tops.at(-1)}px`;
  rows.style.paddingBottom = `${tops.at(-1) - (tops[last] ?? tops.at(-1))}px`;
  let next = rows.firstChild;
  for (const { element } of shown) {
    if (element === next) next = next.nextSibling;
    else rows.insertBefore(element, next);
  }
  while (next) {
    const gone = next;
    next = next.nextSibling;
    gone.remove();
  }
  for (const key of made.keys()) if (!used.has(key)) made.delete(key);
  for (const row of shown) if (row.bar) fitBar(row);
}

/** Everything a row shows, apart from what is selected. */
function signatureOf(one) {
  if (one.sign) return one.sign;
  if (one.sounds) return (one.sign = JSON.stringify([one.open, one.sounds.map(({ index, name, start, duration, hidden, locked }) => [index, name, start, duration, hidden, locked])]));
  const { layer, track, depth, more, open } = one;
  const { index, node, kind, name, start, duration, hidden, locked, part, timed } = layer;
  if (track) return (one.sign = JSON.stringify([depth, start, track]));
  const written = ['data-in', 'data-out', 'data-animate'].map((attribute) => get(node, attribute));
  return (one.sign = JSON.stringify([depth, more, open, index, kind, signOf(node, kind), name, start, duration, hidden, locked, part, timed, written, pieceCount(node)]));
}

/** From here on the hand decides where things are, so all of them have to be there. */
function takeHold() {
  whole = true;
  render();
  busy = true;
}

/** The hand moved some rows without anybody knowing how they look now. */
function letGo() {
  busy = whole = false;
  made.clear();
}

let brought = '';
/** A layer that was clicked on the stage may be out of sight here. */
function bringIntoView() {
  const now = state.selected.join();
  if (now === brought) return;
  brought = now;
  const { list, tops } = allRows();
  const chosen = new Set(state.selected.flatMap((index) => [index, editor.layerOf(index)?.index]));
  const at = list.findIndex(({ layer, track, sounds, open }) => (sounds ? !open && sounds.some(({ index }) => chosen.has(index)) : !track && chosen.has(layer.index)));
  if (at < 0) return;
  const [top, bottom] = [rows.offsetTop + tops[at] - tracks.scrollTop, rows.offsetTop + tops[at + 1] - tracks.scrollTop];
  if (top < 28) tracks.scrollTop += top - 28;
  else if (bottom > tracks.clientHeight) tracks.scrollTop += bottom - tracks.clientHeight + 4;
}

const hasTimedInside = (layer) => state.comp.layers.some((other) => other.inside === layer.index);
const isOpen = (layer) => opened.get(keyOf(layer)) ?? (layer.kind === 'group' && hasTimedInside(layer));

/** Every row that shows now, from top to bottom: layers, parts of groups, and keyframes. */
function visibleRows() {
  const list = [];
  const insides = Map.groupBy ? Map.groupBy(state.comp.layers, ({ inside }) => inside) : new Map();
  if (!Map.groupBy) for (const layer of state.comp.layers) insides.set(layer.inside, [...(insides.get(layer.inside) ?? []), layer]);
  const add = (layer, depth) => {
    const moves = editor.tracksOf(layer.index);
    const inside = layer.part ? [] : (insides.get(layer.index) ?? []);
    const parts = partsOf(state.doc, layer);
    const shows = isOpen(layer);
    list.push({ layer, depth, more: moves.length + inside.length + parts.length > 0, open: shows });
    if (!shows) return;
    for (const track of moves) list.push({ layer, track, depth: depth + 1 });
    for (const one of [...inside, ...parts].sort((a, b) => b.index - a.index)) add(one, depth + 1);
  };
  // Sound is always last. More than one of them can be closed together.
  const top = insides.get(null) ?? [];
  const sounds = top.filter(({ kind }) => kind === 'audio');
  const together = sounds.length > 1;
  for (const layer of top) if (!together || layer.kind !== 'audio') add(layer, 0);
  if (together) {
    list.push({ sounds, open: soundsOpen });
    if (soundsOpen) for (const layer of sounds) add(layer, 1);
  }
  return list;
}

export function toggleKeys() {
  const layers = editor.selectedLayers();
  const some = layers.some((layer) => !isOpen(layer));
  for (const layer of layers) open(layer, some);
  render();
}
export const showKeys = (index) => {
  const layer = editor.layerOf(index);
  if (layer) open(layer, true);
};

/** Where a moment is, also after the next zoom. */
const placeOf = (seconds) => `calc(var(--second) * ${seconds})`;

function layerRow(held, selected, holds) {
  const { layer, depth, more, open: shows } = held.one;
  const { index, kind, name, hidden, locked, part } = layer;
  const twist = make('button', { type: 'button', className: `twist${shows ? ' open' : ''}`, title: shows ? 'Close' : 'Show what is in it, and its keyframes', disabled: !more, onclick: () => (open(held.one.layer, !shows), render()) }, more ? icon('right', 12) : '');
  const label = make('span', { className: 'label', title: `${KINDS[kind]}: ${name}` }, name);
  const eye = iconButton(hidden ? 'hidden' : 'eye', hidden ? 'Show' : 'Hide', () => editor.toggle([index], 'data-hidden'), { className: hidden ? 'icon on' : 'icon' });
  const lock = iconButton(locked ? 'lock' : 'unlock', locked ? 'Unlock' : 'Lock, so it can’t be changed by accident', () => editor.toggle([index], 'data-locked'), { className: locked ? 'icon on' : 'icon' });
  const title = make('div', { className: 'name' }, twist, icon(signOf(layer.node, kind), 14), label, lock, eye);
  title.style.setProperty('--depth', depth);
  title.addEventListener('pointerdown', (down) => grabName(down, held.one.layer));
  title.addEventListener('dblclick', (event) => !event.target.closest('button') && rename(label, held.one.layer));
  const lane = make('div', { className: 'lane' });
  lane.append(part ? partBar(layer) : bar(held));
  const row = make('div', { className: `row${selected ? ' selected' : ''}${holds ? ' holds' : ''}${hidden ? ' off' : ''}${part ? ' part' : ''}` }, title, lane);
  Object.assign(row.dataset, { index, kind });
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!state.selected.includes(index)) editor.select([index]);
    menu({ x: event.clientX, y: event.clientY }, editor.layerMenu());
  });
  return row;
}

/** The row above all sounds. When it is closed it shows where each of them is. */
function soundsRow(held, holds) {
  const { sounds, open: shows } = held.one;
  const flip = () => {
    soundsOpen = !shows;
    remember('sounds-open', soundsOpen);
    version++;
    render();
  };
  const all = () => held.one.sounds.map(({ index }) => index);
  const [hidden, locked] = ['hidden', 'locked'].map((what) => sounds.every((layer) => layer[what]));
  const twist = make('button', { type: 'button', className: `twist${shows ? ' open' : ''}`, title: shows ? 'Put all sounds in one row' : 'Show every sound' }, icon('right', 12));
  const eye = iconButton(hidden ? 'hidden' : 'eye', hidden ? 'Turn all sounds on' : 'Turn all sounds off', () => editor.toggle(all(), 'data-hidden'), { className: hidden ? 'icon on' : 'icon' });
  const lock = iconButton(locked ? 'lock' : 'unlock', locked ? 'Unlock all sounds' : 'Lock all sounds', () => editor.toggle(all(), 'data-locked'), { className: locked ? 'icon on' : 'icon' });
  const title = make('div', { className: 'name', onclick: (event) => !event.target.closest('.icon') && flip() }, twist, icon('audio', 14), make('span', { className: 'label' }, `Audio (${sounds.length})`), lock, eye);
  const lane = make('div', { className: 'lane' });
  if (!shows) {
    for (const { index, name, start, duration } of sounds) {
      const element = make('div', { className: 'bar whole mini', title: name, onclick: (event) => editor.select([index], { add: event.shiftKey }) });
      Object.assign(element.style, { left: placeOf(start), width: `max(${placeOf(duration)}, 3px)` });
      lane.append(element);
    }
  }
  const row = make('div', { className: `row sounds${holds ? ' holds' : ''}${hidden ? ' off' : ''}` }, title, lane);
  row.dataset.kind = 'audio';
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    menu({ x: event.clientX, y: event.clientY }, [
      { label: shows ? 'Put all sounds in one row' : 'Show every sound', act: flip },
      { label: 'Select all sounds', act: () => editor.select(all()) },
    ]);
  });
  return row;
}

function partBar({ index, start, duration }) {
  const element = make('div', { className: 'bar whole', onclick: (event) => editor.select([index], { add: event.shiftKey }) });
  Object.assign(element.style, { left: placeOf(start), width: `max(${placeOf(duration)}, 3px)` });
  return element;
}

function bar(held) {
  const { layer, open: shows } = held.one;
  const { index, node, kind, name, start, duration, timed } = layer;
  const element = make('div', { className: `bar ${kind}${timed ? '' : ' whole'}` });
  Object.assign(element.style, { left: placeOf(start), width: `max(${placeOf(duration)}, 3px)` });
  element.dataset.index = index;
  held.bar = element;
  // The strip of the bar before this one, until there is a better one.
  if (held.strip) element.append(held.strip.canvas);
  held.words = make('span', { className: 'words' }, name);
  element.append(held.words);
  const pieces = pieceCount(node);
  const { in: arriving, out: leaving } = change.ramps(node, 1);
  if (arriving) element.append(ramp('arriving', arriving + pieces.in));
  if (leaving) element.append(ramp('leaving', leaving + pieces.out));
  if (!shows) {
    for (const time of new Set(editor.tracksOf(index).flatMap(({ keys }) => keys.map((key) => key.time)))) {
      const dot = make('i', { className: 'dot-key' });
      dot.style.left = placeOf(time);
      element.append(dot);
    }
  }
  element.addEventListener('pointerdown', (down) => grabBar(down, held.one.layer));
  element.addEventListener('dblclick', () => {
    if (kind === 'comp') editor.enterPrecomp(index);
    else if (kind === 'text') void stage.startWriting(index);
    else editor.go(start);
  });
  return element;
}

/** What depends on how wide a bar is on the screen. */
function fitBar(held) {
  const { layer } = held.one;
  const width = Math.max(xOf(layer.duration), 3);
  held.words.style.display = width > 34 ? '' : 'none';
  if (layer.kind === 'video' || layer.kind === 'audio') fitStrip(held, width);
}

/** Words and letters come one after another, which makes a motion longer than one of them. */
function pieceCount(node) {
  const extra = (name, leaving) => {
    const preset = readPreset(get(node, name), leaving);
    if (!preset?.by) return 0;
    const words = change.wordsOf(state.doc, node);
    return preset.gap * ({ word: words, letter: words * 5, line: 1 }[preset.by] - 1);
  };
  return { in: extra('data-in', false), out: extra('data-out', true) };
}

function ramp(side, seconds) {
  const element = make('i', { className: `ramp ${side}` });
  element.style.width = `min(${placeOf(seconds)}, 100%)`;
  return element;
}

const LABELS = { x: 'X', y: 'Y', scale: 'Scale', 'scale-x': 'Scale X', 'scale-y': 'Scale Y', rotate: 'Rotation', opacity: 'Opacity', blur: 'Blur', color: 'Colour', 'background-color': 'Fill' };
export const labelOf = (property) => LABELS[property] ?? property.replace(/^--/, '').replace(/-/g, ' ').replace(/^./, (letter) => letter.toUpperCase());

function keyRow(held) {
  const { layer, track, depth } = held.one;
  const { index, start } = layer;
  const jump = (direction) => {
    const moments = track.keys.map((key) => editor.toFrame(start + key.time));
    const next = direction > 0 ? moments.find((moment) => moment > state.time + 0.001) : moments.filter((moment) => moment < state.time - 0.001).at(-1);
    if (next !== undefined) editor.go(next);
  };
  const title = make(
    'div',
    { className: 'name track' },
    make('span', { className: 'label', onclick: () => editor.select([index], { keys: track.keys.map(({ time }) => ({ index, property: track.property, time })) }) }, labelOf(track.property)),
    iconButton('before', 'To the keyframe before', () => jump(-1)),
    iconButton('right', 'To the next keyframe', () => jump(1)),
  );
  title.style.setProperty('--depth', depth);
  const lane = make('div', { className: 'lane' });
  const first = track.keys[0].time;
  const line = make('i', { className: 'between' });
  Object.assign(line.style, { left: placeOf(start + first), width: placeOf(track.keys.at(-1).time - first) });
  lane.append(line);
  for (const key of track.keys) {
    const chosen = isChosen({ index, property: track.property, time: key.time });
    const dot = make('button', { type: 'button', className: `key${chosen ? ' selected' : ''}${key.ease === 'hold' ? ' hold' : ''}`, title: `${clock(start + key.time)}: ${key.value}${key.ease ? `, ${key.ease}` : ''}` });
    dot.style.left = placeOf(start + key.time);
    dot.dataset.at = start + key.time;
    dot.addEventListener('pointerdown', (down) => grabKey(down, { layer: held.one.layer, property: track.property, time: key.time }));
    dot.addEventListener('dblclick', () => editor.go(start + key.time));
    dot.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isChosen({ index, property: track.property, time: key.time })) editor.select([index], { keys: [{ index, property: track.property, time: key.time }] });
      menu({ x: event.clientX, y: event.clientY }, keyMenu(key));
    });
    lane.append(dot);
  }
  return make('div', { className: 'row keys' }, title, lane);
}

const isChosen = ({ index, property, time }) => state.keys.some((key) => key.index === index && key.property === property && Math.abs(key.time - time) < 0.0015);

/** How to arrive at a keyframe, in words. */
export const EASES = [
  ['ease-in-out', 'Smooth'],
  ['linear', 'Straight'],
  ['cubic-out', 'Slow down'],
  ['cubic-in', 'Speed up'],
  ['expo-out', 'Fast, then slow'],
  ['back-out', 'Overshoot'],
  ['elastic-out', 'Elastic'],
  ['bounce-out', 'Bounce'],
  ['hold', 'Jump'],
];

const keyMenu = (key) => [
  ...EASES.map(([ease, label]) => ({ label, on: easing(key.ease ?? 'ease-in-out') === easing(ease), act: () => editor.changeKeys((one) => ({ ...one, ease: ease === 'ease-in-out' ? null : ease })) })),
  null,
  { label: 'Delete', keys: '⌫', danger: true, act: () => editor.changeKeys(() => null) },
];

/* What is in a file: pictures of a video, and how loud a sound is */

/** By what is in them: { key, canvas, held, done }. `held` is the row that waits for it. */
const strips = new Map();
/** All strips together take no more memory than this. */
const MOST = 60e6;
/** Keeps a strip out of the memory of the graphics card, which the video needs. It is also drawn with
    the rest of the timeline then, and not as a layer of its own. */
const OWN = { willReadFrequently: true };

/** Gets a bar the strip for its width. While somebody zooms the old one is stretched, and a new one
    only comes when that is over. */
function fitStrip(held, width) {
  const { node, duration } = held.one.layer;
  const file = fileAt(decodeURI((get(node, 'src') ?? '').replace(/^\.?\//, '')));
  if (!file || width < 8) {
    held.strip?.canvas.remove();
    held.strip = held.wants = null;
    return;
  }
  const [from, rate] = [change.playsFrom(node), change.rateOf(node)];
  const key = [keyOf(held.one.layer), file.path, file.modified, Math.round(width), from, rate, duration].join('|');
  if (held.wants === key || (!held.wants && held.strip?.key === key)) return;
  held.wants = key;
  clearTimeout(held.timer);
  const put = (strip) => {
    if (held.strip !== strip) held.strip?.canvas.remove();
    held.strip = strip;
    held.bar.prepend(strip.canvas);
  };
  const fetchIt = () => {
    // A row that is gone, or that wants another one by now.
    if (held.wants !== key) return;
    if (!held.bar.isConnected) return void (held.wants = null);
    const strip = stripOf(key, held, file, width, from, rate, duration);
    if (!held.strip) put(strip);
    strip.done.then((whole) => {
      if (held.wants !== key) return;
      held.wants = null;
      if (whole) put(strip);
    });
  };
  if (held.strip) held.timer = setTimeout(fetchIt, 250);
  else fetchIt();
}

function stripOf(key, held, file, width, from, rate, duration) {
  let strip = strips.get(key);
  if (strip) {
    strip.held = held;
    return strip;
  }
  const canvas = make('canvas', { className: 'strip', width: Math.min(Math.round(width), 6000) * 2, height: 52 });
  strip = { key, canvas, held };
  strips.set(key, strip);
  let size = 0;
  for (const [old, { canvas }] of [...strips].reverse()) if ((size += canvas.width * canvas.height * 4) > MOST && old !== key) strips.delete(old);
  const wanted = () => strip.held.wants === key && strip.held.bar.isConnected;
  const paint = held.one.layer.kind === 'audio' ? paintWaves : paintFrames;
  strip.done = paint(canvas, file, from, rate, duration, wanted).catch(() => false);
  strip.done.then((whole) => {
    if (whole) return;
    strip.key = null; // half a strip is not the one that was asked for
    if (strips.get(key) === strip) strips.delete(key);
  });
  return strip;
}

// Until now the pictures were only near their moment.
onPreview((_, inside) => {
  if (!inside) return;
  for (const [key, strip] of strips) {
    if (!key.includes(`|${inside}|`)) continue;
    strips.delete(key);
    strip.key = strip.held.wants = null;
  }
  render();
});

async function paintWaves(canvas, file, from, rate, duration) {
  const peaks = await wavesOf(file);
  const context = canvas.getContext('2d', OWN);
  context.fillStyle = 'rgb(255 255 255 / 0.4)';
  const middle = canvas.height / 2;
  // The loudest moment of the file fills the bar, so the words of a quiet voice can be seen too.
  const loudest = peaks.reduce((most, peak) => Math.max(most, peak), 24);
  for (let x = 0; x < canvas.width; x += 3) {
    const [first, last] = [x, x + 3].map((at) => (from + (at / canvas.width) * duration * rate) * 50);
    let peak = 0;
    for (let i = Math.floor(first); i <= last; i++) peak = Math.max(peak, peaks[i] ?? 0);
    const height = Math.max((peak / loudest) ** 0.8 * canvas.height * 0.86, 1);
    context.fillRect(x, middle - height / 2, 2, height);
  }
  return true;
}

/** Frames at whole steps of time, so another zoom finds most of them again. False when nobody was
    looking any more halfway. */
async function paintFrames(canvas, file, from, rate, duration, wanted) {
  const context = canvas.getContext('2d', OWN);
  const perSecond = canvas.width / (duration * rate);
  const step = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512].find((seconds) => seconds * perSecond >= 92) ?? 1024;
  for (let time = Math.floor(from / step) * step; time < from + duration * rate; time += step) {
    const picture = await frameOf(file, time, 120).catch(() => null);
    if (!wanted()) return false;
    if (!picture) continue;
    const [x, w] = [(time - from) * perSecond, step * perSecond];
    const size = Math.max(w / picture.width, canvas.height / picture.height);
    const [sw, sh] = [w / size, canvas.height / size];
    context.drawImage(picture, (picture.width - sw) / 2, (picture.height - sh) / 2, sw, sh, x, 0, w, canvas.height);
  }
  return true;
}

/* The ruler */

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

function drawRuler() {
  const { comp, range } = state;
  const width = laneWidth();
  const dots = devicePixelRatio;
  const context = scale.getContext('2d');
  // Another size means new memory, so only when it is needed.
  if (scale.width !== Math.floor(width * dots) || scale.height !== Math.floor(28 * dots)) {
    Object.assign(scale, { width: width * dots, height: 28 * dots });
    scale.style.width = `${width}px`;
  }
  context.setTransform(dots, 0, 0, dots, 0, 0);
  context.clearRect(0, 0, width + 1, 28);
  const left = tracks.scrollLeft;
  const place = (time) => xOf(time) - left;

  const [from, to] = range ?? [0, comp.duration];
  context.fillStyle = range ? 'rgb(110 168 255 / 0.3)' : 'rgb(255 255 255 / 0.07)';
  context.fillRect(place(from), 0, xOf(to - from), 28);

  // Steps of whole frames when there is room for them, and of seconds otherwise.
  const { fps } = comp;
  const frames = [1, 2, 5, 10].map((count) => count / fps).filter((step) => step < 0.9);
  const step = [...frames, ...STEPS].find((seconds) => seconds * zoom >= 64) ?? 7200;
  const small = [step / 10, step / 5, step / 4, step / 2].find((part) => part * zoom >= 7 && part * fps >= 0.99) ?? step;
  context.fillStyle = '#8a8a8a';
  context.font = '10.5px system-ui';
  context.textBaseline = 'middle';
  const last = (left + width) / zoom;
  for (let i = Math.floor(left / zoom / small); i * small <= last; i++) {
    const time = i * small;
    const whole = Math.abs(time / step - Math.round(time / step)) < 0.001;
    context.fillStyle = time > comp.duration + 0.0001 ? '#4a4a4a' : whole ? '#8a8a8a' : '#555';
    context.fillRect(Math.round(place(time)), whole ? 14 : 21, 1, whole ? 14 : 7);
    if (whole) context.fillText(label(time, step), place(time) + 8, 10);
  }
  notes.drawDots($('ruler-dots'), place, width);
}

/** "1:05" for whole seconds, and "1:05.12" with frames when the steps are smaller. */
function label(time, step) {
  const whole = Math.floor(time + 0.0005);
  const text = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  return step >= 1 ? text : `${text}.${String(Math.round((time - whole) * state.comp.fps)).padStart(2, '0')}`;
}

/** Puts the playhead where the time is. */
export function moveHead(following = false) {
  if (!state.comp) return;
  // Everything is measured first. Measuring after a change makes the browser lay it all out again.
  const x = xOf(state.time);
  const seen = x - tracks.scrollLeft;
  const away = following && (seen > laneWidth() - 12 || seen < 0);
  // Both on the same whole pixel of the screen, so the handle and the line are one piece.
  const at = Math.round(seen * devicePixelRatio) / devicePixelRatio;
  $('head').style.transform = `translateX(${NAMES + tracks.scrollLeft + at}px)`;
  $('knob').style.transform = `translateX(${at}px)`;
  const [time, frame] = [clock(state.time), `frame ${editor.frameNumber()}`];
  if ($('now').value !== time && document.activeElement !== $('now')) $('now').value = time;
  if ($('now-frame').textContent !== frame) $('now-frame').textContent = frame;
  if (away) tracks.scrollLeft = x - 24;
}

let scrolled = 0;
tracks.addEventListener('scroll', () => {
  if (!state.comp) return;
  if (!busy && !renaming) showRows();
  // Up and down, the ruler stays as it is.
  if (tracks.scrollLeft === scrolled) return;
  scrolled = tracks.scrollLeft;
  drawRuler();
  moveHead();
});
new ResizeObserver(() => requestAnimationFrame(render)).observe(tracks);

/** The time at a place on the screen, also outside of the composition. */
const timeAt = ({ clientX }) => (clientX - tracks.getBoundingClientRect().left - NAMES + tracks.scrollLeft) / zoom;

/** Where something from the library would land: { time }, or null when the mouse is elsewhere. */
export function dropAt(event) {
  const box = tracks.getBoundingClientRect();
  const inside = event.clientX > box.left && event.clientX < box.right && event.clientY > box.top && event.clientY < box.bottom;
  return inside ? { time: clamp(editor.toFrame(timeAt(event)), 0, editor.lastMoment()) } : null;
}

$('ruler-lane').addEventListener('pointerdown', (down) => {
  if (down.button !== 0 || !state.comp || down.target.closest('.dot')) return;
  document.activeElement?.blur?.();
  editor.go(timeAt(down));
  drag(down, { slip: 0, move: (event) => editor.go(snap(timeAt(event), [], event.metaKey)) });
});
$('ruler-lane').addEventListener('contextmenu', (event) => {
  event.preventDefault();
  menu({ x: event.clientX, y: event.clientY }, rangeMenu());
});

const rangeMenu = () => [
  { label: 'Play from here', keys: 'B', act: () => editor.markRange('in') },
  { label: 'Play until here', keys: 'N', act: () => editor.markRange('out') },
  { label: 'Play all of it', off: !state.range, act: () => ((state.range = null), render()) },
  null,
  { label: 'End the composition here', act: () => editor.setLength(state.time + editor.frameLength()) },
  { label: 'End with the last layer', act: () => editor.setLength(Math.max(...state.comp.layers.filter(({ timed }) => timed).map(({ start, duration }) => start + duration), editor.frameLength())) },
];

/** The end of the composition, to pull further away or closer. */
$('end').addEventListener('pointerdown', (down) => {
  if (down.button !== 0) return;
  down.stopPropagation();
  const before = state.comp.duration;
  let length = before;
  drag(down, {
    start: () => (busy = true),
    move(event, dx) {
      length = Math.max(snap(before + dx / zoom, [], event.metaKey), editor.frameLength());
      $('end').style.left = `${NAMES + xOf(length)}px`;
      hint(event, `${clock(length)} long`);
    },
    stop(_, dragged) {
      busy = false;
      hint(null);
      if (dragged) editor.setLength(length);
      render();
    },
  });
});

/* Moments to jump to */

let snapping = remembered('snap', true);
let line = null;

/** The nearest of the edges of other layers, the playhead and the ends of the composition, or
    otherwise the nearest frame. */
function snap(time, except = [], off = false) {
  line = null;
  const usual = editor.toFrame(time);
  if (!snapping || off) return usual;
  const moments = [0, state.comp.duration, ...(state.range ?? [])];
  if (!except.includes('head')) moments.push(state.time);
  for (const layer of state.comp.layers) if (!except.includes(layer.index)) moments.push(layer.start, layer.start + layer.duration);
  const near = moments.filter((moment) => Math.abs(moment - time) * zoom <= REACH).sort((a, b) => Math.abs(a - time) - Math.abs(b - time))[0];
  if (near === undefined) return usual;
  line = near;
  return near;
}

function showLine() {
  $('snap-line').hidden = line === null;
  if (line !== null) $('snap-line').style.left = `${NAMES + xOf(line)}px`;
}

/** A small text next to the mouse, with the new time. */
function hint(event, text) {
  const box = $('hint');
  box.hidden = !event;
  if (!event) return void ($('snap-line').hidden = true);
  box.textContent = text;
  box.style.left = `${Math.min(event.clientX + 14, innerWidth - box.offsetWidth - 8)}px`;
  box.style.top = `${event.clientY - 34}px`;
}

/* Hands on the bars */

const barOf = (index) => rows.querySelector(`.bar[data-index="${index}"]`);

function grabBar(down, layer) {
  if (down.button !== 0) return;
  down.stopPropagation();
  document.activeElement?.blur?.();
  const box = down.currentTarget.getBoundingClientRect();
  const edge = Math.min(8, box.width / 4);
  const side = layer.locked ? null : down.clientX < box.left + edge ? 'start' : down.clientX > box.right - edge ? 'end' : null;
  const was = state.selected.includes(layer.index);
  const more = down.shiftKey || down.metaKey;
  const work = side ? trimming(layer, side) : moving(layer);
  drag(down, {
    start() {
      if (!was) editor.select([layer.index], { add: more });
      takeHold();
      work.start();
    },
    move(event, dx) {
      work.move(event, dx / zoom);
      showLine();
    },
    stop(_, dragged) {
      hint(null);
      if (dragged) {
        letGo();
        work.stop();
        render();
      } else if (!was || more) editor.select([layer.index], { add: more });
      else if (state.selected.length > 1 || state.keys.length) editor.select([layer.index]);
    },
  });
}

function moving(layer) {
  let layers = [];
  let by = 0;
  return {
    start: () => (layers = editor.selectedLayers().filter((one) => !one.locked)),
    move(event, wish) {
      if (!layers.length) return;
      const except = layers.map(({ index }) => index);
      const first = Math.min(...layers.map(({ start }) => start));
      const wanted = Math.max(wish, -first);
      // Either end of the bar under the hand can jump to something.
      const [begin, end] = [layer.start + wanted, layer.start + layer.duration + wanted];
      const [atStart, startLine] = [snap(begin, except, event.metaKey), line];
      const [atEnd, endLine] = [snap(end, except, event.metaKey), line];
      const useEnd = endLine !== null && (startLine === null || Math.abs(atEnd - end) < Math.abs(atStart - begin));
      line = useEnd ? endLine : startLine;
      by = Math.max(useEnd ? atEnd - layer.start - layer.duration : atStart - layer.start, -first);
      for (const one of layers) barOf(one.index)?.style.setProperty('left', `${xOf(one.start + by)}px`);
      hint(event, `${clock(layer.start + by)}${by ? `  (${by > 0 ? '+' : '−'}${Math.abs(by).toFixed(2)}s)` : ''}`);
    },
    stop: () => by && editor.moveLayers(layers, by),
  };
}

function trimming(layer, side) {
  const end = layer.start + layer.duration;
  const natural = state.lengths[layer.index];
  let moment = null;
  return {
    start() {},
    move(event, by) {
      const wish = (side === 'start' ? layer.start : end) + by;
      moment = snap(wish, [layer.index], event.metaKey);
      // Where the file itself ends is worth stopping at.
      if (side === 'end' && natural !== undefined && Math.abs(layer.start + natural - wish) * zoom <= REACH) line = moment = layer.start + natural;
      moment = side === 'start' ? clamp(moment, change.earliest(layer), end - editor.frameLength()) : Math.max(moment, layer.start + editor.frameLength());
      const [from, to] = side === 'start' ? [moment, end] : [layer.start, moment];
      const bar = barOf(layer.index);
      if (bar) Object.assign(bar.style, { left: `${xOf(from)}px`, width: `${xOf(to - from)}px` });
      hint(event, `${clock(to - from)} long`);
    },
    stop() {
      const now = editor.layerAt(layer.index);
      if (moment !== null && now) editor.edit(side === 'start' ? change.trimStart(state.doc, now, moment) : change.trimEnd(state.doc, now, moment));
    },
  };
}

/* Hands on the keyframes */

function grabKey(down, { layer, property, time }) {
  if (down.button !== 0) return;
  down.stopPropagation();
  document.activeElement?.blur?.();
  const { index } = layer;
  const key = { index, property, time };
  const was = isChosen(key);
  const more = down.shiftKey || down.metaKey;
  if (!was) editor.select(more ? [...new Set([...state.selected, index])] : [index], { keys: more ? [...state.keys, key] : [key] });
  let by = 0;
  let dots = [];
  drag(down, {
    start() {
      takeHold();
      dots = [...rows.querySelectorAll('.key.selected')].map((dot) => ({ dot, left: xOf(Number(dot.dataset.at)) }));
    },
    move(event, dx) {
      const first = Math.min(...state.keys.map((one) => one.time));
      by = Math.max(snap(layer.start + time + dx / zoom, [], event.metaKey) - layer.start - time, -first);
      for (const { dot, left } of dots) dot.style.left = `${left + xOf(by)}px`;
      showLine();
      hint(event, clock(layer.start + time + by));
    },
    stop(_, dragged) {
      hint(null);
      if (dragged) {
        letGo();
        if (by) editor.changeKeys((one) => ({ ...one, time: one.time + by }));
        render();
      } else if (was && more) editor.select(state.selected, { keys: state.keys.filter((one) => !(one.index === index && one.property === property && Math.abs(one.time - time) < 0.0015)) });
      else if (was && state.keys.length > 1) editor.select([index], { keys: [key] });
    },
  });
}

/* Hands on the names: another order, and another name */

function grabName(down, layer) {
  if (down.button !== 0 || down.target.closest('button, input')) return;
  const more = down.shiftKey || down.metaKey;
  const { index } = layer;
  let place = null;
  const mark = $('order-line');
  drag(down, {
    start() {
      if (!state.selected.includes(index)) editor.select([index]);
      takeHold();
    },
    move(event) {
      place = null;
      mark.hidden = true;
      for (const row of rows.querySelectorAll('.row[data-index]')) {
        const other = editor.node(Number(row.dataset.index));
        const box = row.getBoundingClientRect();
        if (!other || other === layer.node || other.parent !== layer.node.parent || event.clientY < box.top || event.clientY > box.bottom) continue;
        const inFront = event.clientY < box.top + box.height / 2;
        place = { other, inFront };
        mark.hidden = false;
        mark.style.top = `${(inFront ? box.top : box.bottom) - tracks.getBoundingClientRect().top + tracks.scrollTop - 1}px`;
      }
    },
    stop(_, dragged) {
      if (dragged) letGo();
      mark.hidden = true;
      if (!dragged) return editor.select([index], { add: more });
      if (!place) return render();
      const text = change.reorder(state.doc, editor.node(index), place.other, place.inFront);
      editor.write(text, layer.id ? { select: [layer.id] } : {});
      render();
    },
  });
}

function rename(label, layer) {
  const input = make('input', { value: layer.name, className: 'rename' });
  whole = true; // it stays while somebody scrolls away from it
  render();
  renaming = true;
  let given = true;
  input.addEventListener('keydown', (key) => {
    if (key.isComposing) return;
    if (key.key === 'Escape') given = false;
    if (key.key === 'Enter' || key.key === 'Escape') input.blur();
    key.stopPropagation();
  });
  input.onblur = () => {
    renaming = false;
    letGo();
    if (given && input.value.trim() !== layer.name) editor.rename(layer.index, input.value);
    render();
  };
  label.replaceWith(input);
  input.focus();
  input.select();
  if (document.activeElement !== input) input.onblur(); // it can't be typed in, so nobody would ever end it
}

tracks.addEventListener('pointerdown', (down) => {
  if (down.button === 0 && down.target.closest('.lane, #rows, #tracks-inside') && !down.target.closest('.bar, .key, .name, #ruler, #end')) editor.select([]);
});

// A click here ends what somebody was typing. By itself it would not, because nothing here can be
// selected, and until then the rows stand still and the space bar types a space.
$('times').addEventListener(
  'pointerdown',
  ({ target }) => {
    const typing = document.activeElement;
    if (isTyping(typing) && !typing.contains(target)) typing.blur();
  },
  { capture: true },
);

/* Zooming */

/** Shows more or less time, while one moment stays where it is on the screen. */
function zoomTo(next, moment = state.time) {
  if (!state.comp) return;
  const before = xOf(moment) - tracks.scrollLeft;
  const keep = before >= 0 && before <= laneWidth() ? before : laneWidth() / 2;
  zoom = clamp(next, 1, Math.max(state.comp.fps * 40, 200));
  fitted = false;
  render();
  tracks.scrollLeft = xOf(moment) - keep;
}

/** A trackpad tells more often than the screen can show. */
let wished = null;
const zoomSoon = perFrame((next, moment) => {
  wished = null;
  zoomTo(next, moment);
});
tracks.addEventListener(
  'wheel',
  (event) => {
    if (!event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    wished = (wished ?? zoom) * Math.exp(-event.deltaY * 0.006);
    zoomSoon(wished, timeAt(event));
  },
  { passive: false },
);
let pinched = 1;
tracks.addEventListener('gesturestart', (event) => {
  event.preventDefault();
  pinched = zoom;
});
tracks.addEventListener('gesturechange', (event) => {
  event.preventDefault();
  zoomSoon(pinched * event.scale, timeAt(event));
});

/* The buttons above the timeline */

$('times-play').onclick = () => editor.togglePlay();
$('times-back').onclick = () => editor.stepFrames(-1);
$('times-next').onclick = () => editor.stepFrames(1);
$('loop').onclick = () => editor.setLoop(!state.loop);
$('snap').onclick = () => {
  snapping = !snapping;
  remember('snap', snapping);
  render();
};
$('split').onclick = () => editor.splitSelected();
$('precomp').onclick = () => editor.precomposeSelected().catch(toast);
$('times-fit').onclick = fit;
$('times-zoom').oninput = () => zoomTo(2 ** Number($('times-zoom').value));

const now = $('now');
now.onfocus = () => now.select();
now.onkeydown = (key) => {
  key.stopPropagation();
  if (key.key === 'Escape') now.value = clock(state.time);
  if (key.key === 'Enter' || key.key === 'Escape') now.blur();
};
now.onblur = () => {
  const time = readTime(now.value);
  if (time !== null && now.value !== clock(state.time)) editor.go(time);
  moveHead();
};

/** "4.5", "1:04.5" and "120f" are all times. */
export function readTime(text) {
  const frames = /^\s*(\d+)\s*f(rames?)?\s*$/i.exec(text);
  if (frames) return Number(frames[1]) / state.comp.fps;
  const parts = text.trim().replace(',', '.').split(':').map(Number);
  return parts.length && parts.every(Number.isFinite) ? parts.reduce((sum, part) => sum * 60 + part, 0) : null;
}

/** The edge above the timeline makes it taller. */
let tall = 270;
const setHeight = (height) => {
  tall = height;
  document.body.style.setProperty('--times', `${clamp(height, 130, Math.max(innerHeight - 320, 130))}px`);
};
setHeight(remembered('times', 270));
// What fits in the full screen may not fit in a window.
addEventListener('resize', () => setHeight(tall));
$('times-edge').addEventListener('pointerdown', (down) => {
  const before = $('times').offsetHeight;
  drag(down, {
    slip: 0,
    move: (_, __, dy) => setHeight(before - dy),
    stop: () => remember('times', $('times').offsetHeight),
  });
});
$('times-edge').addEventListener('dblclick', () => (setHeight(270), remember('times', 270)));

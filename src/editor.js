// The editor: one composition, with its layers in time. This file keeps the text, the selection and
// the history. The stage, the timeline and the inspector show what is in `state`, and call the
// functions here when the person does something.

import * as change from './edits.js';
import { kindOf, readComposition, rootOf } from './layers.js';
import { check } from './check.js';
import { readAnimate, valueAt } from './motion.js';
import { address, Page } from './page.js';
import { briefing, composition, fileName, slug } from './setup.js';
import { fileAt, frameOf, holdPictures, nameOf, onPreview, project, template } from './project.js';
import { SharedText } from './shared.js';
import { apply, follow, get, has, lineOf, outer, parse, setAttributes, setInner, setStyles } from './source.js';
import { $, askName, clamp, invoke, isTyping, remember, remembered, toast } from './ui.js';
import * as inspector from './inspector.js';
import * as notes from './notes.js';
import * as stage from './stage.js';
import * as timeline from './timeline.js';

export const state = {
  /** The composition that is open, by its path in the project. */
  path: null,
  doc: null,
  comp: null,
  /** How long files play that do not say it themselves, by the number of their element. */
  lengths: {},
  /** What went wrong in the page, and what is wrong in the text: { line, level, text }. */
  problems: [],
  mistakes: [],
  time: 0,
  playing: false,
  loop: remembered('loop', false),
  /** The part that plays and can be rendered by itself: [from, to], or null for all of it. */
  range: null,
  /** The numbers of the elements that are selected. */
  selected: [],
  /** The keyframes that are selected: { index, property, time }. */
  keys: [],
  /** The compositions that were opened on the way to this one. */
  trail: [],
};

export const page = new Page($('paper'));

/* Looking things up */

export const node = (index) => state.doc.nodes[index];
export const selectedNodes = () => state.selected.map(node);
export const layerAt = (index) => state.comp.layers.find((layer) => layer.index === index) ?? null;

/** The layer an element is in, or is itself. */
export function layerOf(index) {
  for (let one = node(index); one; one = one.parent) {
    const layer = layerAt(one.index);
    if (layer) return layer;
  }
  return null;
}
/** Every layer with something selected in it, each one once. */
export const selectedLayers = () => [...new Set(state.selected.map(layerOf).filter(Boolean))];
export const frameLength = () => 1 / state.comp.fps;
export const frameNumber = (time = state.time) => Math.round(time * state.comp.fps);
export const toFrame = (time) => Math.round(time * state.comp.fps) / state.comp.fps;
export const lastMoment = () => Math.max(state.comp.duration - frameLength(), 0);
/** How far into its layer an element is now. Keyframes count from there. */
export const ownTime = (index) => state.time - (layerOf(index)?.start ?? 0);

/* Files */

/** The file, the steps back and the steps forward of every composition that was open. */
const stores = new Map();
const store = () => stores.get(state.path);

async function storeOf(path) {
  if (!stores.has(path)) {
    const kept = { past: [], future: [] };
    kept.file = await SharedText.open(path, {
      outside: (theirs, mine) => adopt(path, theirs, mine),
      failed: (error) => toast(error),
    });
    stores.set(path, kept);
  } else {
    await stores.get(path).file.check();
  }
  return stores.get(path);
}

let opening = 0;
const watchers = new Set();
/** @param watcher called every time another composition is on the stage */
export const onOpen = (watcher) => watchers.add(watcher);

/** @param moment where to stand, in seconds. Otherwise where the person was the last time. */
export async function open(path, { trail = [path], moment } = {}) {
  const turn = ++opening;
  await stage.finishWriting();
  pause();
  const { file } = await storeOf(path);
  if (turn !== opening) return;
  const doc = parse(file.text);
  const comp = readComposition(doc);
  if (!comp) throw new Error(`${path} is not a composition. It has no element with data-composition-id.`);
  if (state.path) store().time = state.time;
  Object.assign(state, { path, doc, comp, trail, lengths: {}, problems: [], mistakes: [], selected: [], keys: [], range: null });
  state.time = clamp(toFrame(moment ?? stores.get(path).time ?? 0), 0, lastMoment());
  page.time = state.time;
  timeline.reset();
  stage.fit();
  render();
  for (const watcher of watchers) watcher();
  await present();
  notes.opened();
}

/** The files a project needs open are written, and the page stops. */
export async function leave() {
  await stage.finishWriting();
  pause();
  await saveAll();
}

export const saveAll = () => Promise.all([...stores.values()].map(({ file }) => file.save()));

/** Forgets everything about the project that was open. */
export async function close() {
  opening++;
  await leave();
  stores.clear();
  page.close();
  Object.assign(state, { path: null, doc: null, comp: null, selected: [], keys: [], trail: [], range: null });
}

/** Somebody else changed the file, most likely an AI agent. That can be undone here too.
 *  @returns the text to go on with, when that is not theirs */
async function adopt(path, theirs, mine) {
  const open = path === state.path;
  const words = open ? await stage.takeWords() : null; // what somebody is typing right now is kept
  const { past, future } = stores.get(path);
  const before = open ? state.doc : null;
  past.push({ before: mine ?? before?.text ?? past.at(-1)?.after ?? theirs, after: theirs, was: state.selected });
  future.length = 0;
  if (!open) return null;
  if (mine) toast('Somebody else changed this composition at the same moment, so your last change was left out.', undo, 'Use mine');
  show(parse(theirs));
  const index = words && state.doc.text === theirs ? follow(before, state.doc).get(words.index) : undefined;
  if (index === undefined) return null;
  stage.keepWords({ ...words, index });
  return state.doc.text;
}

/** Files that the composition uses may look different now, so it loads again. */
let freshening = 0;
export async function filesChanged(paths) {
  if (!state.path) return;
  if (paths.includes(state.path)) await store().file.check();
  for (const path of paths) if (path !== state.path) stores.get(path)?.file.check();
  // Blender makes its frames one by one. They only count when the whole folder of them is there.
  const matters = (path) => /^(compositions|assets|three|blender)\//.test(path) && path !== state.path && !/^blender\/frames\/.*\/.*\.(?!json)/.test(path);
  const changed = paths.filter(matters);
  if (!changed.length || !(await invoke('is_used', { paths: changed }).catch(() => true))) return;
  // Nobody is looking, so it can wait. An agent often changes a file many times in a row.
  if (document.hidden || document.body.dataset.view !== 'edit') return void (outdated = true);
  clearTimeout(freshening);
  freshening = setTimeout(() => state.path && present({ fresh: true }), 250);
}

/** Whether files changed while nobody was looking at the page. */
let outdated = false;
export function catchUp() {
  if (!outdated || document.hidden || document.body.dataset.view !== 'edit') return;
  outdated = false;
  if (state.path) void present({ fresh: true });
}
document.addEventListener('visibilitychange', catchUp);

/** Loads the page again behind the one that shows, as soon as that is in nobody's way. */
function renew(delay, path = state.path) {
  clearTimeout(freshening);
  freshening = setTimeout(() => {
    if (state.path !== path || !path) return;
    if (state.playing || stage.isWriting() || stage.isHolding()) return renew(500, path);
    void present({ fresh: true });
  }, delay);
}

// The page plays the quick copy from the next time it loads.
onPreview((_, inside) => {
  if (!state.path || !inside) return;
  const { text, nodes } = state.doc;
  if (text.includes(inside) || text.includes(encodeURI(inside)) || nodes.some((one) => has(one, 'data-composition-src'))) renew(100);
});

/* Changing */

/** Everything the person changes comes through here, as the new text of the file.
 *  @param merge changes with the same name, right after each other, are one step back
 *  @param select ids or numbers of what is selected afterwards */
export function write(text, { select, merge } = {}) {
  if (text === state.doc.text) return;
  const { past, future, file } = store();
  const last = past.at(-1);
  if (merge && last?.merge === merge && Date.now() - last.at < 1500 && last.after === state.doc.text) {
    Object.assign(last, { after: text, at: Date.now() });
  } else {
    past.push({ before: state.doc.text, after: text, was: state.selected, merge, at: Date.now() });
    if (past.length > 300) past.shift();
  }
  future.length = 0;
  show(parse(text), select);
  file.write(text);
}

export const edit = (edits, options) => write(apply(state.doc.text, edits), options);

/** Shows another version of the text. The page follows by itself. */
function show(doc, select) {
  const comp = readComposition(doc);
  if (!comp) {
    toast(`${state.path} has no composition in it right now, so the last good version stays on the stage.`);
    return;
  }
  const places = follow(state.doc, doc);
  const again = (index) => places.get(index);
  const found = (one) => (typeof one === 'number' ? one : doc.nodes.find((other) => get(other, 'id') === one)?.index);
  const selected = (select ? select.map(found) : state.selected.map(again)).filter((index) => index !== undefined && doc.nodes[index]);
  const lengths = Object.fromEntries(Object.entries(state.lengths).flatMap(([index, length]) => (again(Number(index)) === undefined ? [] : [[again(Number(index)), length]])));
  const keys = state.keys.flatMap((key) => (again(key.index) === undefined ? [] : [{ ...key, index: again(key.index) }]));
  const resized = comp.width !== state.comp.width || comp.height !== state.comp.height;
  Object.assign(state, { doc, lengths, selected, keys, comp: readComposition(doc, lengths) });
  if (state.time > lastMoment()) state.time = page.time = lastMoment();
  if (resized) stage.fit();
  render();
  void present();
}

let presenting = Promise.resolve();
/** Resolves when the page shows the newest text. */
export const settled = () => presenting;
/** Loads the page again, because the way it is shown changed. */
export const reload = () => state.comp && void present({ fresh: true });
/** Brings the page in step, and takes over what it says about itself. */
const present = (options) => (presenting = bringIn(options));

async function bringIn(options) {
  const { path, doc, comp } = state;
  const about = await page.show(path, doc, comp, options);
  if (state.path !== path) return;
  if (!about || page.doc !== state.doc) return stage.refresh();
  const lengths = about.lengths ?? {};
  const same = JSON.stringify(lengths) === JSON.stringify(state.lengths);
  Object.assign(state, { lengths, problems: about.problems ?? [] });
  if (!same) state.comp = readComposition(state.doc, lengths);
  if (state.playing) page.play(state.time);
  if (same) {
    // Only the measures can be different now. Everything else was drawn when the text changed.
    void stage.refresh();
    checkSoon();
  } else render();
  // What a script made can't be patched. It runs again when nobody has changed anything for a while.
  if (!state.comp.scripted || !about.patched) return;
  renew(1500);
}

page.ontell = (message) => {
  if (message.problems) {
    state.problems = message.problems;
    renderProblems();
  }
  if ('written' in message) stage.written(message.written);
  if (message.left) void stage.finishWriting();
  if (message.typing) stage.typing(message.typing);
};

function step(from, to, side) {
  const entry = store()?.[from].pop();
  if (!entry) return toast(from === 'past' ? 'There is nothing to undo.' : 'There is nothing to redo.');
  store()[to].push(entry);
  entry.merge = null;
  show(parse(entry[side]), side === 'before' ? entry.was : undefined);
  store().file.write(entry[side]);
}
export const undo = () => step('past', 'future', 'before');
export const redo = () => step('future', 'past', 'after');

/* Showing */

export function render() {
  renderTrail();
  timeline.render();
  inspector.render();
  stage.refresh();
  checkSoon();
}

function checkSoon() {
  clearTimeout(checking);
  checking = setTimeout(renderProblems, 300);
}

let checking = 0;
function renderProblems() {
  if (!state.doc) return;
  state.mistakes = check(state.doc.text, (path) => Boolean(fileAt(path)));
  stage.renderProblems();
}

function renderTrail() {
  const { trail } = state;
  $('trail').replaceChildren(
    ...trail.map((path, i) => {
      const button = Object.assign(document.createElement('button'), { textContent: nameOf(path).replace(/\.html$/, ''), title: path, onclick: () => open(path, { trail: trail.slice(0, i + 1) }).catch(toast) });
      button.disabled = i === trail.length - 1;
      return button;
    }),
  );
}

/* Selecting */

export function select(indexes, { add = false, keys = [] } = {}) {
  const before = add ? state.selected : [];
  // Selecting what is selected already, with Shift, takes it away again.
  state.selected = add ? [...before.filter((index) => !indexes.includes(index)), ...indexes.filter((index) => !before.includes(index))] : [...new Set(indexes)];
  state.keys = keys;
  render();
}

export const selectAll = () => select(state.comp.layers.filter((layer) => !layer.locked && layer.inside === null && layer.kind !== 'audio').map(({ index }) => index));

/** Out of a group, one step at a time, and then out of everything. */
export function selectOutside() {
  const [index] = state.selected;
  const parent = index === undefined ? null : node(index).parent;
  if (state.selected.length === 1 && parent && parent !== state.comp.root && parent.index > state.comp.root.index) select([parent.index]);
  else select([]);
}

/* Time */

let seeking = null;
export function go(time) {
  if (state.playing) pause();
  state.time = clamp(toFrame(time), 0, lastMoment());
  timeline.moveHead();
  holdPictures();
  const shown = page.seek(state.time);
  if (shown === seeking) return; // it goes on to the newest moment, and then measures once
  seeking = shown;
  void shown.then(stage.refresh);
}

export const stepFrames = (count) => go((frameNumber() + count) / state.comp.fps);

let started = null;
/** The number of the frame the page was asked for last, while it plays. */
let drawn = null;
/** A short part that is shown once, such as how a layer arrives: { from, to, back }. */
let part = null;
const limits = () => (part ? [part.from, part.to] : (state.range ?? [0, state.comp.duration]));

export function play() {
  if (state.playing || !state.comp) return;
  void stage.finishWriting();
  const [first, last] = limits();
  if (state.time < first - 0.001 || state.time >= last - frameLength() * 1.5) state.time = first;
  state.playing = true;
  drawn = null;
  started = { at: performance.now(), from: state.time };
  document.body.classList.add('previewing');
  stage.refresh();
  requestAnimationFrame(tick);
}

function tick(now) {
  if (!state.playing) return;
  const [first, last] = limits();
  state.time = started.from + Math.max(now - started.at, 0) / 1000;
  if (state.time >= last) {
    if (part) return pause(part.back);
    if (!state.loop) return pause(Math.max(last - frameLength(), 0));
    started = { at: now, from: first };
    state.time = first;
  }
  // The screen may be quicker than the video. Drawing the same frame twice is work for nothing.
  const frame = Math.floor(state.time * state.comp.fps + 0.001);
  if (frame !== drawn) page.play((drawn = frame) / state.comp.fps);
  timeline.moveHead(true);
  requestAnimationFrame(tick);
}

export function pause(time = state.time) {
  if (!state.playing) return;
  state.playing = false;
  part = null;
  document.body.classList.remove('previewing');
  go(time);
}

/** Shows a short part, and comes back to where it was. */
export function glance(from, to) {
  const back = part?.back ?? state.time;
  pause();
  part = { from, to, back };
  state.time = from;
  play();
}

export const togglePlay = () => (state.playing ? pause() : play());

export function setLoop(loop) {
  state.loop = loop;
  remember('loop', loop);
  timeline.render();
}

/** Marks where a part begins or ends. Both together are what plays and what can be rendered. */
export function markRange(side) {
  const [from, to] = state.range ?? [0, state.comp.duration];
  const range = side === 'in' ? [state.time, to > state.time ? to : state.comp.duration] : [from < state.time ? from : 0, Math.min(state.time + frameLength(), state.comp.duration)];
  state.range = range[0] <= 0 && range[1] >= state.comp.duration - 0.0001 ? null : range;
  timeline.render();
}

/* Looks and settings of what is selected */

export const style = (changes, options) => edit(selectedNodes().flatMap((one) => setStyles(state.doc, one, typeof changes === 'function' ? changes(one) : changes)), options);
export const attribute = (changes, options) => edit(selectedNodes().flatMap((one) => setAttributes(state.doc, one, typeof changes === 'function' ? changes(one) : changes)), options);

export function rename(index, name) {
  const words = name.trim();
  edit(setAttributes(state.doc, node(index), { 'data-name': words || null }));
}

export function toggle(indexes, name) {
  const on = indexes.some((index) => !has(node(index), name));
  edit(indexes.flatMap((index) => setAttributes(state.doc, node(index), { [name]: on ? '' : null })));
}

/* Keyframes */

export const tracksOf = (index) => readAnimate(get(node(index), 'data-animate')).tracks;
export const trackOf = (index, property) => tracksOf(index).find((track) => track.property === property) ?? null;
const near = (a, b) => Math.abs(a - b) < frameLength() / 2;

/** What a property is at this moment, or null when it has no keyframes. */
export function animated(index, property) {
  const track = trackOf(index, property);
  return track && valueAt(track, Math.max(ownTime(index), 0));
}

/** Gives a property a value at this moment, as a keyframe. */
export function tracksWith(index, values) {
  const tracks = tracksOf(index);
  const time = change.time(Math.max(ownTime(index), 0));
  for (const [property, value] of Object.entries(values)) {
    let track = tracks.find((one) => one.property === property);
    if (!track) tracks.push((track = { property, keys: [] }));
    const key = track.keys.find((one) => near(one.time, time));
    if (key) key.value = String(value);
    else track.keys = [...track.keys, { time, value: String(value), ease: null }].sort((a, b) => a.time - b.time);
  }
  return tracks;
}

/** The same as attributes, to try out before they are written. */
export const keyed = (index, values) => ({ 'data-animate': change.setTracksText(tracksWith(index, values)) });
export const setKeys = (index, values, options) => edit(change.setTracks(state.doc, node(index), tracksWith(index, values)), options);

/** Adds a keyframe at this moment, or takes away the one that is there. */
export function toggleKey(index, property, value) {
  const track = trackOf(index, property);
  const now = ownTime(index);
  if (!track?.keys.some((key) => near(key.time, now))) return setKeys(index, { [property]: value });
  const tracks = tracksOf(index).map((one) => (one.property === property ? { ...one, keys: one.keys.filter((key) => !near(key.time, now)) } : one));
  edit(change.setTracks(state.doc, node(index), tracks));
}

export const isKey = (index, property) => Boolean(trackOf(index, property)?.keys.some((key) => near(key.time, ownTime(index))));

/** Changes the selected keyframes. `work` gets each one and returns the new one, or null to delete it. */
export function changeKeys(work, options) {
  const kept = [];
  const edits = [...new Set(state.keys.map((key) => key.index))].flatMap((index) => {
    const tracks = tracksOf(index).map((track) => {
      const keys = track.keys.flatMap((key) => {
        if (!state.keys.some((one) => one.index === index && one.property === track.property && near(one.time, key.time))) return [key];
        const next = work(key, track);
        if (!next) return [];
        kept.push({ index, property: track.property, time: change.time(next.time) });
        return [next];
      });
      // Two keyframes at one moment make no sense: the one that was moved there stays.
      const moved = new Set(kept.filter((one) => one.index === index && one.property === track.property).map((one) => one.time));
      return { ...track, keys: keys.filter((key, i) => !keys.some((other, j) => j !== i && near(other.time, key.time) && moved.has(change.time(other.time)) && !moved.has(change.time(key.time)))).sort((a, b) => a.time - b.time) };
    });
    return change.setTracks(state.doc, node(index), tracks);
  });
  state.keys = kept;
  edit(edits, options);
}

/** To the next or the last keyframe of what is selected, or else to the edge of a layer. */
export function jump(direction) {
  const moments = new Set([0, lastMoment()]);
  const layers = state.selected.length ? selectedLayers() : state.comp.layers;
  for (const { index, start, duration } of layers) {
    moments.add(toFrame(start)).add(toFrame(Math.max(start + duration - frameLength(), 0)));
    for (const { keys } of tracksOf(index)) for (const key of keys) moments.add(toFrame(start + key.time));
  }
  for (const index of state.selected) for (const { keys } of tracksOf(index)) for (const key of keys) moments.add(toFrame((layerOf(index)?.start ?? 0) + key.time));
  const sorted = [...moments].sort((a, b) => a - b);
  const next = direction > 0 ? sorted.find((moment) => moment > state.time + 0.001) : sorted.findLast((moment) => moment < state.time - 0.001);
  if (next !== undefined) go(next);
}

/* Moving in space */

/** What moving an element means: its place, or a keyframe when its place is animated. */
export function moved(index, [x, y]) {
  const tracks = tracksOf(index).map((track) => track.property);
  if (!tracks.includes('x') && !tracks.includes('y')) return { by: [x, y] };
  const now = (property) => Number.parseFloat(animated(index, property) ?? '0') || 0;
  const tidy = (value) => Number(value.toFixed(1));
  const values = { x: tidy(now('x') + x), y: tidy(now('y') + y) };
  return { attrs: keyed(index, values) };
}

/** Tries a change in the page, and writes down what came out of it. */
export async function arrange(list, options) {
  const { doc } = state;
  const { styles } = await page.call('arrange', list.map((one) => ({ style: get(node(one.index), 'style'), ...one })));
  if (state.doc !== doc) return;
  edit(list.flatMap((one, i) => writeArranged(one, styles[i])), options);
}

export const writeArranged = ({ index, attrs, shape }, styles) => [
  ...(attrs ? setAttributes(state.doc, node(index), attrs) : []),
  ...setStyles(state.doc, node(index), styles),
  ...(shape ? change.reshapeEdits(state.doc, node(index), shape) : []),
];

export const nudge = (x, y) => arrange(change.outermost(selectedNodes()).map(({ index }) => ({ index, ...moved(index, [x, y]) })), { merge: 'nudge' }).catch(() => {});

/** Puts what is selected at an edge or in the middle: of the video, or of each other when there are more. */
export async function align(side) {
  const chosen = change.outermost(selectedNodes()).map(({ index }) => index);
  if (!chosen.length) return;
  const boxes = (await page.call('measure', chosen)).map(({ rest }) => rest);
  const around =
    chosen.length === 1
      ? { x: 0, y: 0, right: state.comp.width, bottom: state.comp.height }
      : { x: Math.min(...boxes.map(({ x }) => x)), y: Math.min(...boxes.map(({ y }) => y)), right: Math.max(...boxes.map(({ x, width }) => x + width)), bottom: Math.max(...boxes.map(({ y, height }) => y + height)) };
  const shift = {
    left: ({ x }) => [around.x - x, 0],
    centre: ({ x, width }) => [(around.x + around.right - width) / 2 - x, 0],
    far: ({ x, width }) => [around.right - width - x, 0],
    top: ({ y }) => [0, around.y - y],
    middle: ({ y, height }) => [0, (around.y + around.bottom - height) / 2 - y],
    bottom: ({ y, height }) => [0, around.bottom - height - y],
  }[side];
  await arrange(chosen.map((index, i) => ({ index, by: shift(boxes[i]) })));
}

/* Adding */

/** When a new layer shows: from now on, but not for a whole long video. */
function span() {
  const { time, comp } = state;
  const start = time < comp.duration - 0.2 ? time : 0;
  const rest = comp.duration - start;
  return { start, duration: rest <= 8 ? rest : 5 };
}

/** Puts new layers in front, with ids that are not in use, and selects them. */
export function place(html, wish = null) {
  const piece = change.withFreeIds(state.doc, html, wish);
  edit(change.add(state.doc, piece.html), { select: piece.ids });
  return piece.ids;
}

export function addText(box, words) {
  const { comp } = state;
  const width = Math.round(comp.width * 0.8);
  const size = Math.min(comp.width, comp.height) / 11;
  const middle = { x: (comp.width - width) / 2, y: comp.height / 2 - size * 0.6, w: width, centred: true };
  return place(change.newText(comp, box ?? middle, span(), words));
}

/** How large a shape is when nobody drew it by hand. */
export function usualSize(kind) {
  const side = Math.round(Math.min(state.comp.width, state.comp.height) / 3.6);
  const [w, h] = { line: [side * 2, 20], arrow: [side * 2, 48], rectangle: [Math.round(side * 1.6), side] }[kind] ?? [side, side];
  return { w, h };
}

export function addShape(kind, box) {
  const { w, h } = usualSize(kind);
  const middle = { x: (state.comp.width - w) / 2, y: (state.comp.height - h) / 2, w, h };
  return place(change.newShape(kind, box ?? middle, span(), remembered('colour', '#4f7cff')), kind);
}

const pictureSize = (path) =>
  new Promise((done, failed) => {
    const image = new Image();
    image.onload = () => done({ w: image.naturalWidth || 600, h: image.naturalHeight || 600 });
    image.onerror = () => failed(new Error(`${nameOf(path)} can’t be shown. Save it as PNG, JPG, WebP or SVG.`));
    image.src = address(path);
  });

/** Room for something of this size around a point: not larger than the video, and never enlarged. */
function room({ w, h }, at, share = 1) {
  const { width, height } = state.comp;
  const size = Math.min((width * share) / w, (height * share) / h, 1);
  const [x, y] = at ?? [width / 2, height / 2];
  return { x: x - (w * size) / 2, y: y - (h * size) / 2, w: w * size, h: h * size };
}

/** Adds a file of the project as a layer. `at` is a point on the stage, `start` a moment. */
export async function addFile(file, { at = null, start = null } = {}) {
  const { comp } = state;
  const when = { ...span(), ...(start === null ? {} : { start }) };
  const open = { start: when.start }; // it is as long as the file itself
  const wish = slug(nameOf(file.path).replace(/\.[^.]*$/, ''));
  const put = (kind, box, times) => place(change.newMedia(kind, file.path, comp, box, times), wish);
  if (file.kind === 'image') return put('image', room(await pictureSize(file.path), at, 0.7), when);
  if (file.kind === 'audio') return put('audio', null, open);
  if (file.kind === 'video') {
    const { width, height } = await frameOf(file, 0, 640);
    const alike = Math.abs(width / height / (comp.width / comp.height) - 1) < 0.05;
    return put('video', alike ? null : room({ w: width * 100, h: height * 100 }, at), open);
  }
  if (file.kind === 'composition') {
    if (state.trail.includes(file.path)) throw new Error(`${nameOf(file.path)} can’t be a layer here, because this composition is inside it.`);
    const inner = readComposition(await invoke('read_text', { path: file.path }));
    return put('comp', inner.width === comp.width && inner.height === comp.height ? null : room({ w: inner.width, h: inner.height }, at), open);
  }
  if (file.kind === 'blender') return put('blender', null, open);
  if (file.kind === 'code' && file.path.startsWith('three/')) return put('three', null, when);
  if (file.kind === 'model') return addScene(wish, (await template('model.js')).replace('{{model}}', file.path));
  if (file.kind === 'font') return toast('The font is in the list of fonts now.');
  throw new Error(`${nameOf(file.path)} can’t be shown in a video.`);
}

/* New things in the project */

export async function addScene(name, text) {
  const path = await invoke('make_file', { path: `three/${fileName(name)}.js`, text: text ?? (await template('scene.js')) });
  place(change.newMedia('three', path, state.comp, null, span()), slug(name));
  return path;
}

export async function addBlender(name) {
  toast('Blender is making a new scene…');
  const { width, height, fps } = state.comp;
  const { duration } = span();
  const path = await invoke('new_blender', { name: fileName(name), width, height, fps, duration });
  place(change.newMedia('blender', path, state.comp, null, span()), slug(name));
  toast(`${path} is ready. Open it in Blender, or render its frames to see it here.`, () => invoke('open_file', { path }).catch(toast), 'Open in Blender');
  return path;
}

/** An empty composition of its own. */
export async function newComposition(name, size = state.comp) {
  const { width, height, fps, duration } = size;
  const text = composition(await template('composition.html.txt'), { name, width, height, fps, duration });
  return invoke('make_file', { path: `compositions/${fileName(name)}.html`, text });
}

/* Doing something with the layers that are selected */

const chosen = () => change.outermost(selectedNodes()).filter((one) => !has(one, 'data-locked'));

export const removeNodes = (nodes) => edit(change.removeLayers(state.doc, state.comp, nodes), { select: [] });

export function removeSelected() {
  if (state.keys.length) return changeKeys(() => null);
  const gone = chosen();
  if (gone.length) removeNodes(gone);
}

export function duplicateSelected() {
  const { edits, ids } = change.duplicate(state.doc, chosen());
  if (ids.length) edit(edits, { select: ids });
}

export async function copySelected() {
  const text = chosen().sort((a, b) => a.index - b.index).map((one) => outer(state.doc, one)).join('\n');
  if (text) await invoke('copy_text', { text });
  return Boolean(text);
}

export const cutSelected = async () => (await copySelected()) && removeSelected();

/** Layers from here or from an agent come as HTML. Any other text becomes a layer with those words. */
export async function paste() {
  const text = (await invoke('paste_text'))?.trim();
  if (!text) return;
  if (!text.startsWith('<')) return addText(null, text);
  const doc = parse(text);
  if (rootOf(doc)) return toast('This is a whole composition. Save it as a file in the compositions folder to use it.');
  if (doc.nodes.some(({ tag }) => tag === 'script')) return toast('There is a script in this text, so it was not pasted.');
  place(text);
}

export function splitSelected() {
  const layers = state.selected.length ? selectedLayers() : state.comp.layers.filter((layer) => !layer.locked);
  const { edits, ids } = change.split(state.doc, state.comp, layers.filter((layer) => !layer.locked), state.time);
  if (!ids.length) return toast('Put the playhead somewhere inside a layer to split it there.');
  edit(edits, { select: ids });
}

export async function precomposeSelected() {
  const layers = selectedLayers().filter((layer) => layer.node.parent === state.comp.root);
  if (!layers.length) return toast('Select the layers that should go into the precomp.');
  if (state.comp.scripted) return toast('A script in this composition moves its layers, and it can’t come along to a precomp. Ask your AI agent to make this one.');
  const name = await askName({ title: `Make a precomp of ${layers.length === 1 ? 'this layer' : `these ${layers.length} layers`}`, label: 'Name', value: layers.length === 1 ? layers[0].name.slice(0, 30) : 'Scene', yes: 'Make precomp' });
  if (!name) return;
  const { doc, comp } = state;
  const { file } = change.precompose(doc, comp, layers, { name, path: 'x' });
  const path = await invoke('make_file', { path: `compositions/${fileName(name)}.html`, text: file });
  if (state.doc !== doc) return;
  const { text, id } = change.precompose(doc, comp, layers, { name, path });
  write(text, { select: [id] });
}

/** Opens a precomp at the moment that shows here now. */
export function enterPrecomp(index) {
  const layer = layerAt(index) ?? layerOf(index);
  const path = get(node(index), 'data-composition-src');
  if (!path) return;
  const inside = change.playsFrom(node(index)) + (state.time - (layer?.start ?? 0)) * change.rateOf(node(index));
  open(path, { trail: [...state.trail, path], moment: Math.max(inside, 0) }).catch(toast);
}

/** One step to the front or to the back. */
export function moveInOrder(direction) {
  const [layer] = selectedLayers();
  if (!layer) return;
  const row = state.comp.layers.filter((one) => one.inside === layer.inside && one.node.parent === layer.node.parent);
  const other = row[row.indexOf(layer) - direction];
  if (other) write(change.reorder(state.doc, layer.node, other.node, direction > 0), { select: layer.id ? [layer.id] : undefined });
}

/** Moves the layers so they begin or end now. With `trim` only that end of them moves. */
export function toPlayhead(side, trim) {
  const layers = selectedLayers().filter((layer) => !layer.locked);
  const now = side === 'start' ? state.time : Math.min(state.time + frameLength(), state.comp.duration);
  if (!trim) return layers.length && moveLayers(layers, now - (side === 'start' ? layers[0].start : layers[0].start + layers[0].duration));
  edit(
    layers.flatMap((layer) => {
      const end = layer.start + layer.duration;
      if (side === 'start') return now < end - 0.001 && now >= change.earliest(layer) - 0.001 ? change.trimStart(state.doc, layer, now) : [];
      return now > layer.start + 0.001 ? change.trimEnd(state.doc, layer, now) : [];
    }),
  );
}

/** How long the composition is, in seconds. */
export const setLength = (length) => edit(setAttributes(state.doc, state.comp.root, { 'data-duration': change.time(Math.max(length, frameLength())) }));

/** Moves layers to another moment, all by the same time. */
export const moveLayers = (layers, by) => edit(change.moveLayers(state.doc, state.comp, layers, Math.max(by, -Math.min(...layers.map(({ start }) => start)))));

/** The words of an element, from the stage or from a text box. */
export function setWords(index, html) {
  edit(setInner(state.doc, node(index), html));
}

/** Colours that are used in this composition, the most used first. */
export function coloursInUse() {
  const count = new Map();
  for (const [colour] of state.doc.text.matchAll(/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi)) {
    const name = colour.toLowerCase();
    count.set(name, (count.get(name) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([colour]) => colour).slice(0, 14);
}

export const projectMain = () => project.main;

/** What can be done with the layers that are selected, for the menus of the stage and the timeline. */
export function layerMenu() {
  const [index] = state.selected;
  const one = state.selected.length === 1 ? node(index) : null;
  const kind = one && kindOf(state.doc, one);
  const all = selectedNodes();
  const on = (name) => all.length > 0 && all.every((each) => has(each, name));
  return [
    ...(kind === 'text' ? [{ label: 'Change the text', keys: '↩', act: () => stage.startWriting(index) }] : []),
    ...(kind === 'comp' ? [{ label: 'Open precomp', keys: '↩', act: () => enterPrecomp(index) }] : []),
    ...(kind === 'blender' ? [{ label: 'Open in Blender', act: () => invoke('open_file', { path: get(one, 'data-blender') }).catch(toast) }] : []),
    ...(kind === 'three' ? [{ label: 'Copy for AI agent', act: () => copyForAgent(`Please change the three.js scene in ${get(one, 'data-three')}: `) }] : []),
    null,
    { label: 'Cut', keys: '⌘X', act: () => cutSelected().catch(toast) },
    { label: 'Copy', keys: '⌘C', act: () => copySelected().catch(toast) },
    { label: 'Paste', keys: '⌘V', act: () => paste().catch(toast) },
    { label: 'Duplicate', keys: '⌘D', act: duplicateSelected },
    null,
    { label: 'Split at the playhead', keys: 'S', act: splitSelected },
    { label: 'Make a precomp…', keys: '⇧⌘C', act: () => precomposeSelected().catch(toast) },
    null,
    { label: 'Bring forward', keys: '⌘]', act: () => moveInOrder(1) },
    { label: 'Send backward', keys: '⌘[', act: () => moveInOrder(-1) },
    { label: 'Rename…', act: renameSelected },
    { label: 'Hidden', on: on('data-hidden'), act: () => toggle(state.selected, 'data-hidden') },
    { label: 'Locked', on: on('data-locked'), act: () => toggle(state.selected, 'data-locked') },
    null,
    { label: 'Ask an AI agent…', act: askAboutSelected },
    null,
    { label: 'Delete', keys: '⌫', danger: true, act: removeSelected },
  ];
}

async function renameSelected() {
  const [index] = state.selected;
  const name = await askName({ title: 'Rename layer', label: 'Name', value: layerAt(index)?.name ?? get(node(index), 'id') ?? '', yes: 'Rename' });
  if (name) rename(index, name);
}

/** Copies a message for an AI agent, with where the project is and how to begin. */
export async function copyForAgent(task) {
  await invoke('copy_text', { text: briefing(project.path, task) });
  toast('Copied. Paste it into Claude or any other AI agent.');
}

async function askAboutSelected() {
  const where = selectedNodes().map((one) => `line ${lineOf(state.doc, one)}${get(one, 'id') ? ` (#${get(one, 'id')})` : ''}`);
  const task = await askName({ title: 'What should the agent do with this?', label: 'Task', value: '', yes: 'Copy message' });
  if (task) await copyForAgent(`In ${state.path}, ${where.join(', ')}, at ${change.time(state.time)}s: ${task}`);
}

/* Keys */

const nudgeOr = (x, y, frames) => (key) => {
  const far = key.shiftKey ? 10 : 1;
  if (state.selected.length) nudge(x * far, y * far);
  else if (frames) stepFrames(frames * far);
};

const plainKeys = {
  ' ': togglePlay,
  ArrowLeft: nudgeOr(-1, 0, -1),
  ArrowRight: nudgeOr(1, 0, 1),
  ArrowUp: nudgeOr(0, -1),
  ArrowDown: nudgeOr(0, 1),
  ',': () => stepFrames(-1),
  '.': () => stepFrames(1),
  '<': () => stepFrames(-10),
  '>': () => stepFrames(10),
  Home: () => go(0),
  End: () => go(lastMoment()),
  Backspace: removeSelected,
  Delete: removeSelected,
  j: () => jump(-1),
  k: () => jump(1),
  v: () => stage.setTool('select'),
  t: () => stage.setTool('text'),
  r: () => stage.setTool('rectangle'),
  o: () => stage.setTool('ellipse'),
  l: () => stage.setTool('line'),
  c: () => stage.setTool('comment'),
  s: splitSelected,
  u: () => timeline.toggleKeys(),
  b: () => markRange('in'),
  n: () => markRange('out'),
  '[': () => toPlayhead('start'),
  ']': () => toPlayhead('end'),
  '\\': () => timeline.fit(),
  Enter: enter,
  Escape: escape,
};

function enter() {
  const [index] = state.selected;
  if (state.selected.length !== 1) return;
  const kind = kindOf(state.doc, node(index));
  if (kind === 'text') void stage.startWriting(index);
  if (kind === 'comp') enterPrecomp(index);
}

function escape() {
  if (stage.dropHand() || notes.giveUp()) return;
  if (stage.toolNow() !== 'select') return stage.setTool('select');
  if (state.keys.length) return select(state.selected);
  if (state.selected.length) return selectOutside();
  if (state.trail.length > 1) open(state.trail.at(-2), { trail: state.trail.slice(0, -1) }).catch(toast);
}

const commandKeys = {
  a: selectAll,
  c: () => copySelected().catch(toast),
  x: () => cutSelected().catch(toast),
  v: () => paste().catch(toast),
  d: duplicateSelected,
  C: () => precomposeSelected().catch(toast),
  '[': () => moveInOrder(-1),
  ']': () => moveInOrder(1),
  0: () => stage.fit(),
  '=': () => stage.zoomIn(),
  '+': () => stage.zoomIn(),
  '-': () => stage.zoomOut(),
};

/** @returns true when the key did something here */
export function key(event) {
  if (!state.comp || isTyping(event.target)) return false;
  if (event.key === ' ' && event.target.matches?.('button')) return false; // the space bar presses the button in focus
  if (event.key === 'Enter' && event.target.matches?.('button')) return false;
  let act = null;
  if (event.metaKey && !event.ctrlKey && !event.altKey) act = commandKeys[event.shiftKey ? event.key.toUpperCase() : event.key];
  else if (event.altKey && (event.code === 'BracketLeft' || event.code === 'BracketRight')) act = () => toPlayhead(event.code === 'BracketLeft' ? 'start' : 'end', true);
  else if (!event.metaKey && !event.ctrlKey && !event.altKey) act = plainKeys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (!act) return false;
  act(event);
  return true;
}

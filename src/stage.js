// The stage: the composition at this moment, and the hands to change it. The page itself sits in a
// frame that never hears the mouse. What lies on top of it does. It draws the outlines, and asks
// the page what is where.

import * as editor from './editor.js';
import { page, state } from './editor.js';
import { outermost, reshape } from './edits.js';
import * as inspector from './inspector.js';
import { kindOf } from './layers.js';
import * as notes from './notes.js';
import { isLine, SHAPES } from './shapes.js';
import { get, has, innerOf, styleOf, within } from './source.js';
import { $, clamp, drag, icon, make, menu, popover, toast } from './ui.js';

const room = $('room');
const paper = $('paper');
const over = $('over');
/** Between the composition and the edge of the room. */
const AIR = 28;
/** How close something has to come to a line before it jumps there, in pixels of the screen. */
const REACH = 6;

const view = { x: 0, y: 0, scale: 1, fitted: true };
/** 'select', 'text', 'comment', or the name of a shape. */
let tool = 'select';
/** How the selected elements measure, by number. */
let boxes = new Map();
/** How the composition itself measures, while nothing in it is selected. */
let ground = null;
/** The outline of what a click would select. */
let hovered = null;
/** Lines that something jumped to, while it is being moved. */
let guides = [];
/** The box a hand is drawing: { x, y, w, h, line }. */
let drawing = null;
/** The number of the text somebody is writing in. */
let writing = null;

/* The view */

function place() {
  if (!state.comp) return;
  const { width, height } = state.comp;
  Object.assign(paper.style, { width: `${width}px`, height: `${height}px`, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` });
  paper.style.setProperty('--zoom', view.scale);
  paper.classList.toggle('clear', state.path !== editor.projectMain());
  $('zoom').textContent = `${Math.round(view.scale * 100)}%`;
  draw();
}

/** Shows all of the composition, as large as it can be. */
export function fit() {
  if (!state.comp || !room.clientWidth) return;
  const { clientWidth: w, clientHeight: h } = room;
  const { width, height } = state.comp;
  const air = document.body.classList.contains('full') ? 0 : AIR;
  const scale = clamp(Math.min((w - air * 2) / width, (h - air * 2) / height), 0.02, 4);
  Object.assign(view, { scale, x: (w - width * scale) / 2, y: (h - height * scale) / 2, fitted: true });
  place();
}

/** Back to a view from before. */
export function setView({ x, y, scale, fitted }) {
  if (fitted) return fit();
  Object.assign(view, { x, y, scale, fitted });
  place();
}

/** Larger or smaller, while the point under the mouse stays where it is. */
function zoomTo(scale, x = room.clientWidth / 2, y = room.clientHeight / 2) {
  const next = clamp(scale, 0.03, 16);
  const by = next / view.scale;
  Object.assign(view, { scale: next, x: x - (x - view.x) * by, y: y - (y - view.y) * by, fitted: false });
  place();
}
export const zoomIn = () => zoomTo(view.scale * 1.25);
export const zoomOut = () => zoomTo(view.scale / 1.25);
export const actualSize = () => zoomTo(1);

/** A place on the screen, in pixels of the composition. */
export function toPage({ clientX, clientY }) {
  const box = room.getBoundingClientRect();
  return [(clientX - box.left - view.x) / view.scale, (clientY - box.top - view.y) / view.scale];
}
const toRoom = ([x, y]) => [view.x + x * view.scale, view.y + y * view.scale];

/** The same, or null when the mouse is somewhere else. */
export function pointAt({ clientX, clientY }) {
  const box = room.getBoundingClientRect();
  const inside = clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
  return inside && document.body.dataset.view === 'edit' ? toPage({ clientX, clientY }) : null;
}

export const viewOf = () => ({ ...view, width: room.clientWidth, height: room.clientHeight });

/* Drawing on top */

const svg = (tag, attributes) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
};
const outline = (corners, name) => svg('polygon', { points: corners.map((corner) => toRoom(corner).map((value) => value.toFixed(1)).join()).join(' '), class: name });
const middle = ([ax, ay], [bx, by]) => [(ax + bx) / 2, (ay + by) / 2];

function draw() {
  const parts = [];
  if (state.comp && !state.playing) {
    if (hovered && !boxes.has(hovered.index)) parts.push(outline(hovered.corners, 'hovered'));
    for (const box of boxes.values()) if (box.shown) parts.push(outline(box.corners, box.index === writing ? 'writing' : 'selected'));
    if (boxes.size === 1 && writing === null && tool === 'select') parts.push(...grips([...boxes.values()][0]));
    for (const { x, y, from, to } of guides) {
      const [[x1, y1], [x2, y2]] = x === undefined ? [toRoom([from, y]), toRoom([to, y])] : [toRoom([x, from]), toRoom([x, to])];
      parts.push(svg('line', { x1, y1, x2, y2, class: 'guide' }));
    }
    if (drawing) {
      const { x, y, w, h, line } = drawing;
      if (line) {
        const [[x1, y1], [x2, y2]] = line.map(toRoom);
        parts.push(svg('line', { x1, y1, x2, y2, class: 'selected' }));
      } else parts.push(outline([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], drawing.many ? 'marquee' : 'selected'));
    }
  }
  over.replaceChildren(...parts);
  notes.draw($('spots'), view, state.comp);
  placeWords();
}

const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];

/** The handles around one element, for what it lets itself do. */
function grips({ index, corners, shown }) {
  const node = editor.node(index);
  if (!shown || !node || has(node, 'data-locked') || editor.layerOf(index)?.locked) return [];
  const [a, b, c, d] = corners.map(toRoom);
  const kind = kindOf(state.doc, node);
  const [w, h] = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1])];
  const turned = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const parts = [];
  const at = (hx, hy) => [0, 1].map((i) => (a[i] + c[i]) / 2 + (hx * (b[i] - a[i])) / 2 + (hy * (d[i] - a[i])) / 2);
  const add = (hx, hy) => {
    const [x, y] = at(hx, hy);
    const angle = Math.atan2(hy, hx) + turned;
    const cursor = CURSORS[((Math.round((angle / Math.PI) * 4) % 4) + 4) % 4];
    const reach = svg('circle', { cx: x, cy: y, r: 11, class: 'reach', 'data-grip': `${hx},${hy}` });
    reach.style.cursor = cursor;
    parts.push(reach);
    parts.push(svg('rect', { x: x - 4, y: y - 4, width: 8, height: 8, rx: 1.5, class: 'grip', transform: `rotate(${(turned * 180) / Math.PI} ${x} ${y})` }));
  };
  if (kind === 'shape' && isLine(get(node, 'data-shape'))) {
    add(-1, 0);
    add(1, 0);
    return parts;
  }
  // On the side that points up, unless there is no room for it.
  const up = at(0, -1);
  const away = [up[0] + Math.sin(turned) * 24, up[1] - Math.cos(turned) * 24];
  const low = at(0, 1);
  const spot = away[1] < 10 ? [low[0] - Math.sin(turned) * 24, low[1] + Math.cos(turned) * 24] : away;
  parts.push(svg('line', { x1: (away[1] < 10 ? low : up)[0], y1: (away[1] < 10 ? low : up)[1], x2: spot[0], y2: spot[1], class: 'selected' }));
  parts.push(svg('circle', { cx: spot[0], cy: spot[1], r: 5, class: 'grip' }), svg('circle', { cx: spot[0], cy: spot[1], r: 12, class: 'reach turn', 'data-grip': 'turn' }));
  if (w > 28) for (const side of kind === 'text' ? [] : [-1, 1]) add(0, side);
  if (h > 28 || kind === 'text') for (const side of [-1, 1]) add(side, 0);
  if (kind !== 'text' || h > 28) for (const corner of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) add(...corner);
  return parts;
}

let asking = 0;

/** Measures what is selected and draws it again. */
export async function refresh() {
  const turn = ++asking;
  if (!state.comp || state.playing || hand) return draw();
  if (page.doc !== state.doc) return; // the page is not there yet, and will say so
  const wanted = state.selected.length ? state.selected : [state.comp.root.index];
  const found = await page.call('measure', wanted).catch(() => null);
  if (turn !== asking || !found || hand) return;
  if (!state.selected.length) [ground] = found;
  boxes = new Map(state.selected.length ? found.filter(Boolean).map((box) => [box.index, box]) : []);
  if (hovered && !editor.node(hovered.index)) hovered = null;
  draw();
  inspector.measured();
}

export const boxOf = (index) => boxes.get(index) ?? null;
export const groundOf = () => ground;

/* What is under the mouse */

/** The element a click means, from the ones that lie on top of each other there: a whole text and
    not one word of it, a whole drawing and not one line in it. */
function meant(chain) {
  for (const index of [...chain].reverse()) if (editor.node(index) && kindOf(state.doc, editor.node(index)) !== 'group') return index;
  return chain[0] ?? null;
}

const under = (point) => (page.doc === state.doc ? page.call('hit', ...point).catch(() => []) : Promise.resolve([]));

let looking = false;
let lookNext = null;
async function look(event) {
  lookNext = event && toPage(event);
  if (looking) return;
  looking = true;
  while (lookNext) {
    const point = lookNext;
    lookNext = null;
    const index = meant(await under(point));
    if (index === (hovered?.index ?? null)) continue;
    const [box] = index === null ? [] : await page.call('measure', [index]).catch(() => []);
    hovered = box ? { index, corners: box.corners } : null;
    room.classList.toggle('over-something', Boolean(box));
    if (!hand) draw();
  }
  looking = false;
}

function lookAway() {
  lookNext = null;
  if (!hovered) return;
  hovered = null;
  draw();
}

/* Trying out a change. The page follows the hand, and the file only gets what came out of it. */

/** What the hand is doing, or null. Meanwhile nothing else may move the outlines. */
let hand = null;

class Trial {
  #next = null;
  #busy = null;
  #result = null;

  constructor(indexes) {
    this.doc = state.doc;
    this.before = indexes.map((index) => ({ index, style: get(editor.node(index), 'style'), attrs: { 'data-animate': get(editor.node(index), 'data-animate') } }));
    hand = this;
  }

  /** @param list for each element what `arrange` needs: { index, styles, attrs, by, keep, shape } */
  show(list) {
    this.#next = list.map((one) => ({ ...this.before.find(({ index }) => index === one.index), ...one }));
    this.#busy ??= this.#run().finally(() => (this.#busy = null));
  }

  async #run() {
    while (this.#next && hand === this) {
      const list = this.#next;
      this.#next = null;
      const answer = await page.call('arrange', list).catch(() => null);
      if (!answer || hand !== this) return;
      this.#result = { list, styles: answer.styles };
      for (const box of answer.boxes) if (box && boxes.has(box.index)) boxes.set(box.index, box);
      draw();
      inspector.measured();
    }
  }

  async keep(options) {
    while (this.#busy) await this.#busy;
    if (hand === this) hand = null;
    guides = [];
    const result = this.#result;
    if (!result || state.doc !== this.doc) return refresh();
    editor.edit(result.list.flatMap((one, i) => editor.writeArranged({ ...one, attrs: changed(one.attrs, this.before.find(({ index }) => index === one.index).attrs) }, result.styles[i])), options);
    return refresh();
  }

  async drop() {
    while (this.#busy) await this.#busy;
    if (hand === this) hand = null;
    guides = [];
    if (this.#result) await page.call('arrange', this.before.map((one) => ({ ...one, shape: this.#result.list.find(({ index, shape }) => index === one.index && shape) ? drawnNow(one.index) : undefined }))).catch(() => {});
    return refresh();
  }
}

const changed = (attrs = {}, before) => Object.fromEntries(Object.entries(attrs).filter(([name, value]) => value !== before[name]));

/** The drawing as it is in the file, to go back to. */
function drawnNow(index) {
  const node = editor.node(index);
  const path = node.children.find(({ tag }) => tag === 'path');
  return path ? { viewBox: get(node, 'viewbox') ?? '', d: get(path, 'd') ?? '' } : undefined;
}

/** Esc gives up what the hand is doing. True when there was something. */
export function dropHand() {
  if (!hand) return false;
  void hand.drop();
  return true;
}

/* Lines to jump to */

const bounds = (corners) => {
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  return { x: Math.min(...xs), y: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};
const around = (list) => ({ x: Math.min(...list.map(({ x }) => x)), y: Math.min(...list.map(({ y }) => y)), right: Math.max(...list.map(({ right }) => right)), bottom: Math.max(...list.map(({ bottom }) => bottom)) });

/** The edges and middles of the composition and of everything else that shows. */
async function linesAround(indexes) {
  const own = new Set(indexes.flatMap((index) => [index, ...[...within(editor.node(index))].map((node) => node.index)]));
  for (const index of indexes) for (let one = editor.node(index); one; one = one.parent) own.add(one.index);
  const others = state.comp.layers.filter(({ index, kind }) => kind !== 'audio' && !own.has(index)).map(({ index }) => index);
  const found = others.length ? await page.call('measure', others).catch(() => []) : [];
  const { width, height } = state.comp;
  const all = [{ x: 0, y: 0, right: width, bottom: height }, ...found.filter((box) => box?.shown).map(({ corners }) => bounds(corners))];
  return {
    x: all.flatMap(({ x, right, y, bottom }) => [x, (x + right) / 2, right].map((at) => ({ at, from: y, to: bottom }))),
    y: all.flatMap(({ x, right, y, bottom }) => [y, (y + bottom) / 2, bottom].map((at) => ({ at, from: x, to: right }))),
  };
}

/** The smallest step that brings one of these places onto a line, with that line. */
function nearest(places, lines) {
  let best = null;
  for (const place of places) {
    for (const line of lines) {
      const step = line.at - place;
      if (Math.abs(step) <= REACH / view.scale && (!best || Math.abs(step) < Math.abs(best.step) - 0.01)) best = { step, line };
    }
  }
  return best;
}

/* Moving */

const free = (index) => !has(editor.node(index), 'data-locked') && !editor.layerOf(index)?.locked;

async function startMove() {
  const indexes = outermost(editor.selectedNodes()).map(({ index }) => index).filter(free);
  if (!indexes.length) return null;
  const trial = new Trial(indexes);
  const [measured, lines] = await Promise.all([page.call('measure', indexes).catch(() => []), linesAround(indexes)]);
  boxes = new Map(measured.filter(Boolean).map((one) => [one.index, one]));
  const box = around([...boxes.values()].map(({ corners }) => bounds(corners)));
  return {
    move(event, dx, dy) {
      let [x, y] = [dx / view.scale, dy / view.scale];
      if (event.shiftKey) [x, y] = Math.abs(x) > Math.abs(y) ? [x, 0] : [0, y];
      guides = [];
      if (!event.metaKey) {
        const [w, h] = [box.right - box.x, box.bottom - box.y];
        const near = REACH / view.scale;
        // A hand that goes one way and wavers a little keeps the other side where it was.
        const steady = (by, other, found) => (Math.abs(by) <= near && Math.abs(other) > near * 3 && (!found || Math.abs(by) <= Math.abs(found.step)) ? { step: -by } : found);
        const sideways = event.shiftKey && !x ? null : steady(x, y, nearest([box.x + x, box.x + x + w / 2, box.right + x], lines.x));
        const upright = event.shiftKey && !y ? null : steady(y, x, nearest([box.y + y, box.y + y + h / 2, box.bottom + y], lines.y));
        x += sideways?.step ?? 0;
        y += upright?.step ?? 0;
        if (sideways?.line) guides.push({ x: sideways.line.at, from: Math.min(sideways.line.from, box.y + y), to: Math.max(sideways.line.to, box.bottom + y) });
        if (upright?.line) guides.push({ y: upright.line.at, from: Math.min(upright.line.from, box.x + x), to: Math.max(upright.line.to, box.right + x) });
      }
      trial.show(indexes.map((index) => ({ index, ...editor.moved(index, [x, y]) })));
    },
    stop: () => trial.keep(),
  };
}

/* Making it larger or smaller */

/** Kinds that look wrong when only one side changes. */
const EVEN = new Set(['image', 'video', 'comp', 'three', 'blender']);
const dot = ([ax, ay], [bx, by]) => ax * bx + ay * by;
const tidy = (value) => Math.round(value * 10) / 10;
const pixels = (value) => `${tidy(value)}px`;

async function startSize(grip, from) {
  const [index] = state.selected;
  const box = boxes.get(index);
  const node = editor.node(index);
  if (!box || !free(index)) return null;
  const [hx, hy] = grip.split(',').map(Number);
  const kind = kindOf(state.doc, node);
  const [a, b, c, d] = box.corners;
  const [across, along] = [[b[0] - a[0], b[1] - a[1]], [d[0] - a[0], d[1] - a[1]]];
  const [shownWidth, shownHeight] = [Math.hypot(...across) || 1, Math.hypot(...along) || 1];
  const [right, down] = [across.map((value) => value / shownWidth), along.map((value) => value / shownHeight)];
  // On the screen it may be larger than its styles say, because a motion or its parent scales it.
  const [sx, sy] = [shownWidth / (box.width || 1), shownHeight / (box.height || 1)];
  const own = styleOf(node);
  const upright = Math.abs(across[1]) < 0.5 && across[0] > 0;
  const trial = new Trial([index]);
  const lines = await linesAround([index]);

  if (kind === 'shape' && isLine(get(node, 'data-shape'))) {
    // A line has two ends. One stays, the other goes where the hand goes.
    const still = hx > 0 ? middle(a, d) : middle(b, c);
    const lean = (Math.atan2(across[1], across[0]) * 180) / Math.PI - (Number.parseFloat(box.look.rotate) || 0);
    return {
      move(event) {
        let point = toPage(event);
        guides = [];
        if (event.shiftKey) point = straight(still, point);
        else if (!event.metaKey) point = snapped(point, lines);
        const [dx, dy] = [(point[0] - still[0]) * hx, (point[1] - still[1]) * hx];
        const width = Math.max(Math.hypot(dx, dy) / sx, 1);
        const turn = (Math.atan2(dy, dx) * 180) / Math.PI - lean;
        trial.show([{ index, styles: { width: pixels(width), rotate: Math.abs(turn) < 0.05 ? null : `${tidy(turn)}deg` }, keep: [-hx, 0], shape: reshape(node, tidy(width), box.height) ?? undefined }]);
      },
      stop: () => trial.keep(),
    };
  }

  const sizes = (event) => {
    let point = toPage(event);
    guides = [];
    if (!event.metaKey && upright && !event.altKey) {
      const edge = [hx < 0 ? a[0] : b[0], hy < 0 ? a[1] : d[1]];
      const place = [edge[0] + point[0] - from[0], edge[1] + point[1] - from[1]];
      const jumped = snapped(place, lines, [hx !== 0, hy !== 0]);
      point = [point[0] + jumped[0] - place[0], point[1] + jumped[1] - place[1]];
    }
    const moved = [point[0] - from[0], point[1] - from[1]];
    const twice = event.altKey ? 2 : 1;
    let [w, h] = [box.width + (hx * dot(moved, right) * twice) / sx, box.height + (hy * dot(moved, down) * twice) / sy];
    const even = hx && hy && (kind === 'text' || EVEN.has(kind) !== event.shiftKey);
    if (even) {
      const share = Math.max((w / box.width + h / box.height) / 2, 4 / Math.max(box.width, box.height));
      [w, h] = [box.width * share, box.height * share];
    }
    return [Math.max(w, 1), Math.max(h, 1), event.altKey ? [0, 0] : [-hx, -hy]];
  };

  return {
    move(event) {
      const [w, h, keep] = sizes(event);
      const styles = {};
      if (kind === 'text' && hx && hy) {
        // A corner of a text makes the letters larger.
        const share = w / box.width;
        const scaled = (name) => /px$/.test(own[name] ?? '') && (styles[name] = pixels(Number.parseFloat(own[name]) * share));
        styles['font-size'] = pixels(Math.max(Number.parseFloat(box.look['font-size']) * share, 1));
        for (const name of ['line-height', 'letter-spacing']) scaled(name);
        if (box.sized.width) styles.width = pixels(w - box.extra[0]);
        if (box.sized.height) styles.height = pixels(h - box.extra[1]);
      } else {
        if (hx) styles.width = pixels(Math.max(w - box.extra[0], 1));
        if (hy) styles.height = pixels(Math.max(h - box.extra[1], 1));
        if (box.look.display === 'inline') styles.display = 'inline-block';
        if ((kind === 'image' || kind === 'video') && !(hx && hy) && box.look['object-fit'] === 'fill') styles['object-fit'] = 'cover';
      }
      trial.show([{ index, styles, keep, shape: reshape(node, hx ? tidy(w) : box.width, hy ? tidy(h) : box.height) ?? undefined }]);
    },
    stop: () => trial.keep(),
  };
}

/** Brings a point onto lines close to it. */
function snapped([x, y], lines, [sideways, upright] = [true, true]) {
  const [one, other] = [sideways && nearest([x], lines.x), upright && nearest([y], lines.y)];
  const point = [x + (one ? one.step : 0), y + (other ? other.step : 0)];
  if (one) guides.push({ x: one.line.at, from: Math.min(one.line.from, y), to: Math.max(one.line.to, y) });
  if (other) guides.push({ y: other.line.at, from: Math.min(other.line.from, x), to: Math.max(other.line.to, x) });
  return point;
}

/** The point on a line in steps of 45 degrees, for ⇧. */
function straight(from, to) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const length = dx * Math.cos(angle) + dy * Math.sin(angle);
  return [from[0] + Math.cos(angle) * length, from[1] + Math.sin(angle) * length];
}

/* Turning */

function startTurn(from) {
  const [index] = state.selected;
  const box = boxes.get(index);
  if (!box || !free(index)) return null;
  const [a, b, c] = box.corners;
  const centre = middle(a, c);
  const angleTo = ([x, y]) => (Math.atan2(y - centre[1], x - centre[0]) * 180) / Math.PI;
  const shown = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  const animated = editor.animated(index, 'rotate');
  const before = Number.parseFloat(animated ?? box.look.rotate) || 0;
  const trial = new Trial([index]);
  return {
    move(event) {
      let by = angleTo(toPage(event)) - angleTo(from);
      const now = shown + by;
      const step = event.shiftKey ? 15 : 90;
      const even = Math.round(now / step) * step;
      if (event.shiftKey || (!event.metaKey && Math.abs(now - even) < 3)) by = even - shown;
      const turn = tidy(((((before + by + 180) % 360) + 360) % 360) - 180);
      trial.show([animated === null ? { index, styles: { rotate: turn ? `${turn}deg` : null } } : { index, attrs: editor.keyed(index, { rotate: turn }) }]);
    },
    stop: () => trial.keep(),
  };
}

/* The mouse */

room.addEventListener('pointerdown', (down) => {
  if (!state.comp || down.target.closest('#words, #note')) return;
  document.activeElement?.blur?.();
  if (down.button === 1) return pan(down);
  if (down.button !== 0) return;
  if (state.playing) editor.pause();
  const from = toPage(down);
  if (tool === 'comment') return notes.point(down, from);
  if (tool !== 'select') return drawNew(down, from);
  lookAway();

  const { grip } = down.target.dataset ?? {};
  let wasSelected = false;
  /** What is under the mouse. It is selected right away, so a drag can start with it. */
  const ready = (grip ? Promise.resolve([]) : under(from)).then((chain) => {
    const target = grip ? undefined : meant(chain);
    wasSelected = chain.some((index) => state.selected.includes(index));
    if (typeof target === 'number' && !wasSelected) editor.select([target], { add: down.shiftKey });
    return target;
  });
  let work = null;
  let last = null;
  let over = false;
  drag(down, {
    async start() {
      room.classList.add('dragging');
      const target = await ready;
      const begun = await (grip === 'turn' ? startTurn(from) : grip ? startSize(grip, from) : target === null ? startMarquee(from, down.shiftKey) : startMove());
      begun?.move(...last);
      if (over) return begun?.stop(); // a quick hand was done before the page had answered
      work = begun;
    },
    move(...now) {
      last = now;
      work?.move(...now);
    },
    async stop(event, dragged) {
      room.classList.remove('dragging');
      over = true;
      if (dragged) return work?.stop();
      const target = await ready;
      if (target === null && !event.shiftKey) editor.select([]);
      // A click on something that was selected already can mean one part of it.
      else if (typeof target === 'number' && wasSelected) editor.select([target], { add: event.shiftKey });
    },
  });
});

/** A box around several layers selects all of them. */
async function startMarquee(from, add) {
  const before = add ? state.selected : [];
  const layers = state.comp.layers.filter(({ index, kind, inside }) => inside === null && kind !== 'audio' && free(index)).map(({ index }) => index);
  const found = (await page.call('measure', layers).catch(() => [])).filter((box) => box?.shown).map(({ index, corners }) => ({ index, ...bounds(corners) }));
  let chosen = [];
  return {
    move(event) {
      const [x, y] = toPage(event);
      drawing = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]), many: true };
      const [right, bottom] = [drawing.x + drawing.w, drawing.y + drawing.h];
      chosen = found.filter((box) => box.x < right && box.right > drawing.x && box.y < bottom && box.bottom > drawing.y).map(({ index }) => index);
      draw();
    },
    stop() {
      drawing = null;
      editor.select([...before, ...chosen]);
    },
  };
}

function pan(down) {
  const start = { x: view.x, y: view.y };
  down.preventDefault();
  drag(down, {
    slip: 0,
    move: (_, dx, dy) => {
      Object.assign(view, { x: start.x + dx, y: start.y + dy, fitted: false });
      place();
    },
  });
}

room.addEventListener('pointermove', (event) => {
  if (event.buttons || tool !== 'select' || state.playing || !state.comp || writing !== null || event.target.dataset?.grip) return;
  void look(event);
});
room.addEventListener('pointerleave', lookAway);

room.addEventListener('dblclick', async (event) => {
  if (tool !== 'select' || !state.comp || event.target.closest('#words, #note')) return;
  const index = meant(await under(toPage(event)));
  if (index === null) return;
  const kind = kindOf(state.doc, editor.node(index));
  if (kind === 'text' && free(index)) await startWriting(index, toPage(event));
  if (kind === 'comp') editor.enterPrecomp(index);
});

room.addEventListener('contextmenu', async (event) => {
  event.preventDefault();
  if (!state.comp || event.target.closest('#words, #note')) return;
  const at = { x: event.clientX, y: event.clientY };
  const chain = await under(toPage(event));
  const target = meant(chain);
  if (target !== null && !chain.some((index) => state.selected.includes(index))) editor.select([target]);
  menu(at, target === null ? emptyMenu() : editor.layerMenu());
});

const emptyMenu = () => [
  { label: 'Add text', keys: 'T', act: () => setTool('text') },
  ...Object.entries(SHAPES).slice(0, 3).map(([kind, label]) => ({ label: `Add ${label.toLowerCase()}`, act: () => editor.addShape(kind) })),
  null,
  { label: 'Paste', keys: '⌘V', act: () => editor.paste().catch(toast) },
  { label: 'Select all', keys: '⌘A', act: editor.selectAll },
  null,
  { label: 'Comment here', keys: 'C', act: () => setTool('comment') },
];

room.addEventListener(
  'wheel',
  (event) => {
    if (!state.comp || event.target.closest('#note')) return;
    event.preventDefault();
    const box = room.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey) return zoomTo(view.scale * Math.exp(-event.deltaY * 0.006), event.clientX - box.left, event.clientY - box.top);
    Object.assign(view, { x: view.x - event.deltaX, y: view.y - event.deltaY, fitted: false });
    place();
    if (hovered) lookAway();
  },
  { passive: false },
);

// Two fingers on the trackpad.
let pinched = 1;
room.addEventListener('gesturestart', (event) => {
  event.preventDefault();
  pinched = view.scale;
});
room.addEventListener('gesturechange', (event) => {
  event.preventDefault();
  const box = room.getBoundingClientRect();
  zoomTo(pinched * event.scale, event.clientX - box.left, event.clientY - box.top);
});

new ResizeObserver(() => (view.fitted ? fit() : place())).observe(room);

/* Tools */

export const toolNow = () => tool;

export function setTool(next) {
  tool = next;
  room.dataset.tool = next === 'select' ? 'select' : next === 'text' ? 'text' : 'draw';
  $('tool-select').ariaPressed = String(next === 'select');
  $('tool-text').ariaPressed = String(next === 'text');
  $('tool-shape').ariaPressed = String(next in SHAPES);
  $('tool-comment').ariaPressed = String(next === 'comment');
  if (next in SHAPES) $('tool-shape').replaceChildren(icon(next === 'rectangle' ? 'shape' : next), icon('down', 10));
  lookAway();
  draw();
}

$('tool-select').onclick = () => setTool('select');
$('tool-text').onclick = () => setTool('text');
$('tool-comment').onclick = () => setTool('comment');
$('tool-shape').onclick = () => menu($('tool-shape'), Object.entries(SHAPES).map(([kind, label]) => ({ label, icon: kind === 'rectangle' ? 'shape' : kind, keys: { rectangle: 'R', ellipse: 'O', line: 'L' }[kind], act: () => setTool(kind) })));
$('zoom').onclick = () =>
  menu($('zoom'), [
    { label: 'Fit', keys: '⌘0', act: fit, on: view.fitted },
    { label: '50%', act: () => zoomTo(0.5) },
    { label: '100%', act: actualSize },
    { label: '200%', act: () => zoomTo(2) },
    null,
    { label: 'Zoom in', keys: '⌘+', act: zoomIn },
    { label: 'Zoom out', keys: '⌘−', act: zoomOut },
  ]);

/** A new text or shape, as large as the box that is drawn. A click gives it a usual size. */
function drawNew(down, from) {
  const kind = tool;
  const line = isLine(kind);
  let lines = null;
  void linesAround([]).then((found) => (lines = found));
  const boxTo = (event) => {
    let to = toPage(event);
    guides = [];
    if (event.shiftKey && line) to = straight(from, to);
    else if (lines && !event.metaKey) to = snapped(to, lines);
    if (line) return { line: [from, to] };
    let [w, h] = [to[0] - from[0], to[1] - from[1]];
    if (event.shiftKey) [w, h] = [Math.sign(w) * Math.max(Math.abs(w), Math.abs(h)), Math.sign(h) * Math.max(Math.abs(w), Math.abs(h))];
    return { x: Math.min(from[0], from[0] + w), y: Math.min(from[1], from[1] + h), w: Math.abs(w), h: Math.abs(h) };
  };
  drag(down, {
    move(event) {
      drawing = boxTo(event);
      draw();
    },
    async stop(event, dragged) {
      const box = dragged ? boxTo(event) : null;
      [drawing, guides] = [null, []];
      setTool('select');
      if (kind === 'text') {
        const [target] = dragged ? [] : [meant(await under(from))];
        // A click on a text writes in that text.
        if (target !== undefined && target !== null && kindOf(state.doc, editor.node(target)) === 'text' && free(target)) {
          editor.select([target]);
          return startWriting(target, from);
        }
        const size = Math.max(Math.round(Math.min(state.comp.width, state.comp.height) / 11), 8);
        editor.addText(box ? { x: box.x, y: box.y, w: Math.max(box.w, size) } : { x: from[0], y: from[1] - size * 0.6 });
        return startWriting(state.selected[0]);
      }
      if (box?.line) {
        const [[ax, ay], [bx, by]] = box.line;
        const [w, h] = [Math.hypot(bx - ax, by - ay), kind === 'arrow' ? 48 : 20];
        return editor.addShape(kind, { x: (ax + bx) / 2 - w / 2, y: (ay + by) / 2 - h / 2, w, h, turn: tidy((Math.atan2(by - ay, bx - ax) * 180) / Math.PI) });
      }
      if (box) return editor.addShape(kind, box);
      const usual = editor.usualSize(kind);
      return editor.addShape(kind, { x: from[0] - usual.w / 2, y: from[1] - usual.h / 2, ...usual });
    },
  });
}

/* Writing in a text */

export const isWriting = () => writing !== null;
/** True while a hand moves or draws something. */
export const isHolding = () => hand !== null || drawing !== null;

/** @param point where the cursor goes. Without one, all of the text is selected. */
export async function startWriting(index, point = []) {
  editor.pause();
  editor.select([index]);
  const layer = editor.layerOf(index);
  // It has to show, or there is nothing to write on.
  if (layer && (state.time < layer.start - 0.001 || state.time >= layer.start + layer.duration)) editor.go(layer.start);
  await editor.settled();
  if (page.doc !== state.doc || !editor.node(index)) return;
  document.body.classList.add('writing');
  page.frame.focus();
  const ready = await page.call('write', index, ...point).catch(() => false);
  if (!ready) return document.body.classList.remove('writing');
  writing = index;
  hovered = null;
  await refresh();
}

/** Stops the writing and returns { index, html, empty }, or null when nobody was writing. */
export async function takeWords() {
  if (writing === null) return null;
  const words = await page.call('finish').catch(() => null);
  stopWriting();
  return words;
}

function stopWriting() {
  writing = null;
  document.body.classList.remove('writing');
  page.frame?.blur();
  window.focus();
}

export async function finishWriting() {
  const words = await takeWords();
  if (words) keepWords(words);
}

/** The page says that the person is done. */
export function written(words) {
  if (writing === null) return;
  stopWriting();
  if (words) keepWords(words);
}

const plain = (html) => html.replace(/<br\s*\/?>/gi, '<br>').replace(/\s+/g, ' ').replace(/&nbsp;/g, ' ').trim();

export function keepWords({ index, html, empty }) {
  const node = editor.node(index);
  if (!node) return;
  if (empty) return editor.removeNodes([node]);
  // A browser writes the same thing a little differently. That alone is no change.
  if (plain(innerOf(state.doc, node)) !== plain(html)) editor.setWords(index, html);
  else void refresh();
}

/** The outline grows along with the text. */
export function typing(box) {
  if (box.index !== writing) return;
  boxes.set(box.index, box);
  draw();
}

/** Gives the words that are selected another look, or the whole text when none are. */
export async function dress(styles, options) {
  if (writing !== null && (await page.call('dress', styles).catch(() => false))) return;
  editor.style(styles, options);
}

/* The small buttons above a text while somebody writes in it */

const words = $('words');
const toggles = [
  ['B', 'Bold', 'font-weight', '700', '400'],
  ['I', 'Italic', 'font-style', 'italic', 'normal'],
  ['U', 'Underline', 'text-decoration-line', 'underline', 'none'],
];
const pressed = {};
words.append(
  ...toggles.map(([letter, title, name, on, off]) =>
    make('button', { type: 'button', title, className: `letter-${letter.toLowerCase()}`, onclick: () => dress({ [name]: (pressed[name] = !pressed[name]) ? on : off }) }, letter),
  ),
  make('span', { className: 'line' }),
  make('button', { type: 'button', title: 'Smaller', onclick: () => dress({ 'font-size': '0.8em' }) }, 'A−'),
  make('button', { type: 'button', title: 'Larger', onclick: () => dress({ 'font-size': '1.25em' }) }, 'A+'),
  make('span', { className: 'line' }),
  make('span', { id: 'words-colours' }),
  make('span', { className: 'line' }),
  make('button', { type: 'button', title: 'Done (Esc)', onclick: () => finishWriting() }, 'Done'),
);
// The text has to stay in focus, or it would lose what is selected in it.
words.addEventListener('pointerdown', (event) => event.preventDefault());
words.addEventListener('mousedown', (event) => event.preventDefault());

let wordsFor = null;
function placeWords() {
  words.hidden = writing === null;
  if (writing === null) return void (wordsFor = null);
  if (wordsFor !== writing) {
    wordsFor = writing;
    const look = boxes.get(writing)?.look ?? {};
    for (const [, , name, on] of toggles) pressed[name] = name === 'font-weight' ? Number(look[name]) >= 600 : look[name] === on;
    $('words-colours').replaceChildren(
      ...['#ffffff', '#000000', ...editor.coloursInUse().filter((colour) => !['#ffffff', '#000000', '#fff', '#000'].includes(colour))].slice(0, 7).map((colour) => {
        const button = make('button', { type: 'button', title: colour, className: 'swatch', onclick: () => dress({ color: colour }) });
        button.style.setProperty('--colour', colour);
        return button;
      }),
    );
  }
  const box = boxes.get(writing);
  if (!box) return;
  const { x, y, bottom, right } = around([bounds(box.corners.map(toRoom))]);
  const top = y - words.offsetHeight - 12;
  words.style.left = `${clamp((x + right - words.offsetWidth) / 2, 8, Math.max(room.clientWidth - words.offsetWidth - 8, 8))}px`;
  words.style.top = `${clamp(top < 8 ? bottom + 12 : top, 8, Math.max(room.clientHeight - words.offsetHeight - 8, 8))}px`;
}

/* What is wrong with the composition */

/** A missing file is found twice: in the text of the composition, and by the page that asks for it. */
const isKnown = (problem) => {
  const file = problem.split('could not load /')[1];
  return Boolean(file) && state.mistakes.some(({ text }) => text.includes(`“${file}”`));
};

export function renderProblems() {
  const list = [...state.mistakes.map(({ line, text, index }) => ({ where: `Line ${line}`, text, index })), ...state.problems.filter((text) => !isKnown(text)).map((text) => ({ text }))];
  const button = $('problems');
  button.hidden = !list.length;
  button.replaceChildren(icon('warning'), String(list.length));
  button.title = list.length === 1 ? 'One problem in this composition' : `${list.length} problems in this composition`;
  button.onclick = () => {
    const lines = list.map(({ where, text, index }) =>
      make('li', {}, make('span', {}, where && make('small', {}, where), text), index !== undefined && make('button', { type: 'button', onclick: () => editor.select([index]) }, 'Select')),
    );
    const copy = () => editor.copyForAgent(`These problems showed up in ${state.path}. Please fix them:\n\n${list.map(({ where, text }) => `- ${where ? `${where}: ` : ''}${text}`).join('\n')}`);
    popover(button, make('div', { className: 'problems' }, make('ul', {}, ...lines), make('div', { className: 'row' }, make('button', { type: 'button', onclick: copy }, 'Copy for AI agent'))));
  };
}

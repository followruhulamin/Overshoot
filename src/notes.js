// Comments on a composition, right in the editor: click a spot, say what should change, and hand
// all of it to an AI agent. A comment knows which element it is about, so the agent finds the line.

import { takePictures } from './camera.js';
import * as editor from './editor.js';
import { page, state } from './editor.js';
import { drawMark } from './marks.js';
import { fileAt, project } from './project.js';
import { agentMessage, clock, reviewMarkdown } from './review.js';
import { get, lineOf, parse, plainText } from './source.js';
import * as stage from './stage.js';
import { $, drag, handOver, invoke, make, placeBeside, toast } from './ui.js';

const FILE = 'review/comments.json';

/** The comments of every composition, by its path: { id, time, shape, text, must, about, done }. */
let all = {};
/** The comment in the text box, not in the list yet. */
let writing = null;
/** The shape under the mouse while it is being drawn. */
let drawing = null;
let chosen = null;
let handing = false;

const list = () => all[state.path] ?? [];
const frameOf = (comment) => editor.frameNumber(comment.time);

/** Reads the comments of the project that was opened. */
export async function load() {
  [all, writing, drawing, chosen] = [{}, null, null, null];
  if (!fileAt(FILE)) return;
  try {
    all = JSON.parse(await invoke('read_text', { path: FILE })) ?? {};
  } catch {
    toast('The comments of this project can’t be read. They are in review/comments.json.');
  }
}

/** Shows the comments of the composition that was opened. */
export function opened() {
  cancel();
  chosen = null;
  renderList();
}

function keep(comments) {
  all = { ...all, [state.path]: comments.sort((a, b) => a.time - b.time || a.id - b.id) };
  if (!comments.length) delete all[state.path];
  invoke('write_text', { path: FILE, text: `${JSON.stringify(all, null, 2)}\n`, seen: null }).catch(toast);
  show();
}

function show() {
  renderList();
  editor.render();
}

/* Pointing */

/** Follows the mouse from a press: a point, or a box when it is dragged. */
export function point(down, from) {
  if (editor.state.playing) editor.pause();
  const inside = ([x, y]) => [Math.min(Math.max(Math.round(x), 0), state.comp.width - 1), Math.min(Math.max(Math.round(y), 0), state.comp.height - 1)];
  const [x, y] = inside(from);
  const shapeTo = (event) => {
    const [right, bottom] = inside(stage.toPage(event));
    return { x: Math.min(x, right), y: Math.min(y, bottom), w: Math.max(Math.abs(right - x), 1), h: Math.max(Math.abs(bottom - y), 1) };
  };
  drawing = { x, y };
  void stage.refresh();
  drag(down, {
    slip: 6,
    move(event) {
      drawing = shapeTo(event);
      void stage.refresh();
    },
    async stop(event, dragged) {
      const shape = dragged ? shapeTo(event) : { x, y };
      drawing = null;
      const about = await page.call('describe', shape.x + (shape.w ?? 0) / 2, shape.y + (shape.h ?? 0) / 2).catch(() => null);
      // Clicking again while writing moves the mark and keeps the text.
      const before = writing ? { ...writing, text: $('note-text').value } : { id: 1 + Math.max(0, ...list().map(({ id }) => id)), text: '', must: true };
      write({ ...before, time: state.time, shape, about });
    },
  });
}

/* Writing */

function write(comment) {
  writing = comment;
  const known = list().some(({ id }) => id === comment.id);
  $('note-when').textContent = clock(comment.time);
  $('note-about').textContent = comment.about ? nameOf(comment.about) : '';
  $('note-text').value = comment.text;
  $('note').elements['note-must'].value = comment.must ? 'yes' : 'no';
  $('note-add').textContent = known ? 'Save comment' : 'Add comment';
  $('note').hidden = false;
  placeNote();
  void stage.refresh();
  $('note-text').focus();
}

const nameOf = ({ id, tag, words }) => words || (id ? `#${id}` : `<${tag}>`);

function placeNote() {
  if (!writing) return;
  const view = stage.viewOf();
  const { shape } = writing;
  const [left, top] = [view.x + shape.x * view.scale, view.y + shape.y * view.scale];
  placeBeside($('note'), view, { left, top, right: left + (shape.w ?? 0) * view.scale, bottom: top + (shape.h ?? 0) * view.scale });
}

/** Puts what was typed in the list. An empty comment just goes away. */
export function finishWriting() {
  if (!writing) return;
  const comment = { ...writing, text: $('note-text').value.trim(), must: $('note').elements['note-must'].value === 'yes' };
  cancel();
  if (!comment.text) return;
  chosen = comment.id;
  keep([...list().filter(({ id }) => id !== comment.id), comment]);
}

function cancel() {
  if (!writing) return;
  writing = null;
  $('note').hidden = true;
  $('note-text').blur();
  void stage.refresh();
}

/** Esc closes the text box. True when there was one. */
export function giveUp() {
  if (!writing) return false;
  const lost = { ...writing, text: $('note-text').value };
  const before = list().find(({ id }) => id === lost.id)?.text ?? '';
  cancel();
  if (lost.text.trim() && lost.text !== before) toast('Comment thrown away.', () => reopen(lost));
  return true;
}

function reopen(comment) {
  finishWriting();
  editor.go(comment.time);
  stage.setTool('comment');
  write(comment);
}

$('note').onsubmit = (submit) => {
  submit.preventDefault();
  finishWriting();
};
$('note-cancel').onclick = giveUp;
$('note-text').addEventListener('input', placeNote);
$('note-text').addEventListener('keydown', (key) => {
  if (key.isComposing) return; // Enter only picks a word when typing Bangla, Chinese or Japanese
  if (key.key === 'Enter' && !key.shiftKey) {
    key.preventDefault();
    finishWriting();
  }
  if (key.key === 'Escape') {
    key.preventDefault();
    key.stopPropagation();
    giveUp();
  }
});

/* The marks on the picture and the dots above the timeline */

export function draw(canvas, view, comp) {
  const dots = devicePixelRatio;
  const size = [canvas.clientWidth, canvas.clientHeight].map((side) => Math.round(side * dots));
  if (canvas.width !== size[0] || canvas.height !== size[1]) [canvas.width, canvas.height] = size;
  const context = canvas.getContext('2d');
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, ...size);
  if (!comp || state.playing) return;
  context.translate(view.x * dots, view.y * dots);
  const scale = view.scale * dots;
  const look = { scale, unit: dots, width: comp.width * scale, height: comp.height * scale };
  const frame = editor.frameNumber();
  const mine = drawing ?? writing?.shape;
  for (const [i, comment] of list().entries()) {
    if (comment.done || !comment.shape || frameOf(comment) !== frame || comment.id === writing?.id) continue;
    drawMark(context, comment.shape, i + 1, { ...look, faint: Boolean(mine) || (stage.toolNow() !== 'comment' && comment.id !== chosen) });
  }
  if (mine) drawMark(context, mine, numberFor(writing), look);
  placeNote();
}

/** The number it has or will have in the list, which is sorted by time. */
function numberFor(comment) {
  const known = list().findIndex(({ id }) => id === comment?.id);
  return known >= 0 ? known + 1 : 1 + list().filter(({ time }) => time <= state.time).length;
}

/** @param place turns a time into pixels from the left of the ruler */
export function drawDots(holder, place, width) {
  let taken = -Infinity;
  holder.replaceChildren(
    ...list().flatMap((comment, i) => {
      if (comment.done) return [];
      const x = Math.max(place(comment.time), taken + 16);
      taken = x;
      if (x < -10 || x > width + 10) return [];
      const dot = make('button', { type: 'button', className: `dot small${comment.must ? '' : ' nice'}${comment.id === chosen ? ' selected' : ''}`, title: comment.text, onclick: () => choose(comment.id) }, String(i + 1));
      dot.style.left = `${x}px`;
      return [dot];
    }),
  );
}

/* The list */

function choose(id) {
  finishWriting();
  const comment = list().find((one) => one.id === id);
  if (!comment) return;
  chosen = id;
  editor.go(comment.time);
  document.body.dataset.side = 'comments';
  show();
}

function remove(id) {
  const before = list();
  keep(before.filter((comment) => comment.id !== id));
  toast('Comment deleted.', () => keep(before));
}

function renderList() {
  const comments = list();
  const open = comments.filter(({ done }) => !done).length;
  $('notes-count').textContent = open || '';
  $('notes-list').replaceChildren(
    ...comments.map((comment, i) =>
      make(
        'li',
        { className: `note${comment.id === chosen ? ' selected' : ''}${comment.done ? ' done' : ''}` },
        make(
          'button',
          { type: 'button', className: 'go', onclick: () => choose(comment.id), ondblclick: () => reopen(comment) },
          make('span', { className: 'top' }, make('span', { className: comment.must ? 'dot' : 'dot nice' }, String(i + 1)), make('time', {}, clock(comment.time)), comment.about && make('small', {}, nameOf(comment.about))),
          make('span', { className: 'words' }, comment.text),
        ),
        make(
          'div',
          { className: 'tools' },
          make('button', { type: 'button', onclick: () => keep(comments.map((one) => (one === comment ? { ...one, done: !one.done } : one))) }, comment.done ? 'Open again' : 'Done'),
          make('button', { type: 'button', onclick: () => reopen(comment) }, 'Edit'),
          make('button', { type: 'button', onclick: () => remove(comment.id) }, 'Delete'),
        ),
      ),
    ),
  );
  $('notes-guide').hidden = comments.length > 0;
  $('notes-hand').disabled = !open || handing;
}

/* Handing it to an agent */

$('notes-hand').onclick = () => hand();
$('notes-start').onclick = () => stage.setTool('comment');

/** Saves the comments that are still open with their pictures, and copies the message about them. */
export async function hand() {
  finishWriting();
  const comments = list().filter(({ done }) => !done);
  if (!comments.length) return toast('Press C and click the video to write a comment first.');
  if (handing) return;
  handing = true;
  const button = $('notes-hand');
  renderList();
  try {
    const { path, comp } = state;
    await editor.saveAll();
    button.textContent = 'Taking pictures…';
    const count = Math.max(Math.round(comp.duration * comp.fps), 1);
    const video = {
      name: path,
      path: `${project.path}/${path}`,
      project: project.path,
      width: comp.width,
      height: comp.height,
      fps: comp.fps,
      variable: false,
      times: Array.from({ length: count }, (_, i) => i / comp.fps),
      end: comp.duration,
      grab: await pictures(path, comp, [...new Set(comments.map(frameOf))]),
    };
    const placed = [];
    for (const comment of comments) {
      const at = Math.min(frameOf(comment), count - 1);
      placed.push({ ...comment, at, start: at, end: at, about: comment.about && { ...comment.about, line: await lineFor(comment.about) } });
    }
    await invoke('begin_review', { folder: null, comp: path });
    for (const [i, comment] of placed.entries()) {
      button.textContent = `Saving ${i + 1} of ${placed.length}…`;
      await takePictures(video, comment, i, (name, png) => invoke('save_picture', png, { headers: { name } }));
    }
    const folder = await invoke('finish_review', { markdown: reviewMarkdown(video, placed) });
    await handOver(agentMessage(video, placed, folder), () => invoke('reveal_file', { path: `${folder.slice(project.path.length + 1)}/review.md` }).catch(toast));
  } catch (error) {
    await invoke('cancel_review').catch(() => {});
    toast(`The comments were not saved. ${error.message ?? error}`);
  } finally {
    handing = false;
    button.textContent = 'Hand to AI agent';
    renderList();
  }
}

/** Takes all the pictures first, a few at a time, because the camera needs a moment to start. */
async function pictures(comp, { width, height, fps }, frames) {
  const taken = new Map();
  const size = Math.min(1, 1920 / Math.max(width, height));
  const many = Math.max(1, Math.floor(64e6 / (width * height * size * size * 4)));
  for (let i = 0; i < frames.length; i += many) {
    const some = frames.slice(i, i + many);
    const bytes = await invoke('picture_comp', { comp, times: some.map((frame) => frame / fps), scale: size });
    const head = new DataView(bytes);
    const [w, h] = [head.getUint32(0, true), head.getUint32(4, true)];
    for (const [n, frame] of some.entries()) {
      const canvas = make('canvas', { width: w, height: h });
      canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes, 8 + n * w * h * 4, w * h * 4), w, h), 0, 0);
      // The marks count in pixels of the composition, so the picture has to be that large.
      const full = size === 1 ? canvas : make('canvas', { width, height });
      if (size !== 1) full.getContext('2d').drawImage(canvas, 0, 0, width, height);
      taken.set(frame, full);
    }
  }
  return async (frame) => taken.get(frame);
}

/** Where the element is in its file now. The file may have changed since the comment was written. */
async function lineFor({ file, index, tag, id, words }) {
  const text = file === state.path ? state.doc.text : await invoke('read_text', { path: file }).catch(() => null);
  if (!text) return null;
  const doc = file === state.path ? state.doc : parse(text);
  const start = words.replace(/…$/, '');
  const says = (node) => node.tag === tag && start && (plainText(doc, node) ?? '').replace(/\s+/g, ' ').startsWith(start);
  const node = (id && doc.nodes.find((one) => get(one, 'id') === id)) || doc.nodes.find(says) || (index !== null && doc.nodes[index]?.tag === tag ? doc.nodes[index] : null);
  return node ? lineOf(doc, node) : null;
}

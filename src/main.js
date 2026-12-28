// The window: opens a video, lets you point at things, and shows the comments.

import { grab, takePictures, thumbnail } from './camera.js';
import { drawMark } from './marks.js';
import { Player } from './player.js';
import { agentMessage, clock, isStretch, rate, reviewMarkdown } from './review.js';
import { initUpdater } from './updater.js';

const { event, webview } = window.__TAURI__;
const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const player = new Player($('video'));
const updater = initUpdater({ toast });

const state = {
  /** { name, path, width, height, times, end, fps, variable } */
  video: null,
  /** Sorted by time: { id, at, start, end, shape, text, must }. Everything is a frame number. */
  comments: [],
  selected: null,
  /** The comment in the text box, not in the list yet. */
  writing: null,
  /** The shape under the mouse while dragging. */
  drawing: null,
  /** First frame of a part whose end is still to come. */
  partStart: null,
  saving: false,
};

/* Opening a video */

async function pickVideo() {
  const path = await invoke('pick_video');
  if (path) await openVideo(path);
}

let opening = 0;

async function openVideo(path) {
  if (state.saving) return toast('Wait until the review is saved.');
  finishWriting();
  const turn = ++opening;
  try {
    const opened = await invoke('open_video', { path }); // when this fails, the previous video stays open
    if (turn !== opening) return;
    state.video = null;
    show('starting');
    const video = await loadVideo(opened);
    if (turn !== opening) return;
    const answer = opened.changed ? await askAboutChange(opened.comments.length) : 'yes';
    start(video, opened.comments, answer !== 'no');
  } catch (error) {
    if (turn !== opening) return;
    if (!state.video) show('welcome');
    toast(error.message ?? error);
  }
}

async function loadVideo({ name, path, url, frames }) {
  const element = $('video');
  await new Promise((loaded, failed) => {
    element.onloadeddata = loaded;
    element.onerror = () => failed(new Error(`This Mac can’t play “${name}”. Export it as H.264, HEVC or ProRes and try again.`));
    element.src = url;
  });
  // Without a frame table, step through the video at 30 frames per second.
  const guess = () => ({ times: Array.from({ length: Math.max(1, Math.ceil(element.duration * 30)) }, (_, i) => i / 30), end: element.duration, fps: null });
  return { name, path, width: element.videoWidth, height: element.videoHeight, variable: false, ...(frames ?? guess()) };
}

function askAboutChange(count) {
  return ask({
    title: 'This video has changed',
    text: `You wrote ${count === 1 ? 'a comment' : `${count} comments`} on an earlier version. Keep ${count === 1 ? 'it' : 'them'} to check the fixes, or start a new review?`,
    yes: 'Keep comments',
    no: 'Start new review',
  });
}

function start(video, comments, keep) {
  const last = video.times.length - 1;
  const fit = (frame) => Math.min(frame, last); // a new version can be shorter
  const old = comments.map((comment) => ({ ...comment, at: fit(comment.at), start: fit(comment.start), end: fit(comment.end) }));
  Object.assign(state, { video, comments: keep ? old : [], selected: null, partStart: null, drawing: null });
  thumbnails.forEach((image) => URL.revokeObjectURL(image.src));
  thumbnails.clear();
  $('title').textContent = video.name;
  $('facts').textContent = `${video.width}×${video.height}` + (video.fps ? `, ${video.variable ? 'about ' : ''}${rate(video.fps)}` : '');
  $('frame').style.setProperty('--shape', video.width / video.height);
  show('work');
  player.load(video.times, video.end);
  if (!keep) {
    saveComments();
    toast('New review started.', () => {
      state.comments = old;
      saveComments();
      render();
    });
  }
  render();
  drawFilm();
}

const show = (view) => (document.body.dataset.view = view);

/* Pointing */

function toVideo({ clientX, clientY }) {
  const box = $('frame').getBoundingClientRect();
  const pixel = (at, size, pixels) => Math.min(Math.max(Math.floor((at / size) * pixels), 0), pixels - 1);
  return { x: pixel(clientX - box.left, box.width, state.video.width), y: pixel(clientY - box.top, box.height, state.video.height) };
}

/** A small slip of the mouse is still a click. */
function shapeBetween(from, to) {
  const slip = (6 * state.video.width) / $('frame').clientWidth;
  const [w, h] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
  if (w < slip && h < slip) return from;
  return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.max(w, 1), h: Math.max(h, 1) };
}

$('frame').addEventListener('pointerdown', (down) => {
  if (down.button !== 0) return;
  down.preventDefault(); // keeps the text box in focus
  const still = player.pause();
  const from = toVideo(down);
  const element = $('frame');
  element.setPointerCapture(down.pointerId);
  state.drawing = from;
  drawMarks();
  const move = (moved) => {
    state.drawing = shapeBetween(from, toVideo(moved));
    drawMarks();
  };
  const stop = async (up) => {
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', stop);
    element.removeEventListener('pointercancel', stop);
    const shape = up.type === 'pointerup' ? shapeBetween(from, toVideo(up)) : null;
    await still;
    state.drawing = null;
    if (shape) pointAt(shape);
    else drawMarks();
  };
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', stop);
  element.addEventListener('pointercancel', stop);
});

/** Clicking again while writing moves the mark and keeps the text. */
function pointAt(shape) {
  if (state.writing) write({ ...state.writing, at: player.frame, shape, text: $('text').value });
  else write(commentHere({ shape }));
}

const commentHere = (more) => ({ id: 1 + Math.max(0, ...state.comments.map((comment) => comment.id)), at: player.frame, start: player.frame, end: player.frame, shape: null, text: '', must: true, ...more });

async function commentOnFrame() {
  finishWriting();
  await player.pause();
  write(commentHere());
}

function startPart() {
  finishWriting();
  state.partStart = player.frame;
  render();
}

async function endPart() {
  if (state.partStart === null) return toast('Press I where the part starts, then O where it ends.');
  await player.pause();
  const [start, end] = [state.partStart, player.frame].sort((a, b) => a - b);
  state.partStart = null;
  write(commentHere({ start, end }));
}

/* Writing */

function write(comment) {
  state.writing = comment;
  const known = state.comments.some(({ id }) => id === comment.id);
  $('when').textContent = when(comment);
  $('nudge').hidden = Boolean(comment.shape);
  $('text').value = comment.text;
  $('composer').elements.must.value = comment.must ? 'yes' : 'no';
  $('add').textContent = known ? 'Save comment' : 'Add comment';
  $('composer').hidden = false;
  render();
  placeComposer();
  $('text').focus();
}

/** Puts what was typed in the list. An empty comment just goes away. */
function finishWriting() {
  if (!state.writing) return;
  const comment = { ...state.writing, text: $('text').value.trim(), must: $('composer').elements.must.value === 'yes' };
  stopWriting();
  if (!comment.text) return render();
  state.comments = [...state.comments.filter(({ id }) => id !== comment.id), comment].sort((a, b) => a.start - b.start || a.id - b.id);
  state.selected = comment.id;
  saveComments();
  render();
  document.querySelector('.card.selected')?.scrollIntoView({ block: 'nearest' });
}

function stopWriting() {
  state.writing = null;
  $('composer').hidden = true;
  $('text').blur();
}

function cancelWriting() {
  const lost = { ...state.writing, text: $('text').value };
  const before = state.comments.find(({ id }) => id === lost.id)?.text ?? '';
  stopWriting();
  render();
  if (lost.text.trim() && lost.text !== before) toast('Comment thrown away.', () => reopen(lost));
}

async function reopen(comment) {
  finishWriting();
  await player.pause();
  await player.show(comment.at);
  write(comment);
}

/** Beside the mark, where it covers the least. */
function placeComposer() {
  if (!state.writing) return;
  const [form, stage, frame] = [$('composer'), $('stage').getBoundingClientRect(), $('frame').getBoundingClientRect()];
  const [w, h, air] = [form.offsetWidth, form.offsetHeight, 34];
  const { shape } = state.writing;
  let place = { x: (stage.width - w) / 2, y: stage.height - h - 24 };
  if (shape) {
    const scale = frame.width / state.video.width;
    const mark = { left: frame.left - stage.left + shape.x * scale, top: frame.top - stage.top + shape.y * scale };
    const [right, bottom] = [mark.left + (shape.w ?? 0) * scale, mark.top + (shape.h ?? 0) * scale];
    const middle = (mark.top + bottom - h) / 2;
    const places = [
      { x: right + air, y: middle },
      { x: mark.left - air - w, y: middle },
      { x: (mark.left + right - w) / 2, y: bottom + air },
      { x: (mark.left + right - w) / 2, y: mark.top - air - h },
    ];
    const fits = ({ x, y }, i) => (i < 2 ? x >= 8 && x + w <= stage.width - 8 : y >= 8 && y + h <= stage.height - 8);
    place = places.find(fits) ?? { x: stage.width - w - 16, y: stage.height - h - 16 };
  }
  const inside = (value, size, limit) => Math.min(Math.max(value, 8), limit - size - 8);
  form.style.left = `${inside(place.x, w, stage.width)}px`;
  form.style.top = `${inside(place.y, h, stage.height)}px`;
}

/* The list */

function when(comment) {
  const { times } = state.video;
  return isStretch(comment) ? `${clock(times[comment.start])} to ${clock(times[comment.end])}` : clock(times[comment.at]);
}

async function select(id) {
  finishWriting();
  const comment = state.comments.find((one) => one.id === id);
  if (!comment) return;
  state.selected = id;
  render();
  await player.pause();
  await player.show(comment.at);
}

function remove(id) {
  finishWriting();
  const before = state.comments;
  state.comments = before.filter((comment) => comment.id !== id);
  saveComments();
  render();
  toast('Comment deleted.', () => {
    state.comments = before;
    saveComments();
    render();
  });
}

function saveComments() {
  invoke('save_comments', { comments: state.comments }).catch(toast);
}

/** Pictures in the list. Kept, so they don't flicker when the list is drawn again. */
const thumbnails = new Map();
function thumbnailOf(comment) {
  const key = JSON.stringify([comment.id, comment.at, comment.shape]);
  if (!thumbnails.has(key)) {
    const image = make('img', { alt: '' });
    thumbnails.set(key, image);
    thumbnail(state.video, comment).then((url) => (image.src = url), () => image.remove());
  }
  return thumbnails.get(key);
}

function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

function card(comment, index) {
  const top = make('span', { className: 'top' }, make('span', { className: comment.must ? 'dot' : 'dot nice' }, index + 1), make('time', {}, when(comment)));
  if (!comment.must) top.append(make('span', { className: 'tag' }, 'Nice to have'));
  return make(
    'li',
    { className: comment.id === state.selected ? 'card selected' : 'card' },
    make('button', { className: 'go', onclick: () => select(comment.id), ondblclick: () => reopen(comment) }, top, thumbnailOf(comment), make('span', { className: 'words' }, comment.text)),
    make(
      'div',
      { className: 'tools' },
      make('button', { onclick: () => reopen(comment) }, 'Edit'),
      make('button', { onclick: () => remove(comment.id) }, 'Delete'),
    ),
  );
}

/* Drawing the window */

function render() {
  if (!state.video) return;
  const { comments } = state;
  $('count').textContent = comments.length || '';
  $('list').replaceChildren(...comments.map(card));
  $('save').disabled = !comments.length || state.saving;
  $('part').textContent = state.partStart === null ? 'Mark a part' : 'End the part here';
  $('part').classList.toggle('on', state.partStart !== null);
  renderTicks();
  renderFrame();
}

/** The numbers above the film strip. */
function renderTicks() {
  const { comments, video, selected } = state;
  if (!video) return;
  const width = $('timeline').clientWidth;
  const share = (frame) => video.times[frame] / video.end;
  let taken = -Infinity; // comments on the same moment stand side by side
  $('ticks').replaceChildren(
    ...comments.flatMap((comment, index) => {
      const dot = make('button', { className: `dot${comment.must ? '' : ' nice'}${comment.id === selected ? ' selected' : ''}`, title: comment.text, onclick: () => select(comment.id) }, index + 1);
      taken = Math.min(Math.max(share(comment.start) * width, taken + 24), width);
      dot.style.left = `${taken}px`;
      if (!isStretch(comment)) return [dot];
      const span = make('div', { className: 'span' });
      Object.assign(span.style, { left: `${share(comment.start) * 100}%`, right: `${100 - share(comment.end) * 100}%` });
      return [span, dot];
    }),
  );
}

/** The parts that change with every frame. */
function renderFrame() {
  const { video, partStart } = state;
  if (!video) return;
  const { frame } = player;
  const time = video.times[frame];
  const place = `${(time / video.end) * 100}%`;
  $('clock').textContent = clock(time);
  $('number').textContent = video.fps ? `frame ${frame}` : '';
  $('needle').style.left = place;
  $('range').hidden = partStart === null;
  if (partStart !== null) {
    const [from, to] = [partStart, frame].sort((a, b) => a - b).map((one) => (video.times[one] / video.end) * 100);
    Object.assign($('range').style, { left: `${from}%`, right: `${100 - to}%` });
  }
  const line = $('timeline');
  line.ariaValueMax = player.last;
  line.ariaValueNow = frame;
  line.ariaValueText = clock(time);
  document.body.classList.toggle('playing', player.playing);
  $('play').ariaLabel = player.playing ? 'Pause' : 'Play';
  drawMarks();
}
player.onchange = renderFrame;
for (const type of ['play', 'pause']) $('video').addEventListener(type, renderFrame);

function drawMarks() {
  const canvas = $('marks');
  const size = [canvas.clientWidth, canvas.clientHeight].map((side) => Math.round(side * devicePixelRatio));
  if (canvas.width !== size[0] || canvas.height !== size[1]) [canvas.width, canvas.height] = size;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, ...size);
  if (!state.video || player.playing) return;
  const { comments, writing, drawing } = state;
  const look = { scale: size[0] / state.video.width, unit: devicePixelRatio };
  const mine = writing ?? (drawing && commentHere());
  comments.forEach((comment, index) => {
    if (comment.shape && comment.at === player.frame && comment.id !== mine?.id) drawMark(context, comment.shape, index + 1, { ...look, faint: Boolean(mine) });
  });
  const shape = drawing ?? writing?.shape;
  if (!shape) return;
  // The number it will have in the list, which is sorted by time.
  const number = 1 + comments.filter(({ id, start }) => id !== mine.id && (start < mine.start || (start === mine.start && id < mine.id))).length;
  drawMark(context, shape, number, look);
}

new ResizeObserver(() => {
  drawMarks();
  renderTicks();
  placeComposer();
}).observe($('stage'));

/** Small frames along the timeline, to find a scene without playing. */
async function drawFilm() {
  const { video } = state;
  const cells = 24;
  $('film').replaceChildren();
  for (let i = 0; i < cells; i++) {
    const frame = Math.round(((i + 0.5) / cells) * (video.times.length - 1));
    const picture = await grab(video, frame, 200).catch(() => document.createElement('canvas'));
    if (state.video !== video) return;
    $('film').append(picture);
  }
}

/* Moving through the video */

function toggle() {
  finishWriting();
  if (player.playing) return player.pause();
  return player.play().catch(() => {}); // interrupted by a jump, which is fine
}

async function step(frames) {
  finishWriting();
  await player.pause();
  await player.show(player.frame + frames);
}

$('timeline').addEventListener('pointerdown', (down) => {
  if (down.button !== 0 || down.target.closest('.dot')) return;
  finishWriting();
  if (player.playing) player.pause();
  const line = $('timeline');
  const box = line.getBoundingClientRect();
  const scrub = ({ clientX }) => player.show(player.frameAt(((clientX - box.left) / box.width) * state.video.end));
  const stop = () => {
    line.removeEventListener('pointermove', scrub);
    line.removeEventListener('pointerup', stop);
    line.removeEventListener('pointercancel', stop);
  };
  line.setPointerCapture(down.pointerId);
  line.addEventListener('pointermove', scrub);
  line.addEventListener('pointerup', stop);
  line.addEventListener('pointercancel', stop);
  scrub(down);
});

/* Saving the review */

async function saveReview() {
  if (!state.video || state.saving) return;
  finishWriting();
  if (!state.comments.length) return toast('Add a comment before you save.');
  const { video } = state;
  const comments = structuredClone(state.comments);
  state.saving = true;
  render();
  try {
    if (!(await beginReview())) return;
    for (const [index, comment] of comments.entries()) {
      $('save').textContent = `Saving ${index + 1} of ${comments.length}…`;
      await takePictures(video, comment, index, (name, png) => invoke('save_picture', png, { headers: { name } }));
    }
    const folder = await invoke('finish_review', { markdown: reviewMarkdown(video, comments) });
    const message = agentMessage(video, comments, folder);
    $('message').textContent = message;
    await invoke('copy_text', { text: message });
    $('saved').showModal();
  } catch (error) {
    await invoke('cancel_review');
    toast(`The review was not saved. ${error.message ?? error}`);
  } finally {
    state.saving = false;
    $('save').textContent = 'Save review';
    render();
  }
}

/** False when the person gives up on choosing a folder. */
async function beginReview() {
  try {
    await invoke('begin_review', { folder: null });
    return true;
  } catch (error) {
    const answer = await ask({ title: 'Can’t save next to the video', text: `${error} Choose another folder for the review.`, yes: 'Choose folder…', no: 'Cancel' });
    const folder = answer === 'yes' ? await invoke('pick_folder') : null;
    if (!folder) return false;
    await invoke('begin_review', { folder });
    return true;
  }
}

/* Messages */

/** Resolves to 'yes' or 'no', or to '' when the question was closed with Esc. */
function ask({ title, text, yes, no }) {
  const box = $('ask');
  box.querySelector('h2').textContent = title;
  box.querySelector('p').textContent = text;
  const [left, right] = box.querySelectorAll('button');
  [left.textContent, right.textContent] = [no, yes];
  return new Promise((answer) => {
    box.returnValue = '';
    left.onclick = right.onclick = ({ target }) => box.close(target.value);
    box.onclose = () => answer(box.returnValue);
    box.showModal();
  });
}

let toastTimer = 0;
function toast(text, undo) {
  const box = $('toast');
  box.querySelector('span').textContent = text;
  const button = box.querySelector('button');
  button.hidden = !undo;
  button.onclick = () => {
    box.hidden = true;
    undo();
  };
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.hidden = true), undo ? 8000 : 6000);
}

/* Buttons, keys, menu and dropped files */

$('open').onclick = $('open-first').onclick = pickVideo;
$('save').onclick = saveReview;
$('play').onclick = toggle;
$('back').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('whole').onclick = commentOnFrame;
$('part').onclick = () => (state.partStart === null ? startPart() : endPart());
$('cancel').onclick = cancelWriting;
$('composer').onsubmit = (submit) => {
  submit.preventDefault();
  finishWriting();
};
$('text').addEventListener('input', placeComposer);
$('text').addEventListener('keydown', (key) => {
  if (key.isComposing) return; // Enter only picks a word when typing Bangla, Chinese or Japanese
  if (key.key === 'Enter' && !key.shiftKey) {
    key.preventDefault();
    finishWriting();
  }
});
$('reveal').onclick = () => invoke('show_review');
$('copy').onclick = () => invoke('copy_text', { text: $('message').textContent }).then(() => ($('copy').textContent = 'Copied'));
$('done').onclick = () => $('saved').close();
$('saved').onclose = () => ($('copy').textContent = 'Copy again');

const keys = {
  ' ': toggle,
  ArrowLeft: (key) => step(key.shiftKey ? -10 : -1),
  ArrowRight: (key) => step(key.shiftKey ? 10 : 1),
  Home: () => step(-Infinity),
  End: () => step(Infinity),
  c: commentOnFrame,
  i: startPart,
  o: endPart,
};

addEventListener('keydown', (key) => {
  if ((key.metaKey || key.ctrlKey) && key.key === ',') {
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog?.id === 'updates-settings') {
      key.preventDefault();
      openDialog.close();
    } else if (!openDialog) {
      key.preventDefault();
      updater.openSettingsModal();
    }
    return;
  }
  if (!state.video || key.metaKey || key.ctrlKey || key.altKey || document.querySelector('dialog[open]')) return;
  if (key.key === 'Escape') {
    key.preventDefault();
    if (state.writing) return cancelWriting();
    state.partStart = null;
    return render();
  }
  if (key.target.matches('textarea, input')) return;
  if (key.key === ' ' && key.target.matches('button')) return; // the space bar presses the button in focus
  const act = keys[key.key.length === 1 ? key.key.toLowerCase() : key.key];
  if (!act) return;
  key.preventDefault();
  act(key);
});

event.listen('menu', ({ payload }) => {
  if (payload === 'check-updates') {
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog && openDialog.id !== 'updates-settings') openDialog.close();
    updater.openSettingsModal();
    updater.checkForUpdates(true);
    return;
  }
  if (payload === 'update-settings') {
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog && openDialog.id !== 'updates-settings') openDialog.close();
    updater.openSettingsModal();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (payload === 'open') pickVideo();
  if (payload === 'save') saveReview();
});

webview.getCurrentWebview().onDragDropEvent(({ payload }) => {
  $('landing').hidden = payload.type !== 'enter' && payload.type !== 'over';
  if (payload.type === 'drop' && payload.paths.length) openVideo(payload.paths[0]);
});

const last = await invoke('last_video');
if (last) await openVideo(last);
else show('welcome');

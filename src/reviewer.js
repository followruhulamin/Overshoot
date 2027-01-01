// The Review tab: plays a finished video, lets you point at things, and shows the comments. Outside
// of a project it reviews any video. In a project it shows the renders, the newest one first.

import { grab, takePictures, thumbnail } from './camera.js';
import { drawMark } from './marks.js';
import { say } from './platform.js';
import { Player } from './player.js';
import { copyOf, frameOf, holdPictures, inLine, nameOf, onFiles, onPreview, project, refreshFiles, renders } from './project.js';
import { agentMessage, clock, isStretch, rate, reviewMarkdown } from './review.js';
import { register, show, viewNow } from './shell.js';
import { $, ask, handOver, invoke, make, menu, placeBeside, toast } from './ui.js';

const player = new Player($('video'));
/** The newest render that was opened by itself, or that was there when somebody chose a video. */
let newest = null;
const nameNewest = () => renders().map(({ path, modified }) => `${path}|${modified}`)[0] ?? null;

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

export async function pickVideo() {
  const path = await invoke('pick_video');
  if (path) await openVideo(path);
}

let opening = 0;

export async function openVideo(path) {
  if (state.saving) return toast('Wait until the review is saved.');
  finishWriting();
  const turn = ++opening;
  newest = nameNewest() ?? newest; // what somebody chooses stays open until there is a newer render
  try {
    const opened = await invoke('open_video', { path }); // when this fails, the previous video stays open
    if (turn !== opening) return;
    state.video = null;
    showWork('loading');
    void show('review');
    if (opened.waiting) {
      toast(`Making a copy of ${opened.name} that plays here. This can take a while.`);
      await copyOf(opened.path);
      if (turn !== opening) return;
      opened.url += '/preview';
    }
    const video = await loadVideo(opened);
    if (turn !== opening) return;
    const answer = opened.changed ? await askAboutChange(opened.comments.length) : 'yes';
    start(video, opened.comments, answer !== 'no');
  } catch (error) {
    if (turn !== opening) return;
    if (!state.video) {
      showWork('none');
      if (!project.path) void show('home');
    }
    toast(error);
  }
}

/** Puts the video away. Its comments are kept. Returns how many there are. */
export function close() {
  opening++;
  finishWriting();
  const { length } = state.comments;
  if (player.playing) void player.pause();
  Object.assign(state, { video: null, comments: [], selected: null, partStart: null });
  newest = null;
  $('video').removeAttribute('src');
  $('video').load();
  $('title').textContent = $('facts').textContent = '';
  showWork('none');
  return length;
}

const showWork = (what) => (document.body.dataset.video = what);

async function loadVideo({ name, path, url, frames }) {
  const element = $('video');
  await new Promise((loaded, failed) => {
    element.onloadeddata = loaded;
    element.onerror = () => failed(new Error(say`This Mac can’t play “${name}”. Export it as H.264, HEVC or ProRes and try again.`));
    element.src = url;
  });
  // Without a frame table, step through the video at 30 frames per second.
  const guess = () => ({ times: Array.from({ length: Math.max(1, Math.ceil(element.duration * 30)) }, (_, i) => i / 30), end: element.duration, fps: null });
  return { name, path, url, width: element.videoWidth, height: element.videoHeight, variable: false, ...(frames ?? guess()) };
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
  showWork('open');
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
  renderRenders();
  drawFilm();
}

/* A copy of the video that is quick to jump around in may come a while after the video itself */

let sharper = null; // the path of the video that has one
onPreview((path) => {
  if (path !== state.video?.path) return;
  sharper = path;
  void takeCopy();
});
$('video').addEventListener('pause', () => void takeCopy());

/** The same frame of the copy takes the place of the video, when it stands still. */
async function takeCopy() {
  const { video } = state;
  if (!video || sharper !== video.path || player.playing) return;
  sharper = null;
  if (video.url.endsWith('/preview')) return;
  await player.pause(); // until it stands on one frame
  if (state.video !== video) return;
  if (player.playing) return void (sharper = video.path);
  const element = $('video');
  // What shows now stays on top until the copy is there.
  const cover = make('canvas', { width: element.videoWidth, height: element.videoHeight });
  cover.getContext('2d').drawImage(element, 0, 0);
  element.after(cover);
  const load = (url) =>
    new Promise((done, failed) => {
      element.onloadeddata = done;
      element.onerror = failed;
      element.src = url;
    });
  try {
    const url = `${video.url}/preview`;
    await load(url).then(() => (video.url = url), () => state.video === video && load(video.url));
    if (state.video === video) await player.show(player.frame);
  } catch {
    // Another video was opened, or this one is gone.
  } finally {
    cover.remove();
  }
  if (state.video === video) void drawFilm();
}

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
  const [stage, frame] = [$('stage').getBoundingClientRect(), $('frame').getBoundingClientRect()];
  const { shape } = state.writing;
  if (!shape) return placeBeside($('composer'), stage, null);
  const scale = frame.width / state.video.width;
  const [left, top] = [frame.left - stage.left + shape.x * scale, frame.top - stage.top + shape.y * scale];
  placeBeside($('composer'), stage, { left, top, right: left + (shape.w ?? 0) * scale, bottom: top + (shape.h ?? 0) * scale });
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
const keyFor = ({ id, at, shape }) => JSON.stringify([id, at, shape]);
function thumbnailOf(comment) {
  const key = keyFor(comment);
  if (!thumbnails.has(key)) {
    const image = make('img', { alt: '' });
    thumbnails.set(key, image);
    thumbnail(state.video, comment).then(
      (url) => (thumbnails.get(key) === image ? (image.src = url) : URL.revokeObjectURL(url)),
      () => image.remove(),
    );
  }
  return thumbnails.get(key);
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
  // The pictures of comments that changed or went away.
  const wanted = new Set(comments.map(keyFor));
  for (const [key, image] of thumbnails) {
    if (wanted.has(key)) continue;
    URL.revokeObjectURL(image.src);
    thumbnails.delete(key);
  }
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

let drawingFilm = 0;
let filmOf = null;
/** Small frames along the timeline, to find a scene without playing. */
async function drawFilm() {
  const { video } = state;
  const cells = 24;
  const turn = ++drawingFilm;
  const film = $('film');
  // The ones of the same video stay until there are better ones.
  if (filmOf !== video) film.replaceChildren();
  filmOf = video;
  for (let i = 0; i < cells; i++) {
    const frame = Math.round(((i + 0.5) / cells) * (video.times.length - 1));
    const picture = await inLine(() => (turn === drawingFilm && state.video === video ? grab(video, frame, 200, true) : null)).catch(() => document.createElement('canvas'));
    if (turn !== drawingFilm || state.video !== video) return;
    const old = film.children[i];
    if (!old) film.append(picture);
    else {
      picture.style.animation = 'none';
      old.replaceWith(picture);
    }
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
  const scrub = ({ clientX }) => {
    holdPictures();
    void player.show(player.frameAt(((clientX - box.left) / box.width) * state.video.end));
  };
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

export async function saveReview() {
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
    await handOver(agentMessage(video, comments, folder), () => invoke('show_review'));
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

/* The renders of a project */

/** Opens the newest render when it was not here before. */
function followNewest() {
  const now = nameNewest();
  if (!now || now === newest) return;
  newest = now;
  const [first] = renders();
  const path = `${project.path}/${first.path}`;
  if (state.writing || state.saving) toast(`${nameOf(first.path)} is ready.`, () => openVideo(path), 'Review it');
  else void openVideo(path);
}

function renderRenders() {
  if (!project.path) return $('renders-list').replaceChildren();
  const list = renders();
  $('renders-none').hidden = list.length > 0;
  $('renders-list').replaceChildren(
    ...list.map((file, i) => {
      const path = `${project.path}/${file.path}`;
      const face = make('span', { className: 'face' });
      frameOf(file, 0.5, 320).then(
        (picture) => {
          const copy = make('canvas', { width: picture.width, height: picture.height });
          copy.getContext('2d').drawImage(picture, 0, 0);
          face.replaceChildren(copy);
        },
        () => {},
      );
      const button = make(
        'button',
        { type: 'button', className: path === state.video?.path ? 'on' : '', title: file.path, onclick: () => openVideo(path) },
        face,
        make('strong', {}, nameOf(file.path)),
        make('small', {}, `${i ? '' : 'Newest, '}${age(file.modified)}, ${(file.size / 1e6).toFixed(file.size < 1e7 ? 1 : 0)} MB`),
      );
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        menu({ x: event.clientX, y: event.clientY }, [
          { label: say`Show in Finder`, act: () => invoke('reveal_file', { path: file.path }).catch(toast) },
          { label: 'Play in its own app', act: () => invoke('open_file', { path: file.path }).catch(toast) },
          null,
          { label: say`Move to Bin`, danger: true, act: () => bin(file).catch(toast) },
        ]);
      });
      return make('li', {}, button);
    }),
  );
}

/** "14:05" for today, and the day for older ones. */
function age(modified) {
  const date = new Date(modified * 1000);
  const today = date.toDateString() === new Date().toDateString();
  return today ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

async function bin(file) {
  const answer = await ask({ title: say`Move ${nameOf(file.path)} to the Bin?`, text: say`You can take it out of the Bin again in Finder, or render the video once more.`, yes: say`Move to Bin`, no: 'Keep it' });
  if (answer !== 'yes') return;
  const wasOpen = state.video?.path === `${project.path}/${file.path}`;
  if (wasOpen) close();
  await invoke('trash_file', { path: file.path });
  await refreshFiles([file.path]);
  if (wasOpen) followNewest();
}

onFiles(() => {
  if (viewNow() !== 'review') return;
  renderRenders();
  followNewest();
});

/* Buttons and keys */

$('open').onclick = pickVideo;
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

register('review', {
  enter() {
    if (!project.path) return;
    renderRenders();
    followNewest();
  },
  async leave() {
    finishWriting();
    if (player.playing) await player.pause();
  },
  /** @returns true when the key did something here */
  key(key) {
    if (!state.video || key.metaKey || key.ctrlKey || key.altKey) return false;
    if (key.key === 'Escape') {
      if (state.writing) cancelWriting();
      else {
        state.partStart = null;
        render();
      }
      return true;
    }
    if (key.target.matches('textarea, input')) return false;
    if (key.key === ' ' && key.target.matches('button')) return false; // the space bar presses the button in focus
    const act = keys[key.key.length === 1 ? key.key.toLowerCase() : key.key];
    if (!act) return false;
    act(key);
    return true;
  },
  undo: (again) => document.execCommand(again ? 'redo' : 'undo'),
});

export const isOpen = () => Boolean(state.video);
export const isSaving = () => state.saving;

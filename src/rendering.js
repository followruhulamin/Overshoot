// Making the video: which composition, how large, in which kind of file, and how far it is.

import * as editor from './editor.js';
import { state } from './editor.js';
import { readComposition } from './layers.js';
import { filesOf, nameOf, project, refreshFiles } from './project.js';
import { fileName } from './setup.js';
import { $, invoke, make, popover, remember, remembered, toast } from './ui.js';

const dialog = $('render-dialog');
const form = $('render-form');
let busy = false;
/** Called with the file when a video is done. */
let ready = () => {};
export const onReady = (listener) => (ready = listener);

/** H.264 has no room for more than this. */
const LARGEST = { h264: [4096, 2304] };

/** Sizes of the compositions, so the dialog can say how large the video gets. */
const read = new Map();
async function about(path) {
  if (path === state.path && state.comp) return state.comp;
  const text = await invoke('read_text', { path });
  if (read.get(path)?.text !== text) read.set(path, { text, comp: readComposition(text) });
  return read.get(path).comp;
}

export async function askRender() {
  if (!project.path) return;
  if (busy) return toast('One video at a time. This one is still being made.');
  if (document.querySelector('dialog[open]')) return;
  const { comp, format, size, name, part } = form.elements;
  const compositions = filesOf('composition').map(({ path }) => path).sort((a, b) => (b === project.main) - (a === project.main) || a.localeCompare(b));
  comp.replaceChildren(...compositions.map((path) => new Option(path === project.main ? `${nameOf(path)} (main)` : path.replace(/^compositions\//, ''), path)));
  comp.value = project.main;
  format.value = remembered('format', 'h264');
  size.value = remembered('size', '1');
  name.value = '';
  part.checked = false;
  await describe();
  dialog.showModal();
}

async function describe() {
  const { comp, format, size, name, part } = form.elements;
  const { width, height, fps, duration } = await about(comp.value).catch(() => ({ width: 1920, height: 1080, fps: 30, duration: 0 }));
  for (const option of size.options) option.textContent = `${Math.round(width * option.value)} × ${Math.round(height * option.value)}${option.value === '1' ? '' : `  (${Number(option.value) * 100}%)`}`;
  const range = comp.value === state.path ? state.range : null;
  $('render-part').hidden = !range;
  const [from, to] = part.checked && range ? range : [0, duration];
  name.placeholder = fileName(comp.value === project.main ? project.name : nameOf(comp.value).replace(/\.html$/, ''));
  const [most, least] = LARGEST[format.value] ?? [Infinity, Infinity];
  const [w, h] = [width * size.value, height * size.value];
  const tooLarge = Math.max(w, h) > most || Math.min(w, h) > least;
  $('render-facts').textContent = tooLarge ? 'This is too large for H.264. Choose HEVC, or a smaller size.' : `${(to - from).toFixed(1)} seconds, ${fps} fps, ${Math.round((to - from) * fps)} frames. It goes to the render folder and opens in Review.`;
  $('render-go').disabled = tooLarge || !(to > from);
}
form.addEventListener('input', () => void describe());
$('render-cancel').onclick = () => dialog.close();

form.onsubmit = (submit) => {
  submit.preventDefault();
  const { comp, format, size, name, part } = form.elements;
  remember('format', format.value);
  remember('size', size.value);
  dialog.close();
  const range = part.checked && comp.value === state.path ? state.range : null;
  void render({ comp: comp.value, format: format.value, scale: Number(size.value), from: range?.[0] ?? null, to: range?.[1] ?? null, name: fileName(name.value.trim() || name.placeholder) });
};

async function render(order) {
  let made = null;
  busy = true;
  progress(0, 0);
  try {
    if (state.playing) editor.pause();
    await editor.saveAll();
    made = await invoke('render_video', { order });
    await refreshFiles([made.file]);
    ready(made);
  } catch (error) {
    if (error !== 'The render was stopped.') toast(error);
  } finally {
    busy = false;
    $('rendering').hidden = true;
    $('render').hidden = false;
  }
  if (made?.problems.length) showProblems(made);
}

function showProblems({ file, problems }) {
  const list = make('ul', {}, ...problems.map((text) => make('li', {}, make('span', {}, text))));
  const copy = () => editor.copyForAgent(`These problems showed up while rendering ${file}. Please fix them:\n\n${problems.map((text) => `- ${text}`).join('\n')}`);
  popover($('render'), make('div', { className: 'problems' }, make('h3', {}, `${nameOf(file)} is made, but not everything went well`), list, make('div', { className: 'row' }, make('button', { type: 'button', onclick: copy }, 'Copy for AI agent'))));
}

function progress(done, total) {
  $('render').hidden = true;
  $('rendering').hidden = false;
  $('rendering-text').textContent = total ? `Rendering ${Math.floor((done / total) * 100)}%` : 'Rendering…';
  $('rendering').style.setProperty('--done', `${total ? (done / total) * 100 : 0}%`);
}
window.__TAURI__.event.listen('render-progress', ({ payload }) => busy && progress(payload.done, payload.total));

$('rendering-stop').onclick = () => {
  $('rendering-text').textContent = 'Stopping…';
  void invoke('stop_render');
};
$('render').onclick = askRender;

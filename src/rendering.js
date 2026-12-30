// Making the video, a moving picture or only the sound: which composition, how large, in which kind
// of file, and how far it is.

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
/** Moving pictures without sound. They can play once, and can have a clear background. */
const MOVING = ['gif', 'apng'];

/** What the dialog makes: 'video' or 'audio'. */
let tab = 'video';
function setTab(next) {
  tab = next;
  form.dataset.render = tab;
  for (const button of $('render-tabs').children) button.ariaSelected = String(button.dataset.render === tab);
}
for (const button of $('render-tabs').children) {
  button.onclick = () => {
    setTab(button.dataset.render);
    void describe();
  };
}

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
  if (busy) return toast('One render at a time. This one is still being made.');
  if (document.querySelector('dialog[open]')) return;
  const { comp, format, sound, size, name, part, fps, again, clear } = form.elements;
  const compositions = filesOf('composition').map(({ path }) => path).sort((a, b) => (b === project.main) - (a === project.main) || a.localeCompare(b));
  comp.replaceChildren(...compositions.map((path) => new Option(path === project.main ? `${nameOf(path)} (main)` : path.replace(/^compositions\//, ''), path)));
  comp.value = project.main;
  format.value = remembered('format', 'h264');
  size.value = remembered('size', '1');
  sound.value = remembered('sound', 'wav');
  fps.value = remembered('moving-fps', '');
  again.checked = remembered('moving-again', true);
  clear.checked = remembered('moving-clear', false);
  setTab(remembered('render-tab', 'video'));
  name.value = '';
  part.checked = false;
  await describe();
  dialog.showModal();
}

async function describe() {
  const { comp, format, size, name, part, clear, fps: rate } = form.elements;
  const { width, height, fps, duration } = await about(comp.value).catch(() => ({ width: 1920, height: 1080, fps: 30, duration: 0 }));
  for (const option of size.options) option.textContent = `${Math.round(width * option.value)} × ${Math.round(height * option.value)}${option.value === '1' ? '' : `  (${Number(option.value) * 100}%)`}`;
  const range = comp.value === state.path ? state.range : null;
  $('render-part').hidden = !range;
  const [from, to] = part.checked && range ? range : [0, duration];
  name.placeholder = fileName(comp.value === project.main ? project.name : nameOf(comp.value).replace(/\.html$/, ''));
  const [most, least] = LARGEST[format.value] ?? [Infinity, Infinity];
  const [w, h] = [width * size.value, height * size.value];
  const video = tab === 'video';
  const moving = video && MOVING.includes(format.value);
  $('render-moving').hidden = !moving;
  const usual = format.value === 'gif' ? Math.min(fps, 50) : fps;
  rate.options[0].textContent = `${usual} fps`;
  for (const option of rate.options) option.hidden = Number(option.value) >= fps;
  if (rate.selectedOptions[0]?.hidden) rate.value = '';
  const tooLarge = video && (Math.max(w, h) > most || Math.min(w, h) > least);
  const frames = moving ? Number(rate.value) || usual : fps;
  const seconds = `${(to - from).toFixed(1)} seconds`;
  const facts = [
    video ? `${seconds}, ${frames} fps, ${Math.round((to - from) * frames)} frames.` : `${seconds} of sound, with every volume and fade.`,
    moving ? 'It has no sound, and goes to the render folder.' : video ? 'It goes to the render folder and opens in Review.' : 'It goes to the render folder.',
    moving && clear.checked ? 'Only what the composition leaves empty is transparent, so its ground needs to have no colour.' : '',
    moving && (to - from) * frames * w * h > 6e8 ? 'This will be a large file. A smaller size or fewer frames help most.' : '',
  ];
  $('render-facts').textContent = tooLarge ? 'This is too large for H.264. Choose HEVC, or a smaller size.' : facts.filter(Boolean).join(' ');
  $('render-go').disabled = tooLarge || !(to > from);
}
form.addEventListener('input', () => void describe());
$('render-cancel').onclick = () => dialog.close();

form.onsubmit = (submit) => {
  submit.preventDefault();
  const { comp, format, sound, size, name, part, fps, again, clear } = form.elements;
  const moving = tab === 'video' && MOVING.includes(format.value);
  remember('render-tab', tab);
  remember('format', format.value);
  remember('sound', sound.value);
  if (moving) {
    remember('moving-fps', fps.value);
    remember('moving-again', again.checked);
    remember('moving-clear', clear.checked);
  }
  remember('size', size.value);
  dialog.close();
  const range = part.checked && comp.value === state.path ? state.range : null;
  void render({
    comp: comp.value,
    format: tab === 'video' ? format.value : sound.value,
    scale: tab === 'video' ? Number(size.value) : 1,
    from: range?.[0] ?? null,
    to: range?.[1] ?? null,
    name: fileName(name.value.trim() || name.placeholder),
    once: moving && !again.checked,
    clear: moving && clear.checked,
    fps: moving ? Number(fps.value) || null : null,
  });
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

/* Renders of an AI agent. They run in an Overshoot of their own, which writes down how far it is. */

const percent = ({ done, total }) => (total ? Math.floor((done / total) * 100) : 0);

/** "about 2 min left", once enough is done to tell. */
function timeLeft({ done, total, since }) {
  const passed = (Date.now() - since) / 1000;
  if (!total || passed < 4 || done < 5) return '';
  const left = (passed / done) * (total - done);
  return `, about ${left < 55 ? `${Math.max(Math.ceil(left / 5) * 5, 5)} s` : `${Math.round(left / 60) || 1} min`} left`;
}

function showElsewhere(renders) {
  const [first] = renders;
  $('elsewhere').hidden = !first;
  $('renders-now').hidden = !first;
  if (!first) return;
  $('elsewhere').title = `Your AI agent is making ${renders.map(({ name }) => name).join(', ')}`;
  $('elsewhere-text').textContent = first.stopping ? 'Stopping…' : first.total ? `Agent renders ${percent(first)}%` : 'Agent renders…';
  $('elsewhere').style.setProperty('--done', `${percent(first)}%`);
  $('elsewhere-stop').onclick = () => {
    stopping.add(first.id);
    $('elsewhere-text').textContent = 'Stopping…';
    invoke('stop_elsewhere', { id: first.id }).catch(toast);
  };
  $('renders-now').replaceChildren(
    ...renders.map((one) => {
      const bar = make('i');
      bar.style.setProperty('--done', `${percent(one)}%`);
      return make('div', {}, make('strong', { title: one.name }, one.name), make('small', {}, one.stopping ? 'Stopping…' : one.total ? `${percent(one)}%${timeLeft(one)}` : 'Getting ready…'), bar);
    }),
  );
}

/** The ones that were asked to stop, by number. */
const stopping = new Set();
let looking = false;
async function lookElsewhere() {
  if (looking || document.hidden) return;
  looking = true;
  const renders = project.path ? await invoke('renders_elsewhere').catch(() => []) : [];
  looking = false;
  for (const id of stopping) if (!renders.some((one) => one.id === id)) stopping.delete(id);
  showElsewhere(renders.map((one) => ({ ...one, stopping: stopping.has(one.id) })));
}
setInterval(lookElsewhere, 1000);
document.addEventListener('visibilitychange', lookElsewhere);

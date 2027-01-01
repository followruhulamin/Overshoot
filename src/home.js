// The first screen, and making a project out of a folder.

import * as editor from './editor.js';
import * as library from './library.js';
import * as notes from './notes.js';
import { forgetFonts } from './picker.js';
import { closeProject, openProject, project, refreshFiles, template } from './project.js';
import * as reviewer from './reviewer.js';
import * as script from './script.js';
import { mainOf, projectFiles, RATES, SIZES, TEMPLATES } from './setup.js';
import { register, show, viewNow } from './shell.js';
import { $, icon, invoke, make, remember, remembered, toast } from './ui.js';

/* Opening */

/** Opens whatever somebody picked or dropped: a project, a folder that can become one, or a video. */
export async function openAnything(path) {
  try {
    const found = await invoke('look_at', { path });
    if (found.kind === 'project') return await enterProject(path);
    if (found.kind === 'file') return await reviewer.openVideo(path);
    await askCreate(path, found);
  } catch (error) {
    if (viewNow() === 'starting') await goHome();
    toast(error);
  }
}

export async function pickProject() {
  const path = await invoke('pick_project');
  if (path) await openAnything(path);
}

/** One project is put away completely before the next one comes, also when two are asked for at once. */
let changing = Promise.resolve();
const inTurn = (work) => (changing = changing.catch(() => {}).then(work));

export const enterProject = (path, tab = 'edit') => inTurn(() => enter(path, tab));

async function enter(path, tab) {
  await leaveProject();
  await openProject(path);
  document.body.dataset.project = 'yes';
  document.body.dataset.side = 'files';
  $('project-name').textContent = project.name;
  forgetFonts();
  library.render();
  await notes.load();
  await show(tab);
}

/** Saves and puts away everything that is open. Returns how many comments the video had. */
async function leaveProject() {
  if (project.path) await script.save();
  await editor.close();
  script.close();
  const comments = reviewer.close();
  delete document.body.dataset.project;
  await show('starting');
  return comments;
}

/** Back to the first screen. Closes the project, or the video that was opened without one. */
export const goHome = () =>
  inTurn(async () => {
    if (viewNow() === 'home') return;
    if (reviewer.isSaving() && viewNow() !== 'starting') return toast('Wait until the review is saved.');
    const alone = !project.path;
    const comments = await leaveProject();
    await closeProject();
    await show('home');
    if (alone && comments) toast('Your comments are kept. Open the video again to go on.');
  });

/* A new project */

const dialog = $('create');
const form = $('create-form');
let making = null; // { path, found, main, isNew }

async function askCreate(path, found) {
  const { main, isNew } = mainOf(found.compositions, found.taken);
  making = { path, found, main, isNew };
  $('create-title').textContent = found.plan.files ? `Make “${found.name}” a project` : `New project in “${found.name}”`;
  form.elements.name.value = found.name;
  const last = remembered('new-project', { size: 0, fps: 30, duration: 30 });
  form.elements.size.forEach((one, i) => (one.checked = i === last.size));
  form.elements.fps.value = String(last.fps);
  form.elements.duration.value = String(last.duration);
  $('create-video').hidden = !isNew;
  $('create-found').hidden = isNew;
  $('create-found').textContent = isNew ? '' : `${main} is a composition already, so it becomes the main video. Nothing in it is changed.`;
  showPlan(found.plan);
  dialog.showModal();
  form.elements.name.select();
}

const plural = (count, one, more = `${one}s`) => (count === 1 ? `one ${one}` : `${count} ${more}`);

/** What sorting would do, in words and as a list, before anything is moved. */
function showPlan({ files, moves, stays, crowded }) {
  const box = $('create-sort');
  box.hidden = !files || (!moves.length && !stays.length && !crowded);
  form.elements.sort.checked = moves.length > 0;
  form.elements.sort.closest('label').hidden = !moves.length;
  $('create-sort-label').textContent = `Sort the folder: move ${plural(moves.length, 'file')} to where they belong`;
  $('create-moves').replaceChildren(
    ...moves.slice(0, 200).map(({ from, to }) => make('li', {}, make('span', {}, from), make('span', { className: 'to' }, icon('right', 12), to))),
    ...(moves.length > 200 ? [make('li', {}, `and ${moves.length - 200} more`)] : []),
  );
  $('create-moves').parentElement.hidden = !moves.length;
  $('create-stays').hidden = !stays.length && !crowded;
  $('create-stays').replaceChildren(
    ...(crowded
      ? [make('p', {}, `There are more than ${files - 1} files in this folder, so Overshoot leaves all of them where they are.`)]
      : [make('p', {}, `${stays.length === 1 ? 'One file stays' : `${stays.length} files stay`} where ${stays.length === 1 ? 'it is' : 'they are'}, because moving would break something:`), make('ul', {}, ...stays.slice(0, 50).map(({ path, reason }) => make('li', {}, make('span', {}, path), make('small', {}, reason))))]),
  );
}

$('create-sizes').append(
  ...SIZES.map(({ label, width, height }, i) => {
    const shape = make('i');
    const longest = Math.max(width, height);
    Object.assign(shape.style, { width: `${(width / longest) * 34}px`, height: `${(height / longest) * 34}px` });
    const [title, ratio] = label.split(', ');
    return make('label', {}, make('input', { type: 'radio', name: 'size', value: String(i) }), make('span', { className: 'shape' }, shape), make('strong', {}, title), make('small', {}, ratio ?? `${width}×${height}`));
  }),
);
form.elements.fps.append(...RATES.map((rate) => new Option(`${rate} fps`, String(rate))));
$('create-cancel').onclick = () => dialog.close();

form.onsubmit = async (submit) => {
  submit.preventDefault();
  const { path, found, main, isNew } = making;
  const { name, size, fps, duration, sort } = form.elements;
  const wish = { name: name.value.trim() || found.name, ...SIZES[Number(size.value) || 0], fps: Number(fps.value), duration: Math.min(Math.max(Number.parseFloat(duration.value) || 30, 0.5), 7200) };
  if (isNew) remember('new-project', { size: Number(size.value) || 0, fps: wish.fps, duration: wish.duration });
  const go = $('create-go');
  go.disabled = true;
  try {
    const texts = Object.fromEntries(await Promise.all(TEMPLATES.map(async (file) => [file, await template(file)])));
    const moves = sort.checked ? found.plan.moves : [];
    await invoke('create_project', { path, files: projectFiles(texts, wish, { main, isNew }), moves });
    dialog.close();
    await enterProject(path, 'script');
    if (moves.length) toast(`${plural(moves.length, 'file')} sorted.`.replace(/^o/, 'O'), undoSort, 'Put back');
  } catch (error) {
    toast(error);
  } finally {
    go.disabled = false;
  }
};

async function undoSort() {
  try {
    const count = await invoke('undo_sort');
    await refreshFiles();
    toast(`${plural(count, 'file')} put back.`.replace(/^o/, 'O'));
  } catch (error) {
    toast(error);
  }
}

/* The first screen */

$('home-project').onclick = pickProject;
$('home-video').onclick = reviewer.pickVideo;

register('home', {
  async enter() {
    const recent = await invoke('recent_projects').catch(() => []);
    $('recent').hidden = !recent.length;
    $('recent-list').replaceChildren(
      ...recent.slice(0, 8).map(({ path, name }) => make('button', { type: 'button', title: path, onclick: () => openAnything(path) }, icon('folder', 16), make('span', { className: 'label' }, name), make('small', {}, path.replace(/^([A-Z]:)?\/Users\/[^/]+/i, '~').split('/').slice(0, -1).join('/')))),
    );
  },
});

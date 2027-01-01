// The files of the project, on the left of the editor. They can be dragged onto the picture or the
// timeline, and new ones come in here.

import * as editor from './editor.js';
import { state } from './editor.js';
import { address } from './page.js';
import { say } from './platform.js';
import { fileAt, frameOf, isRender, nameOf, onFiles, project, refreshFiles } from './project.js';
import * as stage from './stage.js';
import { dropAt } from './timeline.js';
import { forgetFonts } from './picker.js';
import { $, ask, askName, drag, icon, iconButton, invoke, make, menu, remember, remembered, toast } from './ui.js';

const GROUPS = [
  ['composition', 'Compositions', 'comp', (file) => file.kind === 'composition'],
  ['three', 'three.js scenes', 'three', (file) => file.kind === 'code' && /^three\/.*\.m?js$/.test(file.path)],
  ['blender', 'Blender', 'blender', (file) => file.kind === 'blender'],
  ['model', '3D models', 'three', (file) => file.kind === 'model'],
  ['image', 'Images', 'image', (file) => file.kind === 'image'],
  ['video', 'Video', 'video', (file) => file.kind === 'video'],
  ['audio', 'Sound', 'audio', (file) => file.kind === 'audio'],
  ['font', 'Fonts', 'text', (file) => file.kind === 'font'],
];
/** What Overshoot makes itself is not something to build a video with. */
const isOurs = ({ path }) => isRender(path) || /^(review|blender\/frames)\//.test(path);

export function render() {
  const closed = new Set(remembered('closed-groups', []));
  const files = project.files.filter((file) => !isOurs(file));
  const groups = GROUPS.map(([id, title, sign, fits]) => ({ id, title, sign, files: files.filter(fits) })).filter((group) => group.files.length);
  $('files').replaceChildren(
    ...groups.map(({ id, title, sign, files: some }) => {
      const names = some.map(({ path }) => nameOf(path));
      const again = (file) => names.filter((name) => name === nameOf(file.path)).length > 1;
      const box = make('details', { open: !closed.has(id) }, make('summary', {}, icon('right', 12), title, make('span', {}, String(some.length))), make('ul', {}, ...inOrder(some).map((file) => entry(file, sign, again(file)))));
      box.ontoggle = () => {
        const now = new Set(remembered('closed-groups', []));
        if (box.open) now.delete(id);
        else now.add(id);
        remember('closed-groups', [...now]);
      };
      return box;
    }),
  );
}

const inOrder = (files) => [...files].sort((a, b) => (b.path === project.main) - (a.path === project.main) || a.path.localeCompare(b.path, undefined, { numeric: true }));

/** @param again whether another file has the same name, so its folder has to tell them apart */
function entry(file, sign, again) {
  const isMain = file.path === project.main;
  const label = nameOf(file.path).replace(/\.(html|m?js)$/, '');
  const add = file.path === state.path || isMain ? null : iconButton('plus', 'Add to the video', () => put(file));
  const row = make('li', { className: file.path === state.path ? 'on' : '', title: file.path }, face(file, sign), make('span', { className: 'label' }, label), isMain ? make('small', {}, 'main') : again && make('small', {}, file.path.split('/').at(-2) ?? ''), add);
  row.tabIndex = 0;
  row.addEventListener('dblclick', () => (file.kind === 'composition' ? go(file) : put(file)));
  row.addEventListener('keydown', (key) => key.key === 'Enter' && (file.kind === 'composition' ? go(file) : put(file)));
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    menu({ x: event.clientX, y: event.clientY }, fileMenu(file));
  });
  row.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || down.target.closest('button') || isMain) return;
    carry(down, file, label, sign);
  });
  return row;
}

function face(file, sign) {
  if (file.kind === 'image') return make('img', { src: address(file.path, `?v=${file.modified}`), alt: '', loading: 'lazy', draggable: false });
  if (file.kind !== 'video') return icon(sign, 16);
  const holder = make('span', { className: 'face' }, icon(sign, 16));
  frameOf(file, 1, 96).then(
    (picture) => {
      // The timeline uses the same picture, and an element can only be in one place.
      const copy = make('canvas', { width: picture.width, height: picture.height });
      copy.getContext('2d').drawImage(picture, 0, 0);
      holder.replaceChildren(copy);
    },
    () => {},
  );
  return holder;
}

const go = (file) => editor.open(file.path).catch(toast);
const put = (file, place) => editor.addFile(file, place).catch(toast);

/** A file under the mouse, on its way to the picture or the timeline. */
function carry(down, file, label, sign) {
  let ghost = null;
  drag(down, {
    slip: 5,
    start() {
      ghost = make('div', { className: 'ghost' }, icon(sign, 14), label);
      document.body.append(ghost);
      document.body.classList.add('carrying');
    },
    move(event) {
      ghost.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 8}px)`;
      const welcome = Boolean(stage.pointAt(event) ?? dropAt(event));
      ghost.classList.toggle('welcome', welcome);
    },
    stop(event, dragged) {
      document.body.classList.remove('carrying');
      ghost?.remove();
      if (!dragged) return;
      const at = stage.pointAt(event);
      const spot = at ? null : dropAt(event);
      if (at) put(file, { at });
      else if (spot) put(file, { start: spot.time });
    },
  });
}

function fileMenu(file) {
  const composition = file.kind === 'composition';
  return [
    composition && { label: 'Open', act: () => go(file) },
    file.path !== state.path && file.path !== project.main && { label: 'Add to the video', act: () => put(file) },
    !composition && file.kind !== 'code' && { label: file.kind === 'blender' ? 'Open in Blender' : 'Open in its own app', act: () => invoke('open_file', { path: file.path }).catch(toast) },
    { label: say`Show in Finder`, act: () => invoke('reveal_file', { path: file.path }).catch(toast) },
    null,
    file.path !== project.main && { label: 'Rename…', act: () => rename(file).catch(toast) },
    file.path !== project.main && { label: say`Move to Bin`, danger: true, act: () => bin(file).catch(toast) },
  ].filter((item) => item !== false);
}

/* Names. Every composition that uses a file keeps finding it. */

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A path as it stands in a file: between quotes or brackets, with or without "./" in front. */
const mention = (path) => new RegExp(`(["'(]\\s*(?:\\./|/)?)(?:${escaped(path)}|${escaped(encodeURI(path))})(?=\\s*["')?#])`, 'g');

async function usersOf(path) {
  const found = [];
  for (const file of project.files.filter(({ kind, path: one }) => (kind === 'composition' || kind === 'code') && one !== path)) {
    const text = await invoke('read_text', { path: file.path }).catch(() => '');
    if (mention(path).test(text)) found.push({ path: file.path, text });
  }
  return found;
}

async function rename(file) {
  const old = nameOf(file.path);
  const ending = /\.[^.]*$/.exec(old)?.[0] ?? '';
  const name = await askName({ title: 'Rename file', label: 'Name', value: old.slice(0, old.length - ending.length), yes: 'Rename' });
  if (!name || name + ending === old) return;
  await editor.saveAll();
  const users = await usersOf(file.path);
  const path = await invoke('rename_file', { path: file.path, name: name + ending });
  for (const { path: user, text } of users) await invoke('write_text', { path: user, text: text.replace(mention(file.path), (_, before) => before + path), seen: text });
  await refreshFiles([path]);
  if (state.path === file.path) await editor.open(path);
}

async function bin(file) {
  const users = await usersOf(file.path);
  if (users.length) {
    const names = users.map(({ path }) => nameOf(path)).join(' and ');
    const answer = await ask({ title: `${nameOf(file.path)} is still used`, text: `${names} ${users.length === 1 ? 'shows' : 'show'} it. Without the file there will be an empty spot in the video.`, yes: say`Move to Bin`, no: 'Keep it' });
    if (answer !== 'yes') return;
  }
  if (state.path === file.path) await editor.open(project.main);
  await invoke('trash_file', { path: file.path });
  await refreshFiles([file.path]);
  toast(say`${nameOf(file.path)} is in the Bin now.`);
}

/* New files */

/** Copies files into the project. With a place, the ones that can be shown go into the video too. */
export async function bringIn(paths, place = null) {
  const added = await invoke('import_files', { paths });
  await refreshFiles(added.map(({ path }) => path));
  if (!added.length) return;
  if (place) for (const file of added) await editor.addFile(fileAt(file.path) ?? file, place).catch(toast);
  else toast(added.length === 1 ? `${nameOf(added[0].path)} is in ${added[0].path.split('/').slice(0, -1).join('/')} now.` : `${added.length} files were added.`);
}

$('files-add').onclick = async () => {
  try {
    const paths = await invoke('pick_files');
    if (paths.length) await bringIn(paths);
  } catch (error) {
    toast(error);
  }
};

const newThing = (title, value, make) => async () => {
  const name = await askName({ title, label: 'Name', value, yes: 'Create' });
  if (!name) return;
  try {
    await make(name);
  } catch (error) {
    toast(error);
  }
};
export const newMenu = () => [
  { label: 'Composition…', icon: 'comp', act: newThing('New composition', 'Scene', async (name) => go({ path: await editor.newComposition(name) })) },
  { label: 'three.js scene…', icon: 'three', act: newThing('New three.js scene', 'Scene', (name) => editor.addScene(name)) },
  { label: 'Blender scene…', icon: 'blender', act: newThing('New Blender scene', 'Scene', (name) => editor.addBlender(name)) },
];
$('files-new').onclick = () => menu($('files-new'), newMenu());

/* The two sides of this panel: files and comments */

for (const tab of document.querySelectorAll('#library [data-side]')) tab.onclick = () => (document.body.dataset.side = tab.dataset.side);

editor.onOpen(render);
onFiles((changed) => {
  if (changed.some((path) => path.startsWith('assets/fonts/'))) forgetFonts();
  render();
});

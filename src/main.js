// The window: its tabs, its menu, its keys, and what is dropped on it. Every tab has a file of its
// own. This one only decides who gets to hear about something.

import * as editor from './editor.js';
import { goHome, openAnything, pickProject } from './home.js';
import { bringIn, render as renderLibrary } from './library.js';
import { isWindows, say } from './platform.js';
import * as preview from './preview.js';
import { isVideo, nameOf, onFiles, project } from './project.js';
import { askRender, onReady } from './rendering.js';
import * as reviewer from './reviewer.js';
import './script.js';
import { actOf, register, show, viewNow } from './shell.js';
import * as stage from './stage.js';
import { dropAt } from './timeline.js';
import { $, invoke, isTyping, menu, toast } from './ui.js';
import { initUpdater } from './updater.js';

const { event, webview } = window.__TAURI__;
const updater = initUpdater({ toast });
$('nothing-render').onclick = askRender;

/* The Edit tab */

register('edit', {
  async enter() {
    stage.fit();
    renderLibrary();
    if (editor.state.path) {
      editor.render();
      editor.catchUp();
    }
    else await editor.open(project.main).catch(toast);
  },
  async leave() {
    await preview.leaveFull();
    await editor.leave();
  },
  key: (key) => preview.key(key) ?? editor.key(key),
  undo: (again) => (stage.isWriting() ? editor.page.call('undo', again).catch(() => {}) : again ? editor.redo() : editor.undo()),
});

onFiles((changed) => void editor.filesChanged(changed));

onReady(({ path, file }) => {
  if (!isVideo(file)) return toast(`${nameOf(file)} is ready.`, () => invoke('reveal_file', { path: file }).catch(toast), say`Show in Finder`);
  // In Review the newest render opens by itself.
  if (viewNow() !== 'review') toast(`${nameOf(file)} is ready.`, () => reviewer.openVideo(path), 'Review it');
});

/* The title bar */

const TABS = ['script', 'edit', 'review'];
for (const tab of document.querySelectorAll('#tabs button')) tab.onclick = () => show(tab.dataset.tab);

$('project').onclick = () =>
  menu($('project'), [
    { label: say`Show in Finder`, act: () => invoke('reveal_file', { path: null }).catch(toast) },
    { label: 'Copy message for AI agent', act: () => editor.copyForAgent('Then tell me what you see, and wait for what I want to change.').catch(toast) },
    null,
    { label: 'New or open project…', keys: '⇧⌘O', act: () => pickProject().catch(toast) },
    { label: 'Close project', keys: '⇧⌘W', act: () => goHome().catch(toast) },
  ]);
$('back').onclick = () => goHome().catch(toast);

/* About */

async function about() {
  $('about-version').textContent = `Version ${await invoke('get_app_version').catch(() => '')}`;
  $('about').showModal();
}
$('home-about').onclick = () => about().catch(toast);
$('about-site').onclick = () => invoke('open_url', { url: 'https://www.ruhulamin.net' }).catch(toast);
$('about-close').onclick = () => $('about').close();

/* Keys */

addEventListener('keydown', (key) => {
  if (key.defaultPrevented) return;
  const openDialog = document.querySelector('dialog[open]');
  if ((key.metaKey || key.ctrlKey) && key.key === ',') {
    if (openDialog && openDialog.id !== 'updates-settings') return;
    key.preventDefault();
    if (openDialog) openDialog.close();
    else updater.openSettingsModal();
    return;
  }
  if (openDialog || document.querySelector('.popover')) return;
  if (actOf('key')?.(key)) key.preventDefault();
});

/* The menu */

const inProject = (act) => () => (project.path ? act() : toast('Open a project first.'));
const undo = (again) => {
  if (isTyping()) document.execCommand(again ? 'redo' : 'undo');
  else actOf('undo')?.(again);
};

const MENU = {
  about,
  'open-project': pickProject,
  open: reviewer.pickVideo,
  save: () => (viewNow() === 'review' ? reviewer.saveReview() : project.path && toast('Everything is saved already.')),
  render: inProject(askRender),
  'show-project': inProject(() => invoke('reveal_file', { path: null })),
  close: goHome,
  undo: () => undo(false),
  redo: () => undo(true),
  ...Object.fromEntries(TABS.map((tab) => [tab, inProject(() => show(tab))])),
};

event.listen('menu', ({ payload }) => fromMenu(payload));

async function fromMenu(payload) {
  const openDialog = document.querySelector('dialog[open]');
  if (payload === 'check-updates' || payload === 'update-settings') {
    if (openDialog && openDialog.id !== 'updates-settings') openDialog.close();
    updater.openSettingsModal();
    if (payload === 'check-updates') updater.checkForUpdates(true);
    return;
  }
  if (openDialog && payload !== 'undo' && payload !== 'redo') return;
  try {
    await MENU[payload]?.();
  } catch (error) {
    toast(error);
  }
}

// On a Mac the menu hears its keys itself. Here the browser gets them first.
const WINDOWS_KEYS = { o: 'open', O: 'open-project', s: 'save', r: 'render', W: 'close', z: 'undo', Z: 'redo', y: 'redo', 1: 'script', 2: 'edit', 3: 'review' };
if (isWindows) {
  addEventListener('keydown', (key) => {
    const name = WINDOWS_KEYS[key.shiftKey ? key.key.toUpperCase() : key.key.toLowerCase()];
    if (!name || !key.metaKey || key.ctrlKey || key.altKey || key.defaultPrevented) return;
    if ((name === 'undo' || name === 'redo') && isTyping()) return; // the browser does it
    key.preventDefault();
    if (!key.repeat || name === 'undo' || name === 'redo') void fromMenu(name);
  });
}

/* Files that are dropped on the window */

const HINTS = { edit: 'Drop to add to the video', script: 'Drop to add to the project' };

webview.getCurrentWebview().onDragDropEvent(async ({ payload }) => {
  $('landing').hidden = payload.type !== 'enter' && payload.type !== 'over';
  $('landing').firstElementChild.textContent = HINTS[viewNow()] ?? 'Drop to open';
  $('landing').classList.toggle('light', viewNow() === 'edit'); // so it shows where the drop goes
  if (payload.type !== 'drop' || !payload.paths.length || document.querySelector('dialog[open]')) return;
  const { paths, position } = payload;
  const [first] = paths;
  try {
    const isFolder = paths.length === 1 && (await invoke('look_at', { path: first }).then(({ kind }) => kind !== 'file', () => false));
    if (isFolder || viewNow() === 'home') return await openAnything(first);
    if (viewNow() === 'review') return await reviewer.openVideo(first);
    // On a Mac these are points, although Tauri calls them physical pixels.
    const scale = isWindows ? devicePixelRatio : 1;
    const spot = { clientX: position.x / scale, clientY: position.y / scale };
    const at = viewNow() === 'edit' ? stage.pointAt(spot) : null;
    const time = viewNow() === 'edit' ? dropAt(spot)?.time : undefined;
    await bringIn(paths, at ? { at } : time !== undefined ? { start: time } : null);
  } catch (error) {
    toast(error);
  }
});

/* Closing the window writes what is still on its way to the disk. */
addEventListener('pagehide', () => void editor.saveAll());

/* Back to where it was the last time */

const last = await invoke('last_opened').catch(() => null);
const kind = last && (await invoke('look_at', { path: last }).then((found) => found.kind, () => null));
if (kind === 'project' || kind === 'file') await openAnything(last);
else await show('home');

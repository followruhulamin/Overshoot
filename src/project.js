// The project that is open: its name, its files, and who wants to know when those change.

import { isWindows } from './platform.js';
import { guide, fill } from './setup.js';
import { invoke, make } from './ui.js';

export const project = {
  /** The folder on this Mac, or null when no project is open. */
  path: null,
  name: '',
  main: 'index.html',
  settings: {},
  /** The file they are in. Projects from before version 0.4 have it at the top. */
  settingsPath: '.overshoot/overshoot.json',
  /** { path, kind, size, modified } for every file. */
  files: [],
};

const listeners = new Set();
/** @param listener called with the paths that changed, after the list of files is up to date */
export const onFiles = (listener) => listeners.add(listener);

export const fileAt = (path) => project.files.find((file) => file.path === path) ?? null;
export const filesOf = (...kinds) => project.files.filter((file) => kinds.includes(file.kind));
export const nameOf = (path) => path.split(isWindows ? /[\\/]/ : '/').at(-1);
/** Overshoot makes its videos in `render`. A HyperFrames project keeps them in `renders`. */
export const isRender = (path) => /^renders?\//i.test(path);
/** Every video that can be reviewed, the newest first. */
/** Whether Review can play it. */
export const isVideo = (path) => /\.(mp4|m4v|mov)$/i.test(path);
export const renders = () => project.files.filter(({ path }) => isRender(path) && isVideo(path)).sort((a, b) => b.modified - a.modified || b.path.localeCompare(a.path, undefined, { numeric: true }));

export async function openProject(path) {
  const { path: root, settings, settings_path: settingsPath, files } = await invoke('open_project', { path });
  Object.assign(project, { path: root, settings, settingsPath, files, name: settings.name || nameOf(root), main: settings.main || 'index.html' });
  await refreshGuide().catch(() => {}); // a project on a locked disk can still be opened
  return project;
}

export async function closeProject() {
  await invoke('close_project');
  Object.assign(project, { path: null, name: '', main: 'index.html', settings: {}, files: [] });
}

/** A newer Overshoot can do more, and the agent should know. Only its own part is replaced. */
async function refreshGuide() {
  const fresh = fill(await template('AGENTS.md'), { name: project.name, main: project.main });
  const old = await invoke('read_text', { path: 'AGENTS.md' }).catch(() => null);
  const next = guide(old, fresh);
  if (next !== old) await invoke('write_text', { path: 'AGENTS.md', text: next, seen: old });
}

export const template = async (name) => {
  const answer = await fetch(`templates/${name}`);
  if (!answer.ok) throw new Error(`The template ${name} is missing.`);
  return answer.text();
};

export async function saveSettings(changes) {
  Object.assign(project.settings, changes);
  await invoke('write_text', { path: project.settingsPath, text: `${JSON.stringify(project.settings, null, 2)}\n`, seen: null });
  project.name = project.settings.name || project.name;
  project.main = project.settings.main || project.main;
}

export async function refreshFiles(changed = []) {
  if (!project.path) return;
  project.files = await invoke('list_files');
  for (const listener of listeners) listener(changed);
}

window.__TAURI__.event.listen('files-changed', ({ payload }) => refreshFiles(payload).catch(() => {}));

/* Small pictures of files */

const previews = new Set();
/** @param listener called with the path on this Mac when a video got a copy that is quick to jump
 *  around in, and with its path in the project when it has one */
export const onPreview = (listener) => previews.add(listener);
/** Resolves when there is a copy that the window can play, for a video that it can't play itself. */
export async function copyOf(path) {
  const { listen } = window.__TAURI__.event;
  let look;
  const changed = new Promise((done) => (look = done));
  const hear = ({ payload }) => payload === path && look();
  const stops = await Promise.all(['preview-ready', 'preview-failed'].map((name) => listen(name, hear)));
  try {
    let state = await invoke('copy_state', { path }); // it may have been ready before anybody listened
    if (state === 'coming') {
      await changed;
      state = await invoke('copy_state', { path });
    }
    if (state !== 'ready') throw new Error(`“${nameOf(path)}” can’t be played here, and no copy could be made of it.`);
  } finally {
    for (const stop of stops) stop();
  }
}

window.__TAURI__.event.listen('preview-ready', ({ payload }) => {
  const inside = project.path && payload.startsWith(`${project.path}/`) ? payload.slice(project.path.length + 1) : null;
  // Until now these were only near the moment that was asked for.
  if (inside) for (const key of pictures.keys()) if (key.startsWith(`${inside}|`)) pictures.delete(key);
  for (const listener of previews) listener(payload, inside);
});

/** Small pictures need the same part of the Mac as the video. They wait while somebody is jumping
    around in it, and are made one after the other. */
let quiet = 0;
export const holdPictures = () => (quiet = performance.now() + 300);
let line = Promise.resolve();
export function inLine(work) {
  const mine = line.then(async () => {
    for (let wait; (wait = quiet - performance.now()) > 0; ) await new Promise((done) => setTimeout(done, wait));
    return work();
  });
  line = mine.catch(() => {});
  return mine;
}

const pictures = new Map();

/** A frame of a video, as a canvas. The same one is only fetched once. In a video that is slow to
 *  jump around in it is one nearby. */
export function frameOf(file, time, longest) {
  const key = `${file.path}|${file.modified}|${time.toFixed(2)}|${longest}`;
  if (!pictures.has(key)) {
    pictures.set(
      key,
      inLine(() => invoke('grab_file', { path: file.path, time, longest })).then((bytes) => {
        const head = new DataView(bytes);
        const [width, height] = [head.getUint32(0, true), head.getUint32(4, true)];
        const canvas = make('canvas', { width, height });
        canvas.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(new Uint8ClampedArray(bytes, 16), width, height), 0, 0);
        return canvas;
      }),
    );
    if (pictures.size > 400) pictures.delete(pictures.keys().next().value);
  }
  return pictures.get(key);
}

const waves = new Map();

/** How loud a file is, fifty times a second, from 0 to 255. */
export function wavesOf(file) {
  const key = `${file.path}|${file.modified}`;
  if (!waves.has(key)) waves.set(key, invoke('sound_peaks', { path: file.path }).then((bytes) => new Uint8Array(bytes), () => new Uint8Array()));
  return waves.get(key);
}

// What is in a new project. The texts are in `templates`, this puts the right values in them. No
// screen and no files here, so all of it can be tested. The pages there end with .txt, because
// Tauri adds things of its own to every .html file that is built into the app.

import { encode } from './source.js';

export const SIZES = [
  { label: 'Landscape, 16:9', width: 1920, height: 1080 },
  { label: 'Portrait, 9:16', width: 1080, height: 1920 },
  { label: 'Square, 1:1', width: 1080, height: 1080 },
  { label: 'Post, 4:5', width: 1080, height: 1350 },
  { label: '4K, 16:9', width: 3840, height: 2160 },
];
export const RATES = [24, 25, 30, 50, 60];
export const TEMPLATES = ['AGENTS.md', 'CLAUDE.md', 'script.md', 'index.html.txt'];

/** Puts values where the text says `{{name}}`. */
export const fill = (template, values, write = String) => template.replace(/\{\{(\w+)\}\}/g, (whole, name) => (name in values ? write(values[name]) : whole));

const START = '<!-- overshoot:start -->';
const END = '<!-- overshoot:end -->';

/**
 * The guide for AI agents, in the file that is there already. Overshoot keeps its own part up to
 * date and leaves everything around it alone.
 */
export function guide(existing, fresh) {
  if (!existing?.trim()) return fresh;
  const [from, to] = [existing.indexOf(START), existing.indexOf(END)];
  if (from < 0 || to < from) return `${existing.trimEnd()}\n\n${fresh}`;
  return existing.slice(0, from) + fresh.trim() + existing.slice(to + END.length);
}

/** Where a title goes, and how large it is, for any size of video. */
export function titlePlace({ width, height }) {
  const size = Math.round(Math.min(width, height) / 9);
  const room = Math.round(width * 0.8);
  return { size, room, left: Math.round((width - room) / 2), top: Math.round(height / 2 - size * 0.575) };
}

/** An id from a name: "Opening shot" → "opening-shot". */
export const slug = (name) => name.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(\d)/, 'c$1') || 'composition';

/** The same for a file, where letters of every language are welcome. */
export const fileName = (name) => name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';

/**
 * @param templates the texts of TEMPLATES by name
 * @param wish { name, width, height, fps, duration }
 * @param there { main, isNew }: the main composition, and whether it still has to be made
 * @returns the files of a new project as [path, text]
 */
export function projectFiles(templates, wish, { main, isNew }) {
  const values = { ...wish, main, ...titlePlace(wish) };
  return [
    ['.overshoot/overshoot.json', `${JSON.stringify({ overshoot: 1, name: wish.name, main }, null, 2)}\n`],
    ['AGENTS.md', fill(templates['AGENTS.md'], values)],
    ['CLAUDE.md', templates['CLAUDE.md']],
    ['script/script.md', fill(templates['script.md'], values)],
    ...(isNew ? [[main, fill(templates['index.html.txt'], values, (value) => encode(String(value)))]] : []),
  ];
}

/** The main composition of a folder: the one that is there, or a name that is still free. */
export function mainOf(compositions, taken) {
  if (compositions.includes('index.html')) return { main: 'index.html', isNew: false };
  const top = compositions.filter((path) => !path.includes('/'));
  if (top.length) return { main: top[0], isNew: false };
  const names = new Set(taken.map((name) => name.toLowerCase()));
  return { main: ['index.html', 'video.html', 'main-video.html'].find((name) => !names.has(name)) ?? 'overshoot.html', isNew: true };
}

/** A new composition or precomp. */
export const composition = (template, { name, width, height, fps, duration }) => fill(template, { name, id: slug(name), width, height, fps, duration }, (value) => encode(String(value)));

/** What to paste into an AI agent, so it knows where to work. */
export const briefing = (path, task) => [`Work in this Overshoot project: ${path}`, 'Read AGENTS.md in that folder first. It explains how the project works.', '', task].join('\n');

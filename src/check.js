// Looks for mistakes in a composition before they show up as an empty spot in the video.

import { KINDS, filesOf, readComposition } from './layers.js';
import { PRESETS, readAnimate, readPreset } from './motion.js';
import { get, has, lineOf, parse } from './source.js';

/**
 * @param text the HTML of the composition
 * @param exists tells whether a file is in the project, by its path from the project folder
 * @returns [{ line, level: 'error' | 'warning', text, index }] in the order of the file. `index` is
 * the number of the element, when the mistake is in one
 */
export function check(text, exists = () => true) {
  const doc = parse(text);
  const found = [];
  const add = (node, level, message) => found.push({ line: node ? lineOf(doc, node) : 1, level, text: message, index: node?.index });
  const comp = readComposition(doc);
  if (!comp) return [{ line: 1, level: 'error', text: 'There is no element with data-composition-id, so this file is not a composition.' }];

  const { root, layers, duration } = comp;
  if (!has(root, 'data-duration') && !comp.scripted) add(root, 'warning', `The composition has no data-duration. It ends with its last layer, at ${duration}s.`);
  for (const name of ['data-width', 'data-height']) if (!(Number(get(root, name)) > 0)) add(root, 'error', `The composition needs ${name}, in pixels.`);

  const ids = new Map();
  for (const node of doc.nodes) {
    const id = get(node, 'id');
    if (!id) continue;
    if (ids.has(id)) add(node, 'error', `The id “${id}” is already used on line ${ids.get(id)}.`);
    else ids.set(id, lineOf(doc, node));
  }

  for (const layer of layers) {
    const { node, kind, start } = layer;
    const name = `${KINDS[kind]} “${layer.name}”`;
    const [from, length] = [get(node, 'data-start'), get(node, 'data-duration')];
    if (from !== null && !/^\s*[-+]?[\d.]+\s*$/.test(from)) {
      const other = /^\s*([a-z_][\w-]*)/i.exec(from)?.[1];
      if (!other || !ids.has(other)) add(node, 'error', `${name} starts at “${from}”, which is not a number of seconds or the id of another layer.`);
    }
    if (length !== null && !(Number(length) > 0)) add(node, 'error', `${name} has data-duration="${length}". It should be a number of seconds above 0.`);
    if (start >= duration) add(node, 'warning', `${name} starts at ${start}s, but the composition ends at ${duration}s. It never shows.`);
    if (!layer.timed && has(node, 'data-duration')) add(node, 'warning', `${name} has a data-duration but no data-start, so it shows all the time.`);
  }

  for (const node of doc.nodes) {
    for (const [attribute, leaving] of [['data-in', false], ['data-out', true]]) {
      const problem = readPreset(get(node, attribute), leaving)?.problem;
      if (problem) add(node, 'error', `${attribute}: ${problem}`);
    }
    for (const problem of readAnimate(get(node, 'data-animate')).problems) add(node, 'error', `data-animate: ${problem}`);
    if (readPreset(get(node, 'data-in'))?.name === 'draw' && node.tag !== 'svg') add(node, 'warning', `“${PRESETS.draw.label}” only works on lines in an <svg>.`);
    for (const attribute of ['data-params', 'data-variable-values', 'data-composition-variables']) {
      if (has(node, attribute) && !isJson(get(node, attribute))) add(node, 'error', `${attribute} is not valid JSON.`);
    }
  }

  for (const { node, name, path } of filesOf(doc)) {
    if (!path || exists(decodeURI(path))) continue;
    add(node, 'error', `${name === 'src' ? `<${node.tag}>` : name} asks for “${path}”, but that file is not in the project.`);
  }

  const script = doc.nodes.filter((node) => node.tag === 'script').map((node) => text.slice(node.head, node.tail)).join('\n');
  for (const [pattern, why] of [
    [/\b(Date\.now|performance\.now)\s*\(|\bnew Date\(\s*\)/, 'The clock of the computer runs on while a frame is drawn. Work out everything from the time of the frame.'],
    [/\b(setInterval|setTimeout|requestAnimationFrame)\s*\(/, 'Timers do not run in step with the video. Draw in an “overshoot:seek” listener.'],
  ]) {
    if (pattern.test(script)) add(null, 'warning', why);
  }
  return found.sort((a, b) => a.line - b.line);
}

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The list as text, for an agent or a terminal. */
export const report = (path, problems) => problems.map(({ line, level, text }) => `${path}:${line} ${level}: ${text}`).join('\n');

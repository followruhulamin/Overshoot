// Finds the layers of a composition: what they are, when they show, and which one is in front.

import { isDrawn } from './shapes.js';
import { decode, get, has, innerOf, parse, plainText, styleOf, within } from './source.js';

const UNSEEN = new Set(['script', 'style', 'template', 'link', 'meta', 'title', 'head', 'br', 'source', 'track', 'defs']);
const MEDIA = new Set(['video', 'audio']);
export const isUnseen = (node) => UNSEEN.has(node.tag);

export const KINDS = {
  text: 'Text',
  shape: 'Shape',
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  comp: 'Precomp',
  three: 'three.js scene',
  blender: 'Blender scene',
  group: 'Group',
};

/** Which icon a layer gets. A star looks like a star. */
export const signOf = (node, kind) => (kind === 'shape' && isDrawn(get(node, 'data-shape')) ? get(node, 'data-shape') : kind);

/** The element that holds a composition. */
export const rootOf = (doc) => doc.nodes.find((node) => has(node, 'data-composition-id')) ?? null;

export function kindOf(doc, node) {
  if (has(node, 'data-composition-src')) return 'comp';
  if (has(node, 'data-three')) return 'three';
  if (has(node, 'data-blender')) return 'blender';
  if (MEDIA.has(node.tag)) return node.tag;
  if (node.tag === 'img' || node.tag === 'picture') return 'image';
  if (node.tag === 'svg') return 'shape';
  if (node.tag === 'canvas' || node.tag === 'iframe') return 'group';
  const text = plainText(doc, node);
  if (text) return 'text';
  if (text === '') return 'shape';
  // Words in several colours are still one text.
  const inline = [...within(node)].every(({ tag }) => ['span', 'b', 'strong', 'i', 'em', 'u', 'br', 'mark', 'small', 'sup', 'sub', 'a'].includes(tag));
  return inline ? 'text' : 'group';
}

const number = (text) => {
  const value = Number.parseFloat(text ?? '');
  return Number.isFinite(value) ? value : null;
};

/**
 * @param natural how long the files play that have no `data-duration`, as { element index: seconds }
 * @returns { root, id, width, height, duration, fps, scripted, layers } with the layer in front
 * first, or null when the file is not a composition
 */
export function readComposition(source, natural = {}) {
  const doc = typeof source === 'string' ? parse(source) : source;
  const root = rootOf(doc);
  if (!root) return null;
  const timed = [...within(root)].filter((node) => has(node, 'data-start'));
  const direct = root.children.filter((node) => !UNSEEN.has(node.tag));
  const nodes = [...new Set([...direct, ...timed])];

  const total = number(get(root, 'data-duration'));
  const starts = new Map();
  /** A start is a number, or "intro + 0.5": half a second after the end of #intro. */
  const startOf = (node, asked = new Set()) => {
    if (starts.has(node)) return starts.get(node);
    const text = get(node, 'data-start') ?? '0';
    const other = /^\s*([a-z_][\w-]*)\s*(?:([+-])\s*([\d.]+))?\s*$/i.exec(text);
    let start = number(text) ?? 0;
    const before = other && doc.nodes.find((one) => get(one, 'id') === other[1]);
    if (before && !asked.has(node)) {
      asked.add(node);
      start = startOf(before, asked) + (lengthOf(before) ?? 0) + (other[3] ? Number(other[2] + other[3]) : 0);
    }
    starts.set(node, start);
    return start;
  };
  const lengthOf = (node) => number(get(node, 'data-duration')) ?? natural[node.index] ?? (node.tag === 'img' && has(node, 'data-start') ? 3 : null);

  const ends = nodes.map((node) => startOf(node) + (lengthOf(node) ?? 0));
  const duration = total ?? (Math.max(0, ...ends) || 5);

  const layers = nodes.map((node) => {
    const start = startOf(node);
    const known = lengthOf(node);
    const kind = kindOf(doc, node);
    return {
      node,
      index: node.index,
      id: get(node, 'id'),
      kind,
      name: nameOf(doc, node, kind),
      start,
      duration: known ?? Math.max(duration - start, 0),
      /** Without a time of its own a layer shows from start to end. */
      timed: has(node, 'data-start'),
      hidden: has(node, 'data-hidden'),
      locked: has(node, 'data-locked'),
      inside: insideOf(node, nodes),
    };
  });

  return {
    root,
    id: get(root, 'data-composition-id'),
    width: number(get(root, 'data-width')) ?? 1920,
    height: number(get(root, 'data-height')) ?? 1080,
    fps: number(get(root, 'data-fps')) ?? 30,
    duration,
    /** Its own scripts move things too, and those only run when the page loads. */
    scripted: doc.nodes.some((node) => node.tag === 'script' && !/json/.test(get(node, 'type') ?? '')),
    layers: inOrder(layers),
  };
}

/** What is inside a group, as rows below it. They have no time of their own, so they show as long as it does. */
export function partsOf(doc, layer) {
  if (layer.kind !== 'group') return [];
  return layer.node.children
    .filter((node) => !isUnseen(node) && !has(node, 'data-start'))
    .map((node) => {
      const kind = kindOf(doc, node);
      return { node, index: node.index, id: get(node, 'id'), kind, name: nameOf(doc, node, kind), start: layer.start, duration: layer.duration, timed: false, part: true, hidden: has(node, 'data-hidden'), locked: has(node, 'data-locked'), inside: layer.index };
    });
}

/** The layer this one sits in, when it has a time of its own inside another layer. */
function insideOf(node, nodes) {
  for (let one = node.parent; one; one = one.parent) if (nodes.includes(one)) return one.index;
  return null;
}

/** In front first, sound last. Layers inside another one follow it. */
function inOrder(layers) {
  const depth = (layer) => number(styleOf(layer.node)['z-index']) ?? 0;
  const sort = (list) => list.sort((a, b) => (a.kind === 'audio') - (b.kind === 'audio') || depth(b) - depth(a) || (a.kind === 'audio' ? a.index - b.index : b.index - a.index));
  const add = (inside) => sort(layers.filter((layer) => layer.inside === inside)).flatMap((layer) => [layer, ...add(layer.index)]);
  return add(null);
}

const FILE = { comp: 'data-composition-src', three: 'data-three', blender: 'data-blender', image: 'src', video: 'src', audio: 'src' };

function nameOf(doc, node, kind) {
  const given = get(node, 'data-name');
  if (given) return given;
  if (kind === 'text') {
    const text = decode(innerOf(doc, node).replace(/<!--.*?-->/gs, '').replace(/<br[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 60);
  }
  const file = get(node, FILE[kind]);
  return get(node, 'id') ?? file?.split('/').at(-1) ?? KINDS[kind];
}

/** An id that is not in use yet: `title`, then `title-2`, and after that `title-3`. */
export function freeId(doc, wish) {
  const used = new Set(doc.nodes.map((node) => get(node, 'id')));
  const base = (used.has(wish) ? wish.replace(/-\d+$/, '') : wish).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(\d)/, 'layer-$1') || 'layer';
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** The files a composition uses, with the element that asks for each. */
export function filesOf(doc) {
  return doc.nodes.flatMap((node) =>
    ['src', 'poster', 'data-composition-src', 'data-three', 'data-blender'].flatMap((name) => {
      const path = get(node, name);
      return path && !/^([a-z]+:|\/\/|#)/i.test(path) ? [{ node, name, path: path.replace(/^\.?\//, '').replace(/[?#].*$/, '') }] : [];
    }),
  );
}

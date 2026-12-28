// What a person does to a composition, as changes to its text: adding, moving in time, cutting,
// changing the order, and putting layers together in a precomp. No screen here, so all of it can be
// tested.

import { lengthOf, readAnimate, readPreset, writeAnimate, writePreset } from './motion.js';
import { freeId, isUnseen, rootOf } from './layers.js';
import { apply, changeStyle, encode, get, has, innerOf, insert, move, outer, parse, remove, setAttributes, setStyles, styleOf, within } from './source.js';
import { isDrawn, isLine, shapeOptions, shapePath } from './shapes.js';

/** Seconds as they are written in a file. */
export const time = (value) => Number(value.toFixed(3));

/** Kinds that play something, so cutting off their beginning means starting later in the file. */
export const plays = (kind) => ['video', 'audio', 'comp', 'three', 'blender'].includes(kind);

/* Time */

const RELATIVE = /^\s*([a-z_][\w-]*)\s*(?:([+-])\s*([\d.]+))?\s*$/i;

/** A layer that starts after another one keeps doing so, with another distance. */
export function startText(layer, start) {
  const relative = RELATIVE.exec(get(layer.node, 'data-start') ?? '');
  if (!relative) return String(time(Math.max(start, 0)));
  const [, id, sign, distance] = relative;
  const end = layer.start - (distance ? Number(sign + distance) : 0);
  const by = time(start - end);
  return by ? `${id} ${by < 0 ? '-' : '+'} ${Math.abs(by)}` : id;
}

/** Keyframes count from the start of their layer. This keeps them at the same moment when it moves. */
export function shiftKeys(node, by) {
  const { tracks } = readAnimate(get(node, 'data-animate'));
  if (!tracks.length || !by) return null;
  return writeAnimate(tracks.map((track) => ({ ...track, keys: track.keys.map((key) => ({ ...key, time: key.time + by })) })));
}

export const rateOf = (node) => Number.parseFloat(get(node, 'data-playback-rate') ?? '') || 1;
export const playsFrom = (node) => Number.parseFloat(get(node, 'data-media-start') ?? get(node, 'data-playback-start') ?? '') || 0;

/** Moves a layer to another moment, with everything on it. */
export const moveInTime = (doc, layer, start) => setAttributes(doc, layer.node, { 'data-start': startText(layer, start), ...(layer.timed || has(layer.node, 'data-duration') ? {} : { 'data-duration': time(layer.duration) }) });

/** The id of the layer that this one starts after, or null. */
const leaderOf = ({ node }) => RELATIVE.exec(get(node, 'data-start') ?? '')?.[1] ?? null;

/** Moves layers by the same time, with everything inside them. One that starts after another one of
    them comes along by itself. */
export function moveLayers(doc, comp, layers, by) {
  const goes = (layer) => layers.includes(layer) || comp.layers.some((other) => other.index === layer.inside && goes(other));
  const moving = comp.layers.filter(goes);
  const ids = moving.map(({ id }) => id).filter(Boolean);
  return moving.filter((layer) => !ids.includes(leaderOf(layer))).flatMap((layer) => moveInTime(doc, layer, layer.start + by));
}

/** Cuts something off the beginning, or gives it back. What is left stays where it is in time. */
export function trimStart(doc, layer, start) {
  const { node, kind } = layer;
  const by = start - layer.start;
  const changes = { 'data-start': startText(layer, start), 'data-duration': time(layer.duration - by) };
  if (plays(kind)) changes[has(node, 'data-playback-start') ? 'data-playback-start' : 'data-media-start'] = time(Math.max(playsFrom(node) + by * rateOf(node), 0)) || null;
  const keys = shiftKeys(node, -by);
  if (keys) changes['data-animate'] = keys;
  return setAttributes(doc, node, changes);
}

export const trimEnd = (doc, layer, end) => setAttributes(doc, layer.node, { 'data-duration': time(Math.max(end - layer.start, 0.001)), ...(layer.timed ? {} : { 'data-start': '0' }) });

/** The earliest a layer can start when its beginning is given back: a file has no more than all. */
export const earliest = (layer) => (plays(layer.kind) && layer.kind !== 'three' ? Math.max(layer.start - playsFrom(layer.node) / rateOf(layer.node), 0) : 0);

/* Adding */

/** Puts layers in front of all others. Scripts at the end of a file stay at the end. */
export function add(doc, html) {
  const root = rootOf(doc);
  const last = root.children.filter((node) => !isUnseen(node)).at(-1);
  const next = last ? root.children[root.children.indexOf(last) + 1] : root.children[0];
  return insert(doc, root, next ?? null, html);
}

/**
 * Gives every element in a piece of HTML an id that is not in use, also where they are mentioned.
 * @returns { html, ids } with the ids of the outermost elements
 */
export function withFreeIds(doc, html, wish = null) {
  const piece = parse(html);
  const taken = parse(doc.text); // a copy, so new ids can be added to it
  const names = new Map();
  const take = (id) => {
    const free = id !== wish && taken.nodes.every((node) => get(node, 'id') !== id) ? id : freeId(taken, id);
    taken.nodes.push({ attrs: [{ name: 'id', value: free }] });
    return free;
  };
  for (const node of piece.nodes) {
    const id = get(node, 'id');
    if (id) names.set(id, take(wish && !node.parent.parent ? wish : id));
  }
  const edits = piece.nodes.flatMap((node) => {
    const changes = {};
    const id = get(node, 'id');
    if (id) changes.id = names.get(id);
    else if (!node.parent.parent) changes.id = take(wish ?? get(node, 'data-shape') ?? 'layer');
    const start = RELATIVE.exec(get(node, 'data-start') ?? '');
    if (start && names.has(start[1])) changes['data-start'] = get(node, 'data-start').replace(start[1], names.get(start[1]));
    for (const { name, value } of node.attrs) {
      const mention = /^(?:url\(\s*)?#([\w-]+)\)?$/.exec(value);
      if (mention && names.has(mention[1])) changes[name] = value.replace(`#${mention[1]}`, `#${names.get(mention[1])}`);
    }
    return setAttributes(piece, node, changes);
  });
  const done = apply(html, edits);
  return { html: done, ids: parse(done).root.children.map((node) => get(node, 'id')) };
}

/** Copies in front of the layers themselves. */
export function duplicate(doc, nodes) {
  const ids = [];
  let known = doc;
  const edits = nodes.flatMap((node) => {
    const copy = withFreeIds(known, outer(doc, node));
    ids.push(...copy.ids);
    known = parse(`${known.text}${copy.html}`); // the next copy may not take the same id
    const next = node.parent.children[node.parent.children.indexOf(node) + 1] ?? null;
    return insert(doc, node.parent, next, copy.html);
  });
  return { edits, ids };
}

/* Removing */

/** Layers that start after one that goes away or changes keep the moment they have now. */
function setFree(doc, comp, ids, except = []) {
  return comp.layers.flatMap(({ node, start }) => {
    const relative = RELATIVE.exec(get(node, 'data-start') ?? '');
    if (!relative || !ids.includes(relative[1]) || except.includes(node)) return [];
    return setAttributes(doc, node, { 'data-start': time(start) });
  });
}

const holds = (outside, node) => outside !== node && outside.start <= node.start && outside.end >= node.end;
/** Without the ones that are inside another one of the list. */
export const outermost = (nodes) => nodes.filter((node) => !nodes.some((other) => holds(other, node)));

export function removeLayers(doc, comp, nodes) {
  const gone = outermost(nodes);
  const ids = gone.flatMap((node) => [node, ...within(node)]).map((node) => get(node, 'id')).filter(Boolean);
  const inside = comp.layers.map(({ node }) => node).filter((node) => gone.some((one) => one === node || holds(one, node)));
  return [...gone.flatMap((node) => remove(doc, node)), ...setFree(doc, comp, ids, inside)];
}

/* Cutting in two */

/** @returns { edits, ids } with the ids of the second halves */
export function split(doc, comp, layers, moment) {
  const ids = [];
  let known = doc;
  const edits = layers.flatMap((layer) => {
    const { node, start, duration } = layer;
    const [first, second] = [moment - start, start + duration - moment];
    if (first < 0.001 || second < 0.001) return [];
    const copy = withFreeIds(known, outer(doc, node));
    known = parse(`${known.text}${copy.html}`);
    const piece = parse(copy.html);
    const half = piece.root.children[0];
    const changes = { 'data-start': time(moment), 'data-duration': time(second), 'data-in': null, 'data-fade-in': null };
    if (plays(layer.kind)) changes['data-media-start'] = time(playsFrom(node) + first * rateOf(node));
    if (has(node, 'data-playback-start')) changes['data-playback-start'] = null;
    const keys = shiftKeys(node, -first);
    if (keys) changes['data-animate'] = keys;
    ids.push(...copy.ids);
    const next = node.parent.children[node.parent.children.indexOf(node) + 1] ?? null;
    // What came after the whole layer now comes after its second half.
    const followers = comp.layers.filter((other) => other.id !== layer.id && RELATIVE.exec(get(other.node, 'data-start') ?? '')?.[1] === layer.id);
    return [
      ...setAttributes(doc, node, { 'data-duration': time(first), 'data-out': null, 'data-fade-out': null, ...(layer.timed ? {} : { 'data-start': '0' }) }),
      ...insert(doc, node.parent, next, apply(copy.html, setAttributes(piece, half, changes))),
      ...followers.flatMap((other) => setAttributes(doc, other.node, { 'data-start': get(other.node, 'data-start').replace(layer.id, copy.ids[0]) })),
    ];
  });
  return { edits, ids };
}

/* The order */

const depthOf = (node) => Number.parseFloat(styleOf(node)['z-index'] ?? '') || 0;

/** Puts a layer right in front of another one, or right behind it. Returns the new text. */
export function reorder(doc, node, target, inFront) {
  if (node === target || node.parent !== target.parent) return doc.text;
  const [index, other] = [node.index, target.index];
  const depth = depthOf(target);
  const same = depthOf(node) === depth ? doc : parse(apply(doc.text, setStyles(doc, node, { 'z-index': depth || null })));
  const [one, two] = [same.nodes[index], same.nodes[other]];
  const next = two.parent.children[two.parent.children.indexOf(two) + 1] ?? null;
  return apply(same.text, move(same, one, one.parent, inFront ? next : two));
}

/* Precomps */

/**
 * Moves layers to a composition of their own and leaves one layer in their place.
 * @returns { text, file, id }: this composition, the new one, and the id of the layer
 */
export function precompose(doc, comp, layers, { name, path }) {
  const root = comp.root;
  const nodes = layers.map(({ node }) => node);
  const ids = layers.map(({ id }) => id).filter(Boolean);
  const start = Math.min(...layers.map((layer) => layer.start));
  const end = Math.min(Math.max(...layers.map((layer) => layer.start + layer.duration)), Math.max(comp.duration, start + 0.1));
  const length = time(end - start);
  const id = freeId(doc, name);

  const inside = [...layers].sort((a, b) => a.index - b.index).map(({ node, start: begins, timed }) => {
    const html = outer(doc, node);
    const relative = RELATIVE.exec(get(node, 'data-start') ?? '');
    if (!timed || (relative && ids.includes(relative[1]))) return html;
    const piece = parse(html);
    return apply(html, setAttributes(piece, piece.nodes[0], { 'data-start': time(begins - start) }));
  });

  // Rules for the composition as a whole have to work in the new one too, except its background.
  const old = comp.id;
  const looks = doc.nodes.filter(({ tag, attrs }) => tag === 'style' || (tag === 'link' && attrs.some(({ name: attribute, value }) => attribute === 'rel' && /stylesheet/i.test(value))));
  const styles = looks.map((node) => outer(doc, node).replaceAll(`data-composition-id="${old}"`, `data-composition-id="${id}"`).replaceAll(`data-composition-id='${old}'`, `data-composition-id='${id}'`));
  const kept = Object.entries(styleOf(root)).filter(([property]) => !/^(background|width$|height$|left$|top$)/.test(property));
  const style = changeStyle('', { ...Object.fromEntries(kept), background: 'none' }).replace(/"/g, '&quot;');
  const [rootId, rootClass] = [get(root, 'id'), get(root, 'class')];
  const indent = (text, by) => text.split('\n').map((line) => (line.trim() ? by + line : line)).join('\n');
  const file = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8" />',
    `    <title>${encode(name)}</title>`,
    ...styles.map((one) => indent(one, '    ')),
    '    <style>html, body { background: none !important; }</style>',
    '  </head>',
    '  <body>',
    `    <div${rootId ? ` id="${rootId}"` : ''}${rootClass ? ` class="${rootClass}"` : ''} data-composition-id="${id}" data-width="${comp.width}" data-height="${comp.height}" data-fps="${comp.fps}" data-duration="${length}" style="${style}">`,
    ...inside.map((one) => indent(one, '      ')),
    '    </div>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');

  const front = nodes.reduce((a, b) => (depthOf(b) > depthOf(a) || (depthOf(b) === depthOf(a) && b.start > a.start) ? b : a));
  const layer = element('div', { id, 'data-composition-src': path, 'data-start': time(start), 'data-duration': length }, { ...FULL(comp), 'z-index': depthOf(front) || undefined });
  const edits = nodes.flatMap((node) => (node === front ? [{ from: node.start, to: node.end, text: layer }] : remove(doc, node)));
  return { text: apply(doc.text, [...edits, ...setFree(doc, comp, ids, nodes)]), file, id };
}

/* New layers */

const FULL = ({ width, height }) => ({ position: 'absolute', left: '0px', top: '0px', width: `${width}px`, height: `${height}px` });

/** An element as text. Attributes without a value are left out, empty ones are only a name. */
export function element(tag, attributes, styles, inner = '') {
  const style = Object.entries(styles).filter(([, value]) => value !== undefined && value !== null).map(([name, value]) => `${name}: ${value}`).join('; ');
  const written = Object.entries({ ...attributes, style }).filter(([, value]) => value !== undefined && value !== null && value !== false);
  const quoted = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const open = [tag, ...written.map(([name, value]) => (value === true ? name : `${name}="${quoted(value)}"`))].join(' ');
  return tag === 'img' ? `<${open} />` : `<${open}>${inner}</${tag}>`;
}

const place = ({ x, y, w, h }) => ({ position: 'absolute', left: `${Math.round(x)}px`, top: `${Math.round(y)}px`, width: w === undefined ? undefined : `${Math.round(w)}px`, height: h === undefined ? undefined : `${Math.round(h)}px` });
const when = ({ start, duration }) => ({ 'data-start': time(start), 'data-duration': duration === undefined ? undefined : time(duration) });

/** @param box where it goes: { x, y, w, h }. Without `w` a text is as wide as its words. */
export const newText = (comp, box, span, text = 'Text') =>
  element('div', { id: 'text', ...when(span) }, { ...place({ ...box, h: undefined }), 'font-size': `${Math.max(Math.round(Math.min(comp.width, comp.height) / 11), 8)}px`, 'font-weight': '700', 'line-height': '1.15', 'text-align': box.centred ? 'center' : undefined }, encode(text));

export function newShape(kind, box, span, colour) {
  const attributes = { id: kind, ...when(span) };
  if (kind === 'rectangle') return element('div', attributes, { ...place(box), background: colour });
  if (kind === 'ellipse') return element('div', attributes, { ...place(box), 'border-radius': '50%', background: colour });
  const paint = isLine(kind) ? { fill: 'none', stroke: colour, 'stroke-width': '8px', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } : { fill: colour };
  return element('svg', { ...attributes, 'data-shape': kind, viewBox: viewBox(box.w, box.h) }, { ...place(box), overflow: 'visible', rotate: box.turn ? `${box.turn}deg` : undefined, ...paint }, `<path d="${shapePath(kind, box.w, box.h)}" />`);
}

const viewBox = (w, h) => `0 0 ${Number(w.toFixed(1))} ${Number(h.toFixed(1))}`;

/** The path of a shape in another size: { viewBox, d }, or null for shapes that CSS can stretch. */
export function reshape(node, w, h) {
  const kind = get(node, 'data-shape');
  if (node.tag !== 'svg' || !isDrawn(kind) || !node.children.some(({ tag }) => tag === 'path')) return null;
  return { viewBox: viewBox(w, h), d: shapePath(kind, w, h, shapeOptions((name) => get(node, name))) };
}

export const reshapeEdits = (doc, node, { viewBox: box, d }) => [...setAttributes(doc, node, { viewBox: box }), ...setAttributes(doc, node.children.find(({ tag }) => tag === 'path'), { d })];

export function newMedia(kind, path, comp, box, span) {
  const id = path.split('/').at(-1).replace(/\.[^.]*$/, '');
  if (kind === 'audio') return element('audio', { id, src: path, ...when(span), 'data-volume': '1' }, {});
  if (kind === 'image') return element('img', { id, src: path, alt: '', ...when(span) }, { ...place(box), 'object-fit': 'cover' });
  if (kind === 'video') return element('video', { id, src: path, playsinline: true, ...when(span) }, { ...(box ? place(box) : FULL(comp)), 'object-fit': 'cover' });
  const source = { comp: 'data-composition-src', three: 'data-three', blender: 'data-blender' }[kind];
  return element('div', { id, [source]: path, ...when(span) }, box ? place(box) : FULL(comp));
}

/* Motion */

/** The motion of a layer with a name, as it is written, or null for none. */
export const presetText = (preset, leaving) => (preset && preset.name !== 'none' ? writePreset(preset, leaving) : null);

/** Turns `data-in` or `data-out` into another one and keeps the timing when it fits. */
export function changePreset(node, leaving, changes) {
  const now = readPreset(get(node, leaving ? 'data-out' : 'data-in'), leaving);
  const next = readPreset(changes.name ?? now?.name ?? 'fade', leaving);
  if (!next || changes.name === 'none') return null;
  const kept = now && !now.problem ? { duration: now.duration, delay: now.delay, by: now.by, gap: now.gap } : {};
  // A new kind of motion brings its own ease. `type` has times that suit no other one.
  const fresh = changes.name && changes.name !== now?.name;
  if (fresh && (changes.name === 'type' || now?.name === 'type')) for (const name of Object.keys(kept)) delete kept[name];
  const merged = { ...next, ...kept, ...(fresh ? {} : { ease: now?.ease ?? next.ease }), ...changes };
  if ('by' in changes && !('gap' in changes)) merged.gap = undefined;
  return writePreset(merged, leaving);
}

/** How long the motions of a layer take, for the ramps at both ends of its bar. */
export const ramps = (node, pieces = 1) => ({
  in: Math.max(lengthOf(readPreset(get(node, 'data-in')), pieces), 0),
  out: Math.max(lengthOf(readPreset(get(node, 'data-out'), true), pieces), 0),
});

/** Writes keyframes back, or takes the attribute away when there are none left. */
export const setTracksText = (tracks) => writeAnimate(tracks) || null;
export const setTracks = (doc, node, tracks) => setAttributes(doc, node, { 'data-animate': setTracksText(tracks) });

/** How many words a text has, for motions that go word by word. */
export const wordsOf = (doc, node) => innerOf(doc, node).replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length || 1;

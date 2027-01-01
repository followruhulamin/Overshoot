// The panel on the right: everything that can be changed about what is selected, or about the
// composition when nothing is. It is only built again when it needs other fields. Otherwise the
// fields get new values, so the one somebody is typing in is left alone.

import * as editor from './editor.js';
import { page, state } from './editor.js';
import * as change from './edits.js';
import { KINDS, kindOf, signOf } from './layers.js';
import { easing, PIECES, PRESETS, readColour, readPreset } from './motion.js';
import { firstFont, hexOf, allFonts, pickColour, pickFont, WEIGHTS } from './picker.js';
import { keys as keyNames, say } from './platform.js';
import { filesOf, isRender, nameOf } from './project.js';
import { isLine } from './shapes.js';
import { changeStyle, fromPlainText, get, has, parse, plainText, setAttributes, setInner, setStyles, styleOf } from './source.js';
import * as stage from './stage.js';
import { EASES, labelOf, showKeys } from './timeline.js';
import { RATES, SIZES } from './setup.js';
import { $, clamp, drag, icon, iconButton, invoke, make, menu, perFrame, remember, remembered, toast } from './ui.js';

const panel = $('inspector');
/** Called when the values may have changed. Each one brings one field up to date. */
let live = [];
let built = '';

export function render() {
  if (!state.comp) return;
  const plan = JSON.stringify([state.path, state.selected, state.selected.map(shapeOfFields), state.keys.length > 0, state.comp.scripted]);
  if (plan !== built) {
    built = plan;
    live = [];
    const top = panel.scrollTop;
    panel.replaceChildren(...sections().filter(Boolean));
    panel.scrollTop = top;
  }
  update();
}

/** Builds it again, also when the same thing is selected. */
export function rebuild() {
  built = '';
  render();
}

/** The parts of an element that decide which fields there are. */
function shapeOfFields(index) {
  const node = editor.node(index);
  const preset = (name, leaving) => {
    const now = readPreset(get(node, name), leaving);
    return now && [now.name, now.by];
  };
  return [kindOf(state.doc, node), get(node, 'data-shape'), editor.tracksOf(index).map(({ property }) => property), preset('data-in'), preset('data-out', true), plainText(state.doc, node) === null, get(node, 'data-composition-src'), get(node, 'data-three'), get(node, 'data-blender'), editor.layerAt(index)?.timed];
}

const update = () => live.forEach((one) => one());
/** The stage has measured what is selected. */
export const measured = update;

/* What the fields are about */

const first = () => state.selected[0];
const one = () => editor.node(first());
const box = () => stage.boxOf(first());
const look = (name) => box()?.look[name] ?? '';
const number = (text) => {
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? value : null;
};
const tidy = (value, digits = 1) => Number(value.toFixed(digits));

/** How the properties with a meaning of their own are written as a style. */
const STYLES = {
  opacity: (value) => ({ opacity: Number(value) === 1 ? null : value }),
  rotate: (value) => ({ rotate: Number(value) ? `${value}deg` : null }),
  scale: (value) => ({ scale: Number(value) === 1 ? null : value }),
  blur: (value) => ({ filter: Number(value) ? `blur(${value}px)` : null }),
};

/** Changes a property of everything that is selected: with a keyframe when it moves, and as a plain
    style when it doesn't. */
function set(property, value, merge = property) {
  const edits = state.selected.flatMap((index) => {
    const node = editor.node(index);
    if (value !== null && editor.trackOf(index, property)) return change.setTracks(state.doc, node, editor.tracksWith(index, { [property]: value }));
    return setStyles(state.doc, node, STYLES[property]?.(value) ?? { [property]: value });
  });
  editor.edit(edits, { merge });
}

/** What a property is when nothing moves, the way it is written in a keyframe. */
function resting(property) {
  if (property === 'x' || property === 'y' || property === 'blur') return '0';
  if (property === 'rotate') return String(number(look('rotate')) ?? 0);
  if (property === 'opacity' || property === 'scale') return String(number(look(property)) ?? 1);
  const value = look(property === 'border-radius' ? 'border-top-left-radius' : property);
  const parts = readColour(value);
  return parts ? hexOf(parts) : value === 'normal' || !value ? '0px' : value;
}

/** What a property is now, as a number. */
const now = (property, rest) => number(editor.animated(first(), property)) ?? rest;

/** Runs work that takes a moment, one at a time. While it is busy only the newest counts. */
function newest(work) {
  let next = null;
  let busy = false;
  return async (...args) => {
    next = args;
    if (busy) return;
    busy = true;
    while (next) {
      const newest = next;
      next = null;
      await work(...newest).catch(() => {});
      await editor.settled();
      await stage.refresh();
    }
    busy = false;
  };
}

/* Fields */

const section = (title, ...rows) => make('section', {}, title && make('h3', {}, ...[title].flat()), ...rows.filter(Boolean));
const row = (...fields) => make('div', { className: 'fields' }, ...fields.filter(Boolean));

/**
 * A number. Its name can be pulled sideways to change it.
 * @param read gives the value now, or null when there is none
 * @param key the property its keyframes are about
 */
function num(label, { read, write, step = 1, min = -Infinity, max = Infinity, unit = '', digits = 1, key, title, empty = '' }) {
  const input = make('input', { spellcheck: false, placeholder: empty, ariaLabel: title ?? label });
  const name = make('span', { className: 'pull', title: title ?? label }, label);
  const show = (value) => (value === null || value === undefined ? '' : `${tidy(value, digits)}${unit}`);
  const put = (value) => write(tidy(clamp(value, min, max), digits));
  live.push(() => {
    if (document.activeElement !== input) input.value = show(read());
  });
  let before = '';
  input.onfocus = () => {
    before = input.value;
    input.select();
  };
  const commit = () => {
    const value = number(input.value.replace(',', '.'));
    if (input.value !== before && value !== null) put(value);
    else input.value = before;
    before = input.value;
  };
  input.onblur = () => {
    commit();
    input.value = show(read());
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') input.value = before;
    if (event.key === 'Enter' || event.key === 'Escape') return input.blur();
    const direction = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    const value = clamp((number(input.value) ?? 0) + direction * step * (event.shiftKey ? 10 : 1), min, max);
    before = input.value = show(value);
    put(value);
  });
  name.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    document.activeElement?.blur?.();
    const start = read() ?? 0;
    const pull = perFrame(put);
    drag(down, {
      start: () => document.body.classList.add('pulling'),
      move: (event, dx) => {
        const value = clamp(start + dx * step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1), min, max);
        input.value = show(value);
        pull(value);
      },
      stop: (_, dragged) => {
        pull.flush();
        document.body.classList.remove('pulling');
        if (!dragged) input.focus();
      },
    });
  });
  return make('label', { className: 'field' }, name, input, key && diamond(key));
}

/** Adds or takes away a keyframe at this moment. */
function diamond(property) {
  if (state.selected.length !== 1) return null;
  const button = iconButton('key', 'Keyframe', (event) => {
    event.preventDefault(); // a label would send the click on to its field
    showKeys(first());
    editor.toggleKey(first(), property, editor.animated(first(), property) ?? resting(property));
  });
  button.classList.add('diamond');
  live.push(() => {
    const track = editor.trackOf(first(), property);
    button.classList.toggle('moves', Boolean(track));
    button.classList.toggle('here', editor.isKey(first(), property));
    button.title = !track ? `Add a keyframe, to change ${labelOf(property).toLowerCase()} over time` : editor.isKey(first(), property) ? 'Remove this keyframe' : 'Add a keyframe here';
  });
  return button;
}

function choice(label, { read, write, options, wide }) {
  const select = make('select', { ariaLabel: label }, ...options.map(([value, text]) => new Option(text, value)));
  live.push(() => {
    const value = read();
    if (value !== null && ![...select.options].some((option) => option.value === value)) select.append(new Option(value, value));
    select.value = value ?? '';
  });
  select.onchange = () => write(select.value);
  return make('label', { className: `field${wide ? ' wide' : ''}` }, make('span', {}, label), select);
}

/** @param options [[value, icon or text, title]] */
function buttons(label, { read, write, options }) {
  const list = options.map(([value, face, title]) => {
    const button = make('button', { type: 'button', title, onclick: () => write(value, button.ariaPressed === 'true') }, face.length > 2 ? icon(face) : face);
    button.addEventListener('mousedown', (event) => event.preventDefault()); // the words on the stage stay selected
    live.push(() => (button.ariaPressed = String(read(value))));
    return button;
  });
  return make('div', { className: 'field' }, label && make('span', {}, label), make('div', { className: 'group' }, ...list));
}

function check(label, { read, write }) {
  const input = make('input', { type: 'checkbox', onchange: () => write(input.checked) });
  live.push(() => (input.checked = read()));
  return make('label', { className: 'field check' }, input, make('span', {}, label));
}

/** @param read gives any CSS colour, or null for none */
function colour(label, { read, write, none, key, wide = Boolean(key) }) {
  const button = make('button', { type: 'button', className: 'colour', title: `${label}: choose a colour` }, make('i'), make('span'));
  const value = () => {
    const parts = readColour(read() ?? '');
    return parts && parts[3] > 0 ? hexOf(parts) : null;
  };
  live.push(() => {
    const hex = value();
    button.style.setProperty('--colour', hex ?? 'transparent');
    button.classList.toggle('empty', !hex);
    button.lastChild.textContent = hex ?? 'None';
  });
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.onclick = () => pickColour(button, { value: value() ?? remembered('colour', '#4f7cff'), change: write, swatches: editor.coloursInUse(), none });
  return make('div', { className: `field${wide ? ' wide' : ''}` }, make('span', {}, label), button, key && diamond(key));
}

function words(label, { read, write }) {
  const input = make('input', { spellcheck: false });
  live.push(() => {
    if (document.activeElement !== input) input.value = read() ?? '';
  });
  input.onchange = () => write(input.value);
  input.addEventListener('keydown', (key) => key.key === 'Enter' && input.blur());
  return make('label', { className: 'field wide' }, make('span', {}, label), input);
}

/** A line of text that follows the values. */
function note(read) {
  const line = make('p', { className: 'note' });
  live.push(() => {
    const text = read();
    line.hidden = !text;
    line.textContent = text ?? '';
  });
  return line;
}

const button = (label, act, more = {}) => make('button', { type: 'button', onclick: act, ...more }, label);

/* Which sections there are */

function sections() {
  if (!state.selected.length) return aboutComposition();
  const kinds = state.selected.map((index) => kindOf(state.doc, editor.node(index)));
  const all = (...some) => kinds.every((kind) => some.includes(kind));
  const single = state.selected.length === 1;
  const [kind] = kinds;
  if (all('audio')) return [heading(kinds), single && timing(), sound()];
  return [
    heading(kinds),
    place(kinds, single),
    all('text') && text(single),
    all('shape') && shape(),
    all('image', 'video') && picture(single, kind),
    single && kind === 'comp' && precomp(),
    single && kind === 'three' && three(),
    single && kind === 'blender' && blender(),
    all('group') && single && shape('Box'),
    single && timing(),
    all('video') && sound(),
    motion(single),
    state.keys.length > 0 && keyframe(),
    single && more(),
  ];
}

function heading(kinds) {
  if (state.selected.length > 1) {
    const same = new Set(kinds).size === 1;
    return make('section', { className: 'head' }, make('h2', {}, `${state.selected.length} ${same ? { audio: 'sounds', three: 'scenes', blender: 'scenes' }[kinds[0]] ?? `${KINDS[kinds[0]].toLowerCase()}s` : 'layers'}`));
  }
  const name = make('input', { className: 'title', spellcheck: false, ariaLabel: 'Name of this layer' });
  live.push(() => {
    if (document.activeElement !== name) name.value = get(one(), 'data-name') ?? get(one(), 'id') ?? '';
    name.placeholder = `<${one().tag}>`;
  });
  name.onchange = () => editor.rename(first(), name.value === get(one(), 'id') ? '' : name.value);
  name.addEventListener('keydown', (key) => key.key === 'Enter' && name.blur());
  // Everything it is in, so a whole card can be chosen after a click on the text in it.
  const outside = [];
  for (let up = one().parent; up && up !== state.comp.root && up.index > state.comp.root.index; up = up.parent) outside.unshift(up);
  const path = outside.map((node) => button(get(node, 'data-name') ?? get(node, 'id') ?? node.tag, () => editor.select([node.index]), { title: 'Select what this is in' }));
  return make(
    'section',
    { className: 'head' },
    path.length > 0 && make('nav', {}, ...path.flatMap((each) => [each, make('span', {}, '›')])),
    make('div', { className: 'row' }, icon(signOf(one(), kinds[0])), name),
    note(() => (has(one(), 'data-locked') ? 'This layer is locked.' : null)),
    note(() => (box() && !box().shown && kinds[0] !== 'audio' ? 'It doesn’t show at this moment.' : null)),
  );
}

/* Where it is */

const EVEN = ['image', 'video', 'comp', 'three', 'blender'];

function place(kinds, single) {
  const align = make(
    'div',
    { className: 'group align' },
    ...[
      ['left', 'To the left edge'],
      ['centre', 'In the middle, sideways'],
      ['far', 'To the right edge'],
      ['top', 'To the top'],
      ['middle', 'In the middle, up and down'],
      ['bottom', 'To the bottom'],
    ].map(([side, title]) => iconButton(side, title, () => editor.align(side).catch(toast))),
  );
  const opacity = num('Opacity', { read: () => (now('opacity', number(look('opacity'))) ?? 1) * 100, write: (value) => set('opacity', String(tidy(value / 100, 3))), min: 0, max: 100, unit: '%', digits: 0, key: 'opacity' });
  if (!single) return section('Place', align, row(opacity));

  const [kind] = kinds;
  const move = newest(async (axis, value) => {
    const at = box();
    if (!at) return;
    const tracks = editor.tracksOf(first()).map(({ property }) => property);
    if (tracks.includes('x') || tracks.includes('y')) {
      const other = axis === 'x' ? 'y' : 'x';
      return editor.setKeys(first(), { [axis]: String(tidy(value - at.rest[axis])), [other]: String(now(other, 0)) }, { merge: 'place' });
    }
    await editor.arrange([{ index: first(), by: axis === 'x' ? [value - at.rest.x, 0] : [0, value - at.rest.y] }], { merge: 'place' });
  });
  const even = () => EVEN.includes(kind) && remembered('even', true);
  const size = newest(async (side, value) => {
    const at = box();
    if (!at) return;
    const share = value / (at[side] || 1);
    const [w, h] = even() ? [at.width * share, at.height * share] : side === 'width' ? [value, at.height] : [at.width, value];
    const styles = {};
    if (even() || side === 'width') styles.width = `${tidy(Math.max(w - at.extra[0], 1))}px`;
    if (even() || side === 'height') styles.height = `${tidy(Math.max(h - at.extra[1], 1))}px`;
    if (at.look.display === 'inline') styles.display = 'inline-block';
    await editor.arrange([{ index: first(), styles, keep: [-1, -1], shape: change.reshape(one(), w, h) ?? undefined }], { merge: 'size' });
  });
  const shown = (axis) => (box() ? box().rest[axis] + (now(axis, 0) ?? 0) : null);
  return section(
    'Place',
    align,
    row(num('X', { read: () => shown('x'), write: (value) => move('x', value), key: 'x', title: 'From the left, in pixels' }), num('Y', { read: () => shown('y'), write: (value) => move('y', value), key: 'y', title: 'From the top, in pixels' })),
    row(
      num('W', { read: () => box()?.width ?? null, write: (value) => size('width', value), min: 1, title: 'Width' }),
      num('H', { read: () => (kind === 'text' && !box()?.sized.height ? null : (box()?.height ?? null)), write: (value) => size('height', value), min: 1, title: 'Height', empty: kind === 'text' ? 'Auto' : '' }),
    ),
    EVEN.includes(kind) && check('Keep the same shape', { read: () => remembered('even', true), write: (on) => remember('even', on) }),
    row(
      num('Scale', { read: () => (now('scale', number(look('scale'))) ?? 1) * 100, write: (value) => set('scale', String(tidy(value / 100, 3))), min: 0, unit: '%', digits: 1, key: 'scale' }),
      num('Turn', { read: () => now('rotate', number(look('rotate'))) ?? 0, write: (value) => set('rotate', String(value)), unit: '°', key: 'rotate', title: 'Rotation, in degrees' }),
    ),
    row(opacity, choice('Blend', { read: () => look('mix-blend-mode') || 'normal', write: (value) => editor.style({ 'mix-blend-mode': value === 'normal' ? null : value }), options: BLENDS })),
  );
}

const BLENDS = [['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['soft-light', 'Soft light'], ['hard-light', 'Hard light'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['color-dodge', 'Dodge'], ['difference', 'Difference'], ['plus-lighter', 'Add']];

/* Text */

function text(single) {
  const plainHere = single && plainText(state.doc, one()) !== null;
  let area = null;
  if (plainHere) {
    area = make('textarea', { rows: 2, spellcheck: false, ariaLabel: 'The words of this text' });
    live.push(() => {
      if (document.activeElement !== area) area.value = plainText(state.doc, one()) ?? '';
    });
    area.addEventListener('input', () => editor.edit(setInner(state.doc, one(), fromPlainText(area.value)), { merge: 'words' }));
    area.addEventListener('keydown', (key) => key.key === 'Escape' && area.blur());
  }
  const family = make('button', { type: 'button', className: 'font', title: 'Choose another font' }, make('span'), icon('down', 12));
  live.push(() => {
    const name = firstFont(look('font-family')) || 'System font';
    family.firstChild.textContent = name;
    family.firstChild.style.fontFamily = `"${name}", system-ui`;
  });
  family.onclick = () =>
    pickFont(family, {
      now: firstFont(look('font-family')),
      choose: (font) => {
        const weight = number(look('font-weight')) ?? 400;
        const nearest = font.weights.reduce((best, each) => (Math.abs(each - weight) < Math.abs(best - weight) ? each : best), font.weights[0] ?? 400);
        // A list in the file goes on after the first name, for computers that don't have the font.
        void stage.dress({ 'font-family': `'${font.name}', sans-serif`, ...(nearest === weight ? {} : { 'font-weight': String(nearest) }) });
      },
    });
  const weights = choice('Weight', { read: () => String(number(look('font-weight')) ?? 400), write: (value) => stage.dress({ 'font-weight': value }), options: Object.entries(WEIGHTS) });
  void allFonts().then((fonts) => {
    const known = fonts.find(({ name }) => name.toLowerCase() === firstFont(look('font-family')).toLowerCase())?.weights;
    if (known?.length) for (const option of weights.querySelectorAll('option')) option.disabled = !known.includes(Number(option.value));
  });
  const size = () => number(look('font-size')) ?? 16;
  const lineHeight = () => (look('line-height') === 'normal' ? null : (number(look('line-height')) ?? size()) / size());
  const is = (name, value) => look(name) === value;
  return section(
    'Text',
    area ?? (single && make('p', { className: 'note' }, 'Some words in this text have a look of their own. Double-click it in the video to change it.')),
    family,
    row(weights, num('Size', { read: () => now('font-size', size()), write: (value) => (editor.trackOf(first(), 'font-size') ? set('font-size', `${value}px`) : stage.dress({ 'font-size': `${value}px` }, { merge: 'font-size' })), min: 1, key: 'font-size' })),
    row(
      buttons('', {
        read: (name) => (name === 'bold' ? (number(look('font-weight')) ?? 400) >= 600 : name === 'italic' ? is('font-style', 'italic') : name === 'under' ? look('text-decoration-line').includes('underline') : is('text-transform', 'uppercase')),
        write: (name, on) => stage.dress({ bold: { 'font-weight': on ? '400' : '700' }, italic: { 'font-style': on ? 'normal' : 'italic' }, under: { 'text-decoration-line': on ? 'none' : 'underline' }, caps: { 'text-transform': on ? 'none' : 'uppercase' } }[name]),
        options: [['bold', 'B', 'Bold'], ['italic', 'I', 'Italic'], ['under', 'U', 'Underline'], ['caps', 'AA', 'All capitals']],
      }),
      buttons('', {
        read: (side) => ({ start: 'left', end: 'right', '-webkit-auto': 'left' }[look('text-align')] ?? look('text-align')) === side,
        write: (side) => editor.style({ 'text-align': side }),
        options: [['left', 'text-left', 'To the left'], ['center', 'text-center', 'In the middle'], ['right', 'text-right', 'To the right']],
      }),
    ),
    row(
      num('Line', { read: lineHeight, write: (value) => editor.style({ 'line-height': String(value) }, { merge: 'line-height' }), step: 0.01, min: 0.5, max: 5, digits: 2, title: 'Height of a line', empty: 'Auto' }),
      num('Letter', { read: () => ((number(look('letter-spacing')) ?? 0) / size()) * 100, write: (value) => editor.style({ 'letter-spacing': value ? `${tidy(value / 100, 4)}em` : null }, { merge: 'letter-spacing' }), step: 0.1, unit: '%', title: 'Space between letters' }),
    ),
    row(colour('Colour', { read: () => editor.animated(first(), 'color') ?? look('color'), write: (value) => void dressColour(value), key: 'color' }), colour('Behind', { read: () => look('background-color'), write: (value) => paint(value), none: 'No colour' }), shadow('text-shadow')),
  );
}

/** The colour of the words that are selected, or of all of them. */
async function dressColour(value) {
  if (editor.trackOf(first(), 'color')) return set('color', value);
  await stage.dress({ color: value }, { merge: 'color' });
}

/** The background. A gradient or a picture in it makes way for a colour. */
function paint(value) {
  editor.edit(
    state.selected.flatMap((index) => {
      const node = editor.node(index);
      if (value && editor.trackOf(index, 'background-color')) return change.setTracks(state.doc, node, editor.tracksWith(index, { 'background-color': value }));
      const whole = 'background' in styleOf(node) || (stage.boxOf(index)?.look['background-image'] ?? 'none') !== 'none';
      return setStyles(state.doc, node, whole ? { background: value ?? 'none', 'background-color': null, 'background-image': null } : { 'background-color': value ?? 'transparent' });
    }),
    { merge: 'fill' },
  );
}

function shadow(property) {
  const size = () => (property === 'text-shadow' ? (number(look('font-size')) ?? 60) / 60 : Math.min(state.comp.width, state.comp.height) / 1080);
  const soft = () => (property === 'text-shadow' ? `0 ${tidy(size() * 3)}px ${tidy(size() * 14)}px rgb(0 0 0 / 0.45)` : `0 ${tidy(size() * 16)}px ${tidy(size() * 48)}px rgb(0 0 0 / 0.35)`);
  return check('Shadow', { read: () => look(property) !== 'none' && look(property) !== '', write: (on) => editor.style({ [property]: on ? soft() : 'none' }) });
}

/* Shapes */

function shape(title = 'Shape') {
  const kind = get(one(), 'data-shape');
  const drawing = state.selected.every((index) => editor.node(index).tag === 'svg');
  if (drawing) {
    const options = (name) => ({
      read: () => number(get(one(), name)) ?? { 'data-points': kind === 'star' ? 5 : 6, 'data-depth': 0.55 }[name],
      write: (value) => reform({ [name]: String(value) }),
    });
    return section(
      title,
      row(
        !isLine(kind) && colour('Fill', { read: () => (look('fill') === 'none' ? null : (editor.animated(first(), 'fill') ?? look('fill'))), write: (value) => set('fill', value ?? 'none', 'fill'), none: 'No fill', key: 'fill' }),
        colour('Line', { read: () => (look('stroke') === 'none' ? null : (editor.animated(first(), 'stroke') ?? look('stroke'))), write: (value) => set('stroke', value ?? 'none', 'stroke'), none: isLine(kind) ? null : 'No line', key: 'stroke' }),
      ),
      row(
        num('Width', { read: () => now('stroke-width', number(look('stroke-width')) ?? 1), write: (value) => set('stroke-width', `${value}px`), min: 0, step: 0.5, key: 'stroke-width', title: 'How thick the line is' }),
        choice('Dashes', { read: () => (styleOf(one())['stroke-dasharray'] ? 'yes' : 'no'), write: (value) => editor.style({ 'stroke-dasharray': value === 'yes' ? `${tidy((number(look('stroke-width')) ?? 4) * 3)} ${tidy((number(look('stroke-width')) ?? 4) * 2.5)}` : null }), options: [['no', 'No'], ['yes', 'Yes']] }),
      ),
      (kind === 'star' || kind === 'polygon') &&
        row(num('Points', { ...options('data-points'), min: 3, max: 60, digits: 0, step: 0.1 }), kind === 'star' && num('Depth', { ...options('data-depth'), min: 0.05, max: 0.95, digits: 2, step: 0.01 })),
    );
  }
  const round = () => look('border-top-left-radius');
  return section(
    title,
    row(
      colour('Fill', { read: () => editor.animated(first(), 'background-color') ?? (look('background-image') === 'none' ? look('background-color') : null), write: paint, none: 'No fill', key: 'background-color' }),
      num('Corners', { read: () => (round().endsWith('%') ? null : now('border-radius', number(round()))), write: (value) => set('border-radius', `${value}px`), min: 0, key: 'border-radius', title: 'How round the corners are', empty: 'Round' }),
      shadow('box-shadow'),
    ),
    note(() => (look('background-image') !== 'none' && look('background-image') ? 'It has a gradient or a picture as its fill. Another fill takes its place.' : null)),
    row(
      colour('Edge', { read: () => (number(look('border-top-width')) ? look('border-top-color') : null), write: (value) => editor.style({ border: value ? `${number(look('border-top-width')) || 4}px solid ${value}` : null, 'box-sizing': value ? 'border-box' : null }, { merge: 'edge' }), none: 'No edge' }),
      num('Width', { read: () => number(look('border-top-width')) ?? 0, write: (value) => editor.style({ border: value ? `${value}px solid ${hexOf(readColour(look('border-top-color')) ?? [255, 255, 255])}` : null, 'box-sizing': value ? 'border-box' : null }, { merge: 'edge' }), min: 0, title: 'How thick the edge is' }),
    ),
  );
}

/** Another number of points, or a deeper star. */
function reform(attributes) {
  const { width, height } = box() ?? {};
  if (!width) return;
  const node = one();
  const changed = parse(state.doc.text);
  for (const [name, value] of Object.entries(attributes)) {
    const twin = changed.nodes[node.index];
    twin.attrs = [...twin.attrs.filter((attr) => attr.name !== name), { name, value }];
  }
  const drawn = change.reshape(changed.nodes[node.index], width, height);
  editor.edit([...setAttributes(state.doc, node, attributes), ...(drawn ? change.reshapeEdits(state.doc, node, drawn) : [])], { merge: 'form' });
}

/* Pictures, video and sound */

/** Another file in the same place. */
function replace(kinds, attribute, folder) {
  return button('Replace…', (event) => {
    const files = filesOf(...kinds).filter(({ path }) => !isRender(path) && !path.startsWith('review/') && (!folder || path.startsWith(folder)));
    menu(event.currentTarget, [
      ...files.map(({ path }) => ({ label: nameOf(path), on: get(one(), attribute) === path, act: () => editor.edit(setAttributes(state.doc, one(), { [attribute]: path })) })),
      files.length > 0 && null,
      {
        label: 'Choose a file…',
        act: async () => {
          const paths = await invoke('pick_files');
          const [file] = paths.length ? await invoke('import_files', { paths: paths.slice(0, 1) }) : [];
          if (!file) return;
          if (!kinds.includes(file.kind)) return toast(`${nameOf(file.path)} is in the project now, but it can’t take the place of this one.`);
          editor.edit(setAttributes(state.doc, one(), { [attribute]: file.path }));
        },
      },
    ].filter((item) => item !== false));
  });
}

const fileLine = (attribute, ...actions) => {
  const name = make('span', { className: 'path' });
  live.push(() => {
    const path = get(one(), attribute) ?? '';
    name.textContent = nameOf(path) || 'No file';
    name.title = path;
  });
  return make('div', { className: 'file' }, name, ...actions.filter(Boolean));
};

function picture(single, kind) {
  return section(
    KINDS[kind],
    single && fileLine('src', replace([kind], 'src')),
    row(
      choice('Fit', { read: () => look('object-fit') || 'fill', write: (value) => editor.style({ 'object-fit': value }), options: [['cover', 'Fill the box'], ['contain', 'Show all of it'], ['fill', 'Stretch']] }),
      num('Corners', { read: () => number(look('border-top-left-radius')) ?? 0, write: (value) => set('border-radius', `${value}px`), min: 0, title: 'How round the corners are' }),
    ),
    shadow('box-shadow'),
  );
}

/** A number that is written as an attribute, and left out when it is the usual one. */
const attribute = (name, usual) => ({
  read: () => number(get(one(), name)) ?? usual,
  write: (value) => editor.attribute({ [name]: value === usual ? null : String(value) }, { merge: name }),
});

function sound() {
  const volume = attribute('data-volume', 1);
  const single = state.selected.length === 1;
  const kind = kindOf(state.doc, one());
  return section(
    'Sound',
    single && kind === 'audio' && fileLine('src', replace(['audio'], 'src')),
    row(num('Volume', { read: () => volume.read() * 100, write: (value) => volume.write(tidy(value / 100, 3)), min: 0, max: 400, unit: '%', digits: 0 }), check('Mute', { read: () => has(one(), 'muted'), write: (on) => editor.attribute({ muted: on ? '' : null }) })),
    row(num('Fade in', { ...attribute('data-fade-in', 0), min: 0, step: 0.05, digits: 2, unit: 's' }), num('Fade out', { ...attribute('data-fade-out', 0), min: 0, step: 0.05, digits: 2, unit: 's' })),
    row(
      num('Speed', { read: () => change.rateOf(one()) * 100, write: (value) => editor.attribute({ 'data-playback-rate': value === 100 ? null : String(tidy(value / 100, 3)) }, { merge: 'speed' }), min: 10, max: 1000, unit: '%', digits: 0 }),
      num('From', { read: () => change.playsFrom(one()), write: (value) => editor.attribute((node) => ({ [has(node, 'data-playback-start') ? 'data-playback-start' : 'data-media-start']: value ? String(value) : null }), { merge: 'from' }), min: 0, step: 0.05, digits: 2, unit: 's', title: 'Where in the file it begins' }),
    ),
    single && check('Start again at the end', { read: () => has(one(), 'loop'), write: (on) => editor.attribute({ loop: on ? '' : null }) }),
    note(() => (volume.read() > 1 ? 'Louder than the file itself. You hear that in the render, but not here.' : null)),
  );
}

/* Time */

function timing() {
  const layer = () => editor.layerAt(first());
  if (!layer()) return null; // part of a layer, which has no time of its own
  if (!layer().timed) {
    return section(
      'Time',
      make('p', { className: 'note' }, 'Shows from start to end.'),
      button('Give it a time of its own', () => {
        const start = change.time(state.time);
        editor.edit(setAttributes(state.doc, one(), { 'data-start': start, 'data-duration': change.time(Math.max(state.comp.duration - start, editor.frameLength())) }));
      }),
    );
  }
  const follows = () => /^\s*[a-z_]/i.test(get(one(), 'data-start') ?? '');
  return section(
    'Time',
    row(
      num('Start', { read: () => layer()?.start ?? null, write: (value) => editor.edit(change.moveInTime(state.doc, layer(), value), { merge: 'start' }), min: 0, step: 0.05, digits: 3, unit: 's' }),
      num('Length', { read: () => layer()?.duration ?? null, write: (value) => editor.edit(change.trimEnd(state.doc, layer(), layer().start + value), { merge: 'length' }), min: 0.01, step: 0.05, digits: 3, unit: 's' }),
    ),
    note(() => (follows() ? `Starts after another layer: ${get(one(), 'data-start')}` : null)),
  );
}

/* Arriving and leaving */

function motion(single) {
  const isText = state.selected.every((index) => kindOf(state.doc, editor.node(index)) === 'text');
  const canDraw = state.selected.every((index) => editor.node(index).tag === 'svg');
  return section('Motion', way(false, { isText, canDraw, single }), way(true, { isText, canDraw, single }));
}

function way(leaving, { isText, canDraw, single }) {
  const name = leaving ? 'data-out' : 'data-in';
  const preset = () => {
    const found = readPreset(get(one(), name), leaving);
    return found?.problem && !found.duration ? null : found;
  };
  const write = (changes, options) => editor.attribute((node) => ({ [name]: change.changePreset(node, leaving, changes) }), options);
  const names = Object.entries(PRESETS).filter(([id]) => (id !== 'draw' || canDraw) && (id !== 'type' || isText)).map(([id, { label }]) => [id, label]);
  const picked = preset();
  const lines = [
    row(
      choice(leaving ? 'Out' : 'In', {
        read: () => preset()?.name ?? 'none',
        write: (value) => {
          write({ name: value });
          if (single && value !== 'none') show(leaving);
        },
        options: [['none', 'None'], ...names],
        wide: true,
      }),
      single && picked && iconButton('play', leaving ? 'See how it leaves' : 'See how it arrives', () => show(leaving)),
    ),
  ];
  if (picked) {
    lines.push(
      row(
        num('Takes', { read: () => preset()?.duration ?? null, write: (duration) => write({ duration }, { merge: `${name}-takes` }), min: 0, step: 0.02, digits: 2, unit: 's' }),
        num(leaving ? 'Before end' : 'Waits', { read: () => preset()?.delay ?? null, write: (delay) => write({ delay }, { merge: `${name}-waits` }), min: 0, step: 0.02, digits: 2, unit: 's', title: leaving ? 'How long before the end it is gone' : 'How long it waits first' }),
      ),
      row(choice('Pace', { read: () => easeName(preset()?.ease), write: (ease) => write({ ease }), options: paces(preset()?.ease), wide: true })),
    );
    const between = num('Between', { read: () => preset()?.gap ?? null, write: (gap) => write({ gap }, { merge: `${name}-gap` }), min: 0, step: 0.005, digits: 3, unit: 's', title: 'Time between one piece and the next' });
    const pieces = choice('By', { read: () => preset()?.by ?? 'all', write: (by) => write({ by: by === 'all' ? null : by }), options: [['all', 'All at once'], ...PIECES.map((piece) => [piece, `${piece[0].toUpperCase()}${piece.slice(1)}s`])] });
    if (isText) lines.push(row(pieces, picked.by && between));
  }
  return make('div', { className: 'way' }, ...lines);
}

/** The name in our list for an ease, whatever it is called in the file. */
const easeName = (ease) => EASES.find(([name]) => easing(name) === easing(ease ?? ''))?.[0] ?? ease ?? 'ease-in-out';
const paces = (ease) => (EASES.some(([name]) => name === easeName(ease)) ? EASES : [...EASES, [ease, ease]]);

/** Plays the moment that something arrives or leaves. */
function show(leaving) {
  const layer = editor.layerOf(first());
  if (!layer) return;
  const pieces = change.wordsOf(state.doc, one());
  const { in: arriving, out: goes } = change.ramps(one(), pieces);
  const end = layer.start + layer.duration;
  if (leaving) editor.glance(Math.max(end - goes - 0.4, layer.start), Math.min(end + 0.15, state.comp.duration));
  else editor.glance(layer.start, Math.min(layer.start + arriving + 0.5, end));
}

/* Keyframes */

function keyframe() {
  const key = () => {
    const [chosen] = state.keys;
    return chosen && editor.trackOf(chosen.index, chosen.property)?.keys.find((each) => Math.abs(each.time - chosen.time) < 0.0015);
  };
  const [chosen] = state.keys;
  const several = state.keys.length > 1;
  const isColour = Boolean(readColour(key()?.value ?? ''));
  const start = () => editor.layerOf(chosen.index)?.start ?? 0;
  return section(
    several ? `${state.keys.length} keyframes` : `Keyframe: ${labelOf(chosen.property)}`,
    !several &&
      row(
        num('At', { read: () => (key() ? start() + key().time : null), write: (value) => editor.changeKeys((each) => ({ ...each, time: Math.max(value - start(), 0) }), { merge: 'key-time' }), min: 0, step: 0.02, digits: 3, unit: 's' }),
        isColour
          ? colour('Value', { read: () => key()?.value, write: (value) => editor.changeKeys((each) => ({ ...each, value }), { merge: 'key-value' }) })
          : words('Value', { read: () => key()?.value, write: (value) => value.trim() && editor.changeKeys((each) => ({ ...each, value: value.trim() })) }),
      ),
    row(choice('Pace', { read: () => easeName(key()?.ease ?? 'ease-in-out'), write: (ease) => editor.changeKeys((each) => ({ ...each, ease: ease === 'ease-in-out' ? null : ease })), options: paces(key()?.ease ?? 'ease-in-out'), wide: true })),
    make('p', { className: 'note' }, 'The pace says how it gets here from the keyframe before.'),
  );
}

/** What can be given keyframes, next to the diamonds that are there already. */
function more() {
  const kind = kindOf(state.doc, one());
  const boxed = kind !== 'text' && one().tag !== 'svg';
  const list = [
    ['Position', ['x', 'y']],
    ['Scale', ['scale']],
    ['Rotation', ['rotate']],
    ['Opacity', ['opacity']],
    ['Blur', ['blur']],
    kind === 'text' && ['Text colour', ['color']],
    kind === 'text' && ['Letter spacing', ['letter-spacing']],
    (kind === 'shape' || kind === 'group') && boxed && ['Fill', ['background-color']],
    boxed && ['Width', ['width']],
    boxed && ['Height', ['height']],
  ].filter(Boolean);
  const add = (event) =>
    menu(
      event.currentTarget,
      list.map(([label, properties]) => ({
        label,
        on: properties.some((property) => editor.trackOf(first(), property)),
        act: () => {
          showKeys(first());
          editor.setKeys(first(), Object.fromEntries(properties.map((property) => [property, editor.animated(first(), property) ?? resting(property)])));
        },
      })),
    );
  return section(null, button('Add keyframes…', add), make('p', { className: 'note' }, 'Move the playhead and change the value to add the next one.'));
}

/* Precomps, three.js and Blender */

/** The fields for the values a precomp or a scene lets people change. */
function settings(attributeName) {
  const holder = make('div', { className: 'settings' });
  const index = first();
  const given = () => {
    try {
      return JSON.parse(get(editor.node(index), attributeName) ?? '{}') ?? {};
    } catch {
      return {};
    }
  };
  const field = (setting) => {
    const { id, label, type, value: usual, options } = setting;
    const title = label ?? labelOf(id.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase());
    const read = () => given()[id] ?? usual;
    const write = (value) => {
      const next = { ...given(), [id]: value };
      if (value === usual) delete next[id];
      editor.edit(setAttributes(state.doc, editor.node(index), { [attributeName]: Object.keys(next).length ? JSON.stringify(next) : null }), { merge: id });
    };
    if (Array.isArray(options)) return choice(title, { read: () => String(read()), write, options: options.map((option) => (typeof option === 'object' ? [String(option.value), option.label ?? option.value] : [String(option), String(option)])), wide: true });
    if (typeof usual === 'boolean') return check(title, { read: () => Boolean(read()), write });
    if (typeof usual === 'number') {
      const digits = Number.isInteger(usual) && Math.abs(usual) >= 10 ? 0 : 3;
      return num(title, { read: () => Number(read()), write, min: setting.min ?? -Infinity, max: setting.max ?? Infinity, step: setting.step ?? (digits ? 0.01 : 1), digits });
    }
    if (type === 'color' || readColour(String(usual))) return colour(title, { read: () => String(read()), write });
    return words(title, { read: () => String(read()), write });
  };
  let teller = null; // the page that told which ones there are
  let known = '';
  live.push(async () => {
    if (page.doc !== state.doc || page.frame === teller) return;
    teller = page.frame;
    const list = (await page.call('settings', index).catch(() => null)) ?? [];
    if (first() !== index || !holder.isConnected || JSON.stringify(list) === known) return;
    known = JSON.stringify(list);
    holder.replaceChildren(...list.map(field));
    update();
  });
  return holder;
}

const precomp = () =>
  section(
    'Precomp',
    fileLine('data-composition-src', button('Open', () => editor.enterPrecomp(first())), replace(['composition'], 'data-composition-src', 'compositions/')),
    settings('data-variable-values'),
    row(num('From', { read: () => change.playsFrom(one()), write: (value) => editor.attribute({ 'data-media-start': value ? String(value) : null }, { merge: 'from' }), min: 0, step: 0.05, digits: 2, unit: 's', title: 'Where in the precomp it begins' }), num('Speed', { read: () => change.rateOf(one()) * 100, write: (value) => editor.attribute({ 'data-playback-rate': value === 100 ? null : String(tidy(value / 100, 3)) }, { merge: 'speed' }), min: 10, max: 1000, unit: '%', digits: 0 })),
  );

const three = () =>
  section(
    'three.js scene',
    fileLine('data-three', button(say`Show in Finder`, () => invoke('reveal_file', { path: get(one(), 'data-three') }).catch(toast))),
    settings('data-params'),
    button('Ask an AI agent to change it…', () => editor.copyForAgent(`Please change the three.js scene in ${get(one(), 'data-three')}. `)),
  );

/** How far Blender is with the frames of each file: { done, total }. */
const baking = new Map();
window.__TAURI__.event.listen('blender-progress', ({ payload }) => {
  baking.set(payload.path, payload);
  update();
});

function blender() {
  const path = get(one(), 'data-blender');
  let about = null;
  const load = async () => {
    about = await invoke('blender_scene', { path }).catch((error) => ({ problem: error }));
    update();
  };
  void load();
  const busy = () => baking.has(path) || about?.busy;
  const go = make('button', { type: 'button', className: 'main' });
  go.onclick = async () => {
    if (busy()) return invoke('stop_blender');
    baking.set(path, { done: 0, total: 0 });
    update();
    try {
      await invoke('render_blender', { path });
    } catch (error) {
      toast(error);
    }
    baking.delete(path);
    await load();
  };
  live.push(() => {
    go.textContent = busy() ? 'Stop' : about?.frames ? 'Render again' : 'Render frames';
    go.disabled = about?.installed === false;
  });
  const bar = make('div', { className: 'progress' }, make('i'));
  live.push(() => {
    const { done = 0, total = 0 } = baking.get(path) ?? {};
    bar.hidden = !busy();
    bar.firstChild.style.width = `${total ? (done / total) * 100 : 3}%`;
  });
  return section(
    'Blender scene',
    fileLine('data-blender', button('Open in Blender', () => invoke('open_file', { path }).catch(toast))),
    note(() => {
      if (!about) return 'Looking at the scene…';
      if (about.problem) return about.problem;
      if (about.installed === false) return say`Blender isn’t on this Mac. Install it to render this scene.`;
      const { done, total } = baking.get(path) ?? {};
      if (busy()) return total ? `Frame ${done} of ${total}` : 'Blender is starting…';
      if (!about.frames) return 'It has no rendered frames yet, so there is nothing to show.';
      const { count, fps, width, height } = about.frames;
      return `${count} frames, ${width}×${height}, ${tidy(fps, 2)} fps.${about.changed ? ' The scene has changed since then.' : ''}`;
    }),
    bar,
    go,
  );
}

/* The composition itself */

function aboutComposition() {
  const { comp } = state;
  const root = () => state.comp.root;
  const ground = () => stage.groundOf();
  const sizes = SIZES.map(({ label, width, height }) => [`${width}x${height}`, label]);
  const resize = (width, height) => {
    // A size that is written in its style as well has to follow.
    const style = styleOf(root());
    const styles = { ...(style.width ? { width: `${width}px` } : {}), ...(style.height ? { height: `${height}px` } : {}) };
    const written = Object.keys(styles).length ? { style: changeStyle(get(root(), 'style'), styles) } : {};
    editor.edit(setAttributes(state.doc, root(), { 'data-width': String(width), 'data-height': String(height), ...written }), { merge: 'size' });
  };
  return [
    make('section', { className: 'head' }, make('h2', {}, state.path === editor.projectMain() ? 'Main composition' : 'Composition'), make('p', { className: 'note' }, state.path)),
    section(
      'Picture',
      choice('Format', { read: () => (sizes.some(([size]) => size === `${state.comp.width}x${state.comp.height}`) ? `${state.comp.width}x${state.comp.height}` : 'own'), write: (value) => value !== 'own' && resize(...value.split('x').map(Number)), options: [...sizes, ['own', 'Another size']], wide: true }),
      row(num('W', { read: () => state.comp.width, write: (value) => resize(value, state.comp.height), min: 16, max: 8192, digits: 0, title: 'Width' }), num('H', { read: () => state.comp.height, write: (value) => resize(state.comp.width, value), min: 16, max: 8192, digits: 0, title: 'Height' })),
      row(
        colour('Ground', { read: () => ground()?.look['background-color'], write: (value) => editor.edit(setStyles(state.doc, root(), ground()?.look['background-image'] !== 'none' || 'background' in styleOf(root()) ? { background: value ?? 'none' } : { 'background-color': value ?? 'transparent' }), { merge: 'ground' }), none: 'No colour', wide: true }),
      ),
    ),
    section(
      'Time',
      row(num('Length', { read: () => state.comp.duration, write: (value) => editor.setLength(value), min: 0.05, step: 0.1, digits: 3, unit: 's' }), choice('Rate', { read: () => String(state.comp.fps), write: (value) => editor.edit(setAttributes(state.doc, root(), { 'data-fps': value })), options: RATES.map((rate) => [String(rate), `${rate} fps`]) })),
    ),
    comp.scripted && section('Scripts', make('p', { className: 'note' }, 'This composition has scripts of its own. What they move or make can’t be changed here. Ask your AI agent for that.')),
    section(
      'With an AI agent',
      make('p', { className: 'note' }, 'The agent works in the same folder. What it changes shows up here right away, and you can undo it.'),
      button('Copy message for AI agent', () => editor.copyForAgent(`Please work on ${state.path}. `)),
    ),
    make(
      'section',
      { className: 'keys' },
      make('h3', {}, 'Keys'),
      make(
        'dl',
        {},
        ...[
          ['Space', 'Play or pause'],
          ['← →', 'One frame, with ⇧ ten'],
          ['T', 'Text'],
          ['R O L', 'Rectangle, ellipse, line'],
          ['C', 'Comment on a spot'],
          ['S', 'Split at the playhead'],
          ['⇧⌘C', 'Make a precomp'],
          ['[ ]', 'Start or end here, with ⌥ trim'],
          ['J K', 'Keyframe before, or after'],
        ].map(([keys, what]) => make('div', {}, make('dt', {}, ...keys.split(' ').map((key) => make('kbd', {}, keyNames(key)))), make('dd', {}, keyNames(what)))),
      ),
    ),
  ];
}

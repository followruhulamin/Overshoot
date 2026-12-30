// The hands of the editor inside the page. The page runs scripts that Overshoot did not write, so
// it lives in a frame of its own and can't reach the app. The editor asks for things by message.

const page = window.__overshoot;
const find = (index) => document.querySelector(`[data-os="${index}"]`);
const indexOf = (element) => Number(element.getAttribute('data-os'));

// Pages may switch the mouse off for some layers. In the editor everything can be clicked.
document.head.append(Object.assign(document.createElement('style'), { textContent: '* { pointer-events: auto !important; } [contenteditable] { outline: none; user-select: text; -webkit-user-select: text; cursor: text; }' }));

/* What is where */

/** The turned and stretched shape of an element, without where it is. */
function matrixOf(element) {
  let matrix = new DOMMatrix();
  for (let one = element; one && one !== document.documentElement; one = one.parentElement) {
    const look = getComputedStyle(one);
    const own = new DOMMatrix();
    if (look.rotate && look.rotate !== 'none') own.rotateSelf(...angle(look.rotate));
    if (look.scale && look.scale !== 'none') {
      const [x, y = x] = look.scale.split(' ').map(Number);
      own.scaleSelf(x, y);
    }
    if (look.transform && look.transform !== 'none') own.multiplySelf(new DOMMatrix(look.transform));
    matrix = own.multiply(matrix);
  }
  return matrix;
}

/** "30deg", or "x 30deg" for a turn into the page. */
function angle(text) {
  const parts = text.split(' ');
  const degrees = Number.parseFloat(parts.at(-1));
  if (parts.length === 1) return [degrees];
  const axis = parts.length === 2 ? { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[parts[0]] : parts.slice(0, 3).map(Number);
  return [axis[0] * degrees, axis[1] * degrees, axis[2] * degrees];
}

/** The four corners of an element on the page, clockwise from its top left. */
function cornersOf(element) {
  const box = element.getBoundingClientRect();
  const upright = [[box.left, box.top], [box.right, box.top], [box.right, box.bottom], [box.left, box.bottom]];
  const [w, h] = [element.offsetWidth, element.offsetHeight];
  if (w === undefined && element.localName !== 'svg') return upright;
  const matrix = matrixOf(element);
  if (!matrix.is2D || (!matrix.b && !matrix.c)) return upright;
  const size = w === undefined ? { w: element.clientWidth, h: element.clientHeight } : { w, h };
  // However it is turned, the middle of the element is the middle of the box around it.
  const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
    const [dx, dy] = [(x * size.w) / 2, (y * size.h) / 2];
    return [middle.x + matrix.a * dx + matrix.c * dy, middle.y + matrix.b * dx + matrix.d * dy];
  });
}

const LOOK = 'color background-color background-image font-family font-size font-weight font-style line-height letter-spacing text-align text-transform text-decoration-line opacity border-top-left-radius border-top-width border-top-color border-top-style fill stroke stroke-width width height object-fit mix-blend-mode position display left top translate rotate scale white-space box-shadow text-shadow filter padding-top padding-left z-index'.split(' ');

/** What a stylesheet or the element itself asks for: "auto" when nobody does. */
const asked = (element, name) => element.computedStyleMap?.().get(name)?.toString() ?? 'auto';
const isPlaced = (look) => look.position === 'absolute' || look.position === 'fixed';

/** Where an element is when nothing moves: upright, with its scale, in pixels of the composition. */
function restOf(element) {
  const [a, b, c, d] = cornersOf(element);
  const [w, h] = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1])];
  const [x, y] = [(a[0] + c[0]) / 2 - w / 2, (a[1] + c[1]) / 2 - h / 2];
  return { x, y, width: w, height: h, turn: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI };
}

function measure(index) {
  const element = find(index);
  if (!element) return null;
  const box = element.getBoundingClientRect();
  const { rest, look, own } = page.atRest(element, () => {
    const now = getComputedStyle(element);
    return { rest: restOf(element), look: Object.fromEntries(LOOK.map((name) => [name, now.getPropertyValue(name)])), own: [Number.parseFloat(now.width), Number.parseFloat(now.height)] };
  });
  const [width, height] = [element.offsetWidth ?? (element.clientWidth || box.width), element.offsetHeight ?? (element.clientHeight || box.height)];
  return {
    index,
    corners: cornersOf(element),
    rest,
    width,
    height,
    /** Edges and air around the content that its own `width` and `height` leave out. */
    extra: [width - own[0] || 0, height - own[1] || 0].map((value) => (value > 0.5 ? value : 0)),
    /** False when the size follows from what is in it. */
    sized: { width: asked(element, 'width') !== 'auto', height: asked(element, 'height') !== 'auto' },
    placed: isPlaced(look),
    shown: !element.closest('[data-os-off]'),
    look,
  };
}

/** False for a layer that only holds others: a click there is meant for what is behind it. */
function canBeSeen(element) {
  if (element.closest('[data-os-off]')) return false;
  for (let one = element; one; one = one.parentElement) if (Number(getComputedStyle(one).opacity) < 0.02) return false;
  if (element.matches('img, video, canvas, svg, svg *, iframe, input, [data-composition-src], [data-three], [data-blender]')) return true;
  if ([...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim())) return true;
  if (element.querySelector(':scope > .os-word')) return true;
  const look = getComputedStyle(element);
  const clear = (colour) => colour === 'transparent' || /^rgba\(.*,\s*0\)$|\/\s*0%?\)$/.test(colour);
  return !clear(look.backgroundColor) || look.backgroundImage !== 'none' || Number.parseFloat(look.borderTopWidth) > 0 || look.boxShadow !== 'none' || (look.backdropFilter ?? 'none') !== 'none';
}

/** The elements under a point, from the deepest one out to the layer, by number. Locked layers let
    the click through to what is behind them. */
function hit(x, y) {
  for (const element of document.elementsFromPoint(x, y)) {
    if (element === page.root || !page.root.contains(element) || element.closest('[data-locked]') || !canBeSeen(element)) continue;
    const chain = [];
    for (let one = element; one && one !== page.root; one = one.parentElement) if (one.hasAttribute('data-os')) chain.push(indexOf(one));
    if (chain.length) return chain;
  }
  return [];
}

/** What is at a point, in words, so an agent can find it in the files. Looks into precomps too. */
function describe(x, y, inside = window) {
  const { __overshoot: here, document: paper } = inside;
  const element = paper.elementsFromPoint(x, y).find((one) => one !== here.root && here.root.contains(one) && !one.closest('[data-os-off]') && (inside !== window || canBeSeen(one)));
  if (!element) return null;
  const deeper = element.closest('[data-composition-src]')?.querySelector(':scope > iframe');
  if (deeper?.contentWindow.__overshoot) {
    const box = deeper.getBoundingClientRect();
    const size = box.width / deeper.offsetWidth || 1;
    const found = describe((x - box.left) / size, (y - box.top) / size, deeper.contentWindow);
    if (found) return found;
  }
  const own = element.closest('[data-os]') ?? element.closest('.os-word')?.parentElement ?? element;
  const words = own.textContent.replace(/\s+/g, ' ').trim();
  return {
    file: decodeURIComponent(inside.location.pathname.slice(1)),
    index: inside === window && own.hasAttribute('data-os') ? indexOf(own) : null,
    tag: own.localName,
    id: own.id || null,
    classes: [...own.classList].filter((name) => !name.startsWith('os-') && name !== 'clip'),
    words: words.length > 80 ? `${words.slice(0, 80)}…` : words,
  };
}

/* Changing the page to match the file */

/** Attributes that decide what is loaded inside an element. */
const LOADS = ['data-composition-src', 'data-variable-values', 'data-three', 'data-blender'];

async function patch(changes) {
  page.release();
  const fresh = [];
  for (const change of changes) {
    if ('gone' in change) leave(change);
    else if ('html' in change) fresh.push(...arrive(change));
    else fresh.push(...alter(change));
  }
  await Promise.all(fresh.map((element) => page.adopt(element)));
  await page.wake(); // a layer that was hidden may show now
  page.build();
  await page.pause();
}

/** The file knows no capitals in names, but a drawing does: `viewBox`. */
const CAPITALS = Object.fromEntries('viewBox preserveAspectRatio pathLength gradientUnits gradientTransform spreadMethod clipPathUnits maskUnits patternUnits patternTransform stdDeviation baseFrequency numOctaves startOffset textLength'.split(' ').map((name) => [name.toLowerCase(), name]));
const nameIn = (element, name) => (element instanceof SVGElement ? (CAPITALS[name] ?? name) : name);

/** @returns the element when something in it has to be loaded again */
function alter({ index, attrs = {}, inner }) {
  const element = find(index);
  if (!element) return [];
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null) element.removeAttribute(nameIn(element, name));
    else element.setAttribute(nameIn(element, name), value);
  }
  if ('data-params' in attrs) retune(element, attrs['data-params']);
  if (inner !== undefined) {
    if (element.localName === 'style') element.textContent = inner;
    else element.innerHTML = inner;
    return [element];
  }
  if (LOADS.some((name) => name in attrs)) {
    element.replaceChildren();
    return [element];
  }
  return element.matches('video, audio') && 'src' in attrs ? [element] : [];
}

/** Every element after a place gets a new number, because the file counts on without a gap. */
function renumber(from, by) {
  for (const element of document.querySelectorAll('[data-os]')) {
    const index = indexOf(element);
    if (index >= from) element.setAttribute('data-os', index + by);
  }
}

function leave({ at, gone }) {
  for (const element of document.querySelectorAll('[data-os]')) {
    const index = indexOf(element);
    if (index >= at && index < at + gone) element.remove();
  }
  renumber(at + gone, -gone);
}

function arrive({ at, come, html, parent, before }) {
  renumber(at, come);
  const inside = find(parent);
  if (!inside) return [];
  const range = document.createRange();
  range.selectNodeContents(inside);
  const content = range.createContextualFragment(html);
  const added = [...content.children];
  const next = before === null ? null : find(before);
  inside.insertBefore(content, next?.parentNode === inside ? next : null);
  return added;
}

/** A scene that reads its settings while it draws follows at once. One that reads them only at the
    start is made again, a moment after the last change. */
const retuning = new Map();
function retune(element, text) {
  const scene = page.sceneOf(element);
  if (!scene) return;
  try {
    Object.assign(scene.params, scene.usual, JSON.parse(text || '{}'));
  } catch {
    return;
  }
  clearTimeout(retuning.get(element));
  const again = async () => {
    retuning.delete(element);
    const old = [...element.children]; // stays until the new picture is there
    await page.adopt(element);
    if (!page.playing) {
      page.build();
      await page.pause();
    }
    for (const canvas of old) {
      canvas.remove();
      canvas.getContext?.('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
  retuning.set(element, setTimeout(again, 500));
}

/* Moving, turning and sizing by hand */

/** A point of an element on the page: [0, 0] is its middle, [-1, -1] its top left corner. */
function pointOf(element, [x, y]) {
  const [a, b, c, d] = cornersOf(element);
  const along = (one) => (a[one] + c[one]) / 2 + (x * (b[one] - a[one])) / 2 + (y * (d[one] - a[one])) / 2;
  return [along(0), along(1)];
}

const tidy = (value) => Math.round(value * 10) / 10;

/** What to change for an element that is held at its far side, so that from now on the near side
    decides where it is. When both sides hold it, they also decide its size. */
function held(element, near, far, size, length) {
  if (asked(element, far) === 'auto') return {};
  if (asked(element, near) === 'auto') return { [far]: 'auto' };
  return asked(element, size) === 'auto' ? { [far]: 'auto', [size]: `${tidy(length)}px` } : {};
}

/** Moves an element this far over the page, and tells which styles did it. */
function shift(element, dx, dy) {
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return {};
  const around = element.parentElement ? matrixOf(element.parentElement) : new DOMMatrix();
  const size = around.a * around.d - around.b * around.c || 1;
  const [x, y] = [(around.d * dx - around.c * dy) / size, (around.a * dy - around.b * dx) / size];
  const look = getComputedStyle(element);
  const styles = {};
  if (isPlaced(look) && !element.closest('svg')?.contains(element.parentElement)) {
    // A side that stays where it is needs nothing in the file.
    const move = (near, far, size, length, by) => Math.abs(by) >= 0.05 && Object.assign(styles, held(element, near, far, size, length), { [near]: `${tidy(Number.parseFloat(look[near]) + by)}px` });
    move('left', 'right', 'width', element.offsetWidth ?? element.clientWidth, x);
    move('top', 'bottom', 'height', element.offsetHeight ?? element.clientHeight, y);
  } else {
    const [left, top = '0px'] = look.translate === 'none' ? ['0px'] : look.translate.split(/ (?![^(]*\))/);
    const add = (value, by) => (/^-?[\d.]+px$/.test(value) ? `${tidy(Number.parseFloat(value) + by)}px` : `calc(${value} + ${tidy(by)}px)`);
    styles.translate = `${add(left, x)} ${add(top, y)}`;
  }
  for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value);
  return styles;
}

/**
 * Tries out a change of one or more elements. Each starts from the `style` it had, gets the new
 * `styles`, and moves `by` so many pixels while the point `keep` of it stays where it was. `shape`
 * is there for a drawing that is made again in its new size.
 *
 * @returns { styles: what to write in the file for each, boxes: how they measure now }
 */
async function arrange(list) {
  page.release();
  const styles = list.map(({ index, style, styles = {}, attrs = {}, by = [0, 0], keep = [0, 0], shape }) => {
    const element = find(index);
    if (!element) return {};
    if (style === null) element.removeAttribute('style');
    else element.setAttribute('style', style);
    for (const [name, value] of Object.entries(attrs)) {
      if (value === null) element.removeAttribute(name);
      else element.setAttribute(name, value);
    }
    if (shape) {
      element.setAttribute('viewBox', shape.viewBox);
      element.querySelector('path')?.setAttribute('d', shape.d);
    }
    const before = pointOf(element, keep);
    for (const [name, value] of Object.entries(styles)) {
      if (value === null) element.style.removeProperty(name);
      else element.style.setProperty(name, value);
    }
    const after = pointOf(element, keep);
    return { ...styles, ...shift(element, before[0] + by[0] - after[0], before[1] + by[1] - after[1]) };
  });
  page.build();
  await page.pause();
  return { styles, boxes: list.map(({ index }) => measure(index)) };
}

/* Writing on the stage */

let writing = null;

async function write(index, x, y) {
  const element = find(index);
  if (!element) return false;
  page.release(); // a text that arrives word by word is in one piece again
  writing = element;
  element.contentEditable = 'true';
  element.spellcheck = false;
  page.build();
  void page.pause();
  window.focus();
  element.focus();
  const selection = getSelection();
  const spot = x === undefined ? null : document.caretRangeFromPoint?.(x, y);
  selection.removeAllRanges();
  if (spot && element.contains(spot.startContainer)) selection.addRange(spot);
  else selection.selectAllChildren(element);
  return true;
}

/** Ends the writing. The answer is the new HTML, with nothing in it that the browser made up. */
function finish() {
  if (!writing) return null;
  const element = writing;
  writing = null;
  element.removeAttribute('contenteditable');
  element.removeAttribute('spellcheck');
  element.blur();
  getSelection().removeAllRanges();
  const copy = element.cloneNode(true);
  for (const one of copy.querySelectorAll('*')) {
    one.removeAttribute('data-os');
    if (!one.getAttribute('class')) one.removeAttribute('class');
    if (!one.getAttribute('style')) one.removeAttribute('style');
  }
  for (const block of copy.querySelectorAll('div, p')) block.replaceWith(...(block.previousSibling ? [document.createElement('br')] : []), ...block.childNodes);
  for (const plain of copy.querySelectorAll('span:not([class]):not([style]):not([id])')) plain.replaceWith(...plain.childNodes);
  if (copy.lastChild?.nodeName === 'BR') copy.lastChild.remove();
  copy.normalize();
  page.build();
  void page.pause();
  return { index: indexOf(element), html: copy.innerHTML.replace(/<br>/g, '<br />').replace(/\u00a0|&nbsp;/g, ' '), empty: !copy.textContent.trim() };
}

/** Gives the selected words a look of their own. False when no words are selected. */
function dress(styles) {
  const selection = getSelection();
  if (!writing || !selection.rangeCount) return false;
  const range = selection.getRangeAt(0);
  if (range.collapsed || !writing.contains(range.commonAncestorContainer)) return false;
  // All of the text selected is the same as the text itself.
  if (range.toString().trim() === writing.textContent.trim()) return false;
  const inner = range.extractContents();
  for (const one of inner.querySelectorAll('[style]')) for (const name of Object.keys(styles)) one.style.removeProperty(name);
  const span = document.createElement('span');
  // As text, because a browser would write `#ff8800` as `rgb(255, 136, 0)`.
  span.setAttribute('style', Object.entries(styles).filter(([, value]) => value !== null).map(([name, value]) => `${name}: ${value}`).join('; '));
  span.append(inner);
  range.insertNode(span);
  selection.removeAllRanges();
  const again = document.createRange();
  again.selectNodeContents(span);
  selection.addRange(again);
  return true;
}

document.addEventListener('beforeinput', (event) => {
  if (!writing) return;
  if (event.inputType === 'insertParagraph') {
    event.preventDefault();
    document.execCommand('insertLineBreak');
  }
  if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') {
    event.preventDefault();
    const text = event.dataTransfer?.getData('text/plain') ?? '';
    document.execCommand('insertText', false, text);
  }
});
document.addEventListener('keydown', (key) => {
  if (!writing || key.isComposing) return;
  if (key.key === 'Escape' || (key.key === 'Enter' && (key.metaKey || key.ctrlKey))) {
    key.preventDefault();
    tell({ written: finish() });
  }
});
document.addEventListener('pointerdown', (event) => {
  if (writing && !writing.contains(event.target)) {
    event.preventDefault();
    tell({ written: finish() });
  }
});
document.addEventListener('input', () => writing && tell({ typing: measure(indexOf(writing)) }));
window.addEventListener('blur', () => writing && setTimeout(() => writing && !document.hasFocus() && tell({ left: true }), 0));

/* Talking to the editor */

const tell = (message) => window.parent.postMessage(message, '*');

/** The files that decide how long they are themselves. */
function lengths() {
  const found = {};
  for (const element of page.root.querySelectorAll('[data-os]')) {
    const length = page.naturalLength(element);
    if (length !== null) found[indexOf(element)] = length;
  }
  return found;
}

/** The values a three.js scene or a precomp lets people change. */
async function settings(index) {
  const element = find(index);
  if (!element) return null;
  if (element.hasAttribute('data-three')) {
    // A hidden scene is not there yet, but its file knows them.
    const usual = page.sceneOf(element)?.usual ?? (await import(page.address(element.getAttribute('data-three')).href).then((module) => module.params, () => null));
    return Object.entries(usual ?? {}).map(([id, value]) => ({ id, value }));
  }
  const inner = element.querySelector(':scope > iframe')?.contentDocument ?? (await fetch(page.address(element.getAttribute('data-composition-src') ?? '')).then(async (answer) => new DOMParser().parseFromString(await answer.text(), 'text/html'), () => null));
  const text = inner?.querySelector('[data-composition-variables]')?.getAttribute('data-composition-variables');
  try {
    return JSON.parse(text ?? '[]').map((one) => ({ ...one, value: one.default }));
  } catch {
    return [];
  }
}

const about = () => ({ width: page.width, height: page.height, fps: page.fps, duration: page.duration, lengths: lengths(), problems: page.problems() });

const calls = {
  about,
  patch: async (changes) => {
    await patch(changes);
    return about();
  },
  seek: (time) => page.pause(time),
  arrange,
  measure: (indexes) => indexes.map(measure),
  hit,
  describe,
  write,
  finish,
  dress,
  settings,
};

// While the video plays, only the newest moment matters. A page that can't keep up skips some.
let next = null;
let busy = false;
async function follow(time) {
  next = time;
  if (busy) return;
  busy = true;
  while (next !== null) {
    const time = next;
    next = null;
    // One frame that fails must not hold up all the others.
    try {
      await page.play(time);
    } catch (error) {
      console.error(error);
    }
  }
  busy = false;
}

window.addEventListener('message', async ({ source, data }) => {
  if (source !== window.parent || !data) return;
  if (typeof data.play === 'number') return follow(data.play);
  if (!Object.hasOwn(calls, data.call)) return;
  if (data.call === 'seek') next = null;
  try {
    tell({ answer: data.id, value: await calls[data.call](...(data.args ?? [])) });
  } catch (error) {
    tell({ answer: data.id, error: error?.message ?? String(error) });
  }
});
window.addEventListener('overshoot:problem', () => tell({ problems: page.problems() }));

page.ready.then(() => tell({ ready: about() }));

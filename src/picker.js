// Choosing a colour and choosing a font.

import { readColour } from './motion.js';
import { say, site } from './platform.js';
import { clamp, drag, invoke, make, popover, remember, remembered, perFrame } from './ui.js';

/* Colours, as hue (0 to 360), saturation, brightness and opacity (0 to 1) */

export function toHsv([r, g, b, a = 1]) {
  const [red, green, blue] = [r, g, b].map((value) => value / 255);
  const [most, least] = [Math.max(red, green, blue), Math.min(red, green, blue)];
  const range = most - least;
  let hue = 0;
  if (range) {
    if (most === red) hue = ((green - blue) / range) % 6;
    else if (most === green) hue = (blue - red) / range + 2;
    else hue = (red - green) / range + 4;
  }
  return { h: (hue * 60 + 360) % 360, s: most ? range / most : 0, v: most, a };
}

export function fromHsv({ h, s, v, a }) {
  const part = (n) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return [part(5), part(3), part(1), a];
}

/** `#ff5a36`, or `#ff5a3680` when it is half clear. */
export function hexOf([r, g, b, a = 1]) {
  const two = (value) => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0');
  return `#${two(r)}${two(g)}${two(b)}${a < 0.998 ? two(a * 255) : ''}`;
}

/**
 * @param value the colour now, as `#rrggbb` or `rgb(…)`
 * @param change called with every new colour while the hand moves
 * @param swatches colours to choose from
 * @param none adds a way to have no colour at all, and is what that is called
 */
export function pickColour(where, { value, change, swatches = [], none = null }) {
  const start = readColour(value ?? '') ?? [255, 255, 255, 1];
  let colour = toHsv(start);
  if (!colour.a) colour.a = 1;

  const square = make('div', { className: 'square' }, make('i'));
  const hue = make('div', { className: 'slider hue' }, make('i'));
  const alpha = make('div', { className: 'slider alpha' }, make('i'));
  const hex = make('input', { spellcheck: false, ariaLabel: 'Colour code' });
  const percent = make('input', { spellcheck: false, ariaLabel: 'Opacity of the colour' });

  const draw = () => {
    const [r, g, b] = fromHsv(colour);
    const solid = `rgb(${r} ${g} ${b})`;
    square.style.setProperty('--hue', `hsl(${colour.h} 100% 50%)`);
    Object.assign(square.firstChild.style, { left: `${colour.s * 100}%`, top: `${(1 - colour.v) * 100}%`, background: solid });
    hue.firstChild.style.left = `${(colour.h / 360) * 100}%`;
    alpha.style.setProperty('--colour', solid);
    alpha.firstChild.style.left = `${colour.a * 100}%`;
    if (document.activeElement !== hex) hex.value = hexOf([r, g, b]);
    if (document.activeElement !== percent) percent.value = `${Math.round(colour.a * 100)}%`;
  };
  const tell = perFrame(() => change(hexOf(fromHsv(colour))));
  const set = (next) => {
    colour = { ...colour, ...next };
    draw();
    tell();
  };
  const follow = (element, act) =>
    element.addEventListener('pointerdown', (down) => {
      const box = element.getBoundingClientRect();
      const move = ({ clientX, clientY }) => act(clamp((clientX - box.left) / box.width, 0, 1), clamp((clientY - box.top) / box.height, 0, 1));
      down.preventDefault();
      move(down);
      drag(down, { slip: 0, move, stop: () => tell.flush() });
    });
  follow(square, (x, y) => set({ s: x, v: 1 - y }));
  follow(hue, (x) => set({ h: Math.min(x * 360, 359.9) }));
  follow(alpha, (x) => set({ a: x }));
  const use = (text) => {
    const next = readColour(text);
    if (!next) return;
    const { h, s, v, a } = toHsv(next);
    // Grey has no hue of its own, so the slider stays where it was.
    set({ h: s && v ? h : colour.h, s, v, a: /^#?([\da-f]{3}|[\da-f]{6})$/i.test(text) ? colour.a : a });
  };
  const typed = () => use(hex.value.trim().replace(/^#?/, '#'));
  hex.addEventListener('input', () => /^#?([\da-f]{6}|[\da-f]{8})$/i.test(hex.value.trim()) && typed());
  hex.addEventListener('change', () => (typed(), draw()));
  percent.addEventListener('change', () => set({ a: clamp((Number.parseFloat(percent.value) || 0) / 100, 0, 1) }));
  for (const input of [hex, percent]) {
    input.onfocus = () => input.select();
    input.addEventListener('keydown', (key) => key.key === 'Enter' && input.blur());
  }

  const dots = [...new Set(swatches)].map((one) => {
    const button = make('button', { type: 'button', className: 'swatch', title: one, onclick: () => ((colour.a = 1), use(one)) });
    button.style.setProperty('--colour', one);
    return button;
  });
  const box = make(
    'div',
    { className: 'colours' },
    square,
    hue,
    alpha,
    make('div', { className: 'codes' }, hex, percent),
    dots.length > 0 && make('div', { className: 'swatches' }, ...dots),
  );
  let close = () => {};
  if (none) {
    box.append(
      make('button', { type: 'button', className: 'none', onclick: () => (change(null), close()) }, none),
    );
  }
  // Clicks in here leave the words that are selected on the stage alone.
  box.addEventListener('mousedown', (event) => event.target.localName !== 'input' && event.preventDefault());
  draw();
  close = popover(where, box, { side: 'left', onclose: () => (tell.flush(), value !== hexOf(fromHsv(colour)) && remember('colour', hexOf(fromHsv(colour)))) });
}

/* Fonts */

let fonts = null;
/** Looks again which fonts there are, and gets the ones of the project itself to show in the list. */
export function forgetFonts() {
  fonts = null;
  document.querySelector('link[data-fonts]')?.remove();
  const sheet = make('link', { rel: 'stylesheet', href: `${site('project')}/__overshoot/fonts.css?${Date.now()}` });
  sheet.dataset.fonts = '';
  document.head.append(sheet);
}
export const allFonts = () => (fonts ??= invoke('list_fonts').catch(() => []));

export const WEIGHTS = { 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' };

/** The first name in a list such as `"Helvetica Neue", Arial, sans-serif`. */
export const firstFont = (family) => /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(family ?? '').slice(1).find((name) => name !== undefined).trim();

/** @param choose called with the family that was picked: { name, weights, italic, own } */
export async function pickFont(where, { now, choose }) {
  const list = await allFonts();
  const search = make('input', { type: 'search', placeholder: 'Search fonts', spellcheck: false });
  const rows = make('div', { className: 'list' });
  let close = () => {};
  const recent = remembered('fonts', []);
  const item = (family) => {
    const button = make(
      'button',
      {
        type: 'button',
        className: family.name === now ? 'on' : '',
        onclick: () => {
          remember('fonts', [family.name, ...recent.filter((name) => name !== family.name)].slice(0, 6));
          close();
          choose(family);
        },
      },
      make('span', { className: 'face' }, family.name),
      family.weights.length > 1 && make('small', {}, String(family.weights.length)),
    );
    button.querySelector('.face').style.fontFamily = `"${family.name}", system-ui`;
    return button;
  };
  const fill = () => {
    const words = search.value.trim().toLowerCase();
    const fits = list.filter(({ name }) => name.toLowerCase().includes(words));
    const groups = words
      ? [['', fits]]
      : [
          ['In this project', fits.filter(({ own }) => own)],
          ['Used last', recent.map((name) => fits.find((one) => one.name === name)).filter((one) => one && !one.own)],
          [say`On this Mac`, fits.filter(({ own }) => !own)],
        ];
    rows.replaceChildren(...groups.filter(([, some]) => some.length).flatMap(([title, some]) => [title && make('h4', {}, title), ...some.map(item)].filter(Boolean)));
    if (!fits.length) rows.append(make('p', {}, 'No font with this name. Put a font file in assets/fonts to use it in this project.'));
  };
  search.addEventListener('input', fill);
  search.addEventListener('keydown', (key) => {
    if (key.key === 'Enter') rows.querySelector('button')?.click();
    if (key.key === 'ArrowDown') {
      key.preventDefault();
      rows.querySelector('button')?.focus();
    }
  });
  rows.addEventListener('keydown', (key) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[key.key];
    if (!step) return;
    key.preventDefault();
    const buttons = [...rows.querySelectorAll('button')];
    buttons[buttons.indexOf(document.activeElement) + step]?.focus();
  });
  fill();
  close = popover(where, make('div', { className: 'fonts' }, search, rows), { side: 'left' });
  search.focus();
  rows.querySelector('.on')?.scrollIntoView({ block: 'center' });
}

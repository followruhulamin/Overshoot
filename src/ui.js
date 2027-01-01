// Small things that every part of the window uses: elements, icons, questions, menus and drags.

import { keys } from './platform.js';

export const { invoke } = window.__TAURI__.core;
export const $ = (id) => document.getElementById(id);
export const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

export function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/* Icons, all drawn on a square of 16 */

const ICONS = {
  text: '<path d="M3 3.2h10v2.6h-1.4V4.6H8.8v7h1.5V13H5.7v-1.4h1.5v-7H4.4v1.2H3z"/>',
  shape: '<path fill-rule="evenodd" d="M2.5 2.5h11v11h-11zM4 4v8h8V4z"/>',
  image: '<path fill-rule="evenodd" d="M2 3h12v10H2zm1.4 1.4v5.3l2.8-2.8 2.7 2.7 1.4-1.4 2.3 2.3V4.4z"/><circle cx="10.6" cy="6.3" r="1"/>',
  video: '<path fill-rule="evenodd" d="M2 3h12v10H2zm1.4 1.4v7.2h9.2V4.4z"/><path d="M6.6 5.8v4.4L10.4 8z"/>',
  audio: '<path d="M3 6.4h1.4v3.2H3zm2.9-2h1.4v7.2H5.9zM8.7 2.8h1.4v10.4H8.7zm2.9 2.8H13v4.8h-1.4z"/>',
  comp: '<path fill-rule="evenodd" d="M2 2.6h9v7H2zm1.4 1.4v4.2h6.2V4z"/><path d="M12.2 5.4H14v8H5v-2.5h1.4V12h6.2V6.8h-.4z"/>',
  three: '<path fill-rule="evenodd" d="M8 1.6l5.6 3.2v6.4L8 14.4l-5.6-3.2V4.8zm0 1.7L4.7 5.2 8 7.1l3.3-1.9zM3.8 6.4v4l3.5 2v-4zm8.4 0l-3.5 2v4l3.5-2z"/>',
  blender: '<path fill-rule="evenodd" d="M7.300 2.800l5.300 4.100a4.300 4.300 0 1 1-6.600 4.900A4.200 4.200 0 0 1 5.600 9.500L2.300 12 1.500 11l5.200-4H3.800V5.700h4.900L6.500 4zM9.800 7.300a2.700 2.500 0 1 0 0 5 2.700 2.500 0 0 0 0-5z"/><circle cx="9.900" cy="9.800" r="1.200"/>',
  group: '<path fill-rule="evenodd" d="M1.800 3.500h4.700l1.300 1.500h6.400v7.800H1.800zm1.400 1.400v6.500h9.600V6.400H7.200L5.900 4.900z"/>',
  script: '<path fill-rule="evenodd" d="M3.500 2h9v12h-9zm1.400 1.400v9.200h6.200V3.400z"/><path d="M6 5.300h4v1.200H6zm0 2.300h4v1.200H6zm0 2.300h2.600v1.200H6z"/>',
  file: '<path fill-rule="evenodd" d="M3.500 2h5.800l3.200 3.200V14h-9zm1.400 1.400v9.200h6.200V6H8.500V3.400z"/>',
  select: '<path d="M3.600 2.200l9 5.400-4 .9-2 3.700z"/>',
  comment: '<path fill-rule="evenodd" d="M2 2.800h12v8.400H7.400L4.200 14v-2.800H2zm1.400 1.400v5.600h2.200v1.200l1.300-1.200h5.700V4.200z"/>',
  eye: '<path fill-rule="evenodd" d="M8 3.600c3 0 5.200 1.900 6.400 4.400-1.200 2.500-3.400 4.400-6.400 4.400S2.800 10.500 1.600 8C2.800 5.500 5 3.600 8 3.600zM8 5C5.900 5 4.300 6.200 3.200 8 4.300 9.800 5.900 11 8 11s3.700-1.200 4.800-3C11.700 6.200 10.100 5 8 5z"/><circle cx="8" cy="8" r="1.700"/>',
  hidden: '<path d="M2.900 2l11.100 11.100-1 1-2.200-2.200c-.9.300-1.800.5-2.800.5-3 0-5.200-1.900-6.400-4.400.6-1.200 1.500-2.300 2.500-3.100L1.900 3zM5.100 6C4.300 6.500 3.700 7.200 3.200 8 4.300 9.800 5.900 11 8 11c.5 0 1.100-.1 1.600-.2zM8 3.600c3 0 5.200 1.900 6.400 4.400-.4.800-.9 1.600-1.500 2.200l-1-1c.3-.4.700-.8.900-1.200C11.700 6.200 10.100 5 8 5l-.6.100-1.200-1.300c.6-.1 1.200-.2 1.800-.2z"/>',
  lock: '<path fill-rule="evenodd" d="M5 7V5.200a3 3 0 0 1 6 0V7h1v6.200H4V7zm1.400 0h3.200V5.200a1.600 1.600 0 0 0-3.200 0z"/>',
  unlock: '<path fill-rule="evenodd" d="M6.400 7H12v6.200H4V7h1V4.600a3 3 0 0 1 5.900-.8l-1.300.4a1.600 1.600 0 0 0-3.200.4z"/>',
  key: '<path d="M8 3.400L12.600 8 8 12.600 3.400 8z"/>',
  plus: '<path d="M7.300 3h1.400v4.300H13v1.400H8.700V13H7.300V8.700H3V7.300h4.300z"/>',
  down: '<path d="M4 6.200l4 4 4-4-1-1-3 3-3-3z"/>',
  right: '<path d="M6.200 4l4 4-4 4-1-1 3-3-3-3z"/>',
  leave: '<path d="M9.800 4l-4 4 4 4 1-1-3-3 3-3z"/>',
  before: '<path d="M9.800 4l-4 4 4 4 1-1-3-3 3-3z"/>',
  close: '<path d="M4 5l1-1 3 3 3-3 1 1-3 3 3 3-1 1-3-3-3 3-1-1 3-3z"/>',
  folder: '<path d="M1.800 3.500h4.700l1.300 1.500h6.400v7.800H1.800z"/>',
  left: '<path d="M2 2h1.400v12H2zm2.800 2.200H13v2.600H4.800zm0 5H10v2.600H4.800z"/>',
  centre: '<path d="M7.300 2h1.400v2.200H12v2.600H8.700v2.400h1.900v2.600H8.700V14H7.300v-2.200H5.400V9.200h1.900V6.800H4V4.200h3.300z"/>',
  far: '<path d="M12.600 2H14v12h-1.400zM3 4.200h8.200v2.600H3zm3 5h5.200v2.600H6z"/>',
  top: '<path d="M2 2h12v1.400H2zm2.200 2.800h2.600V13H4.200zm5 0h2.600V10H9.200z"/>',
  middle: '<path d="M2 7.300h2.200V4h2.600v3.300h2.400V5.400h2.600v1.900H14v1.400h-2.200v1.900H9.200V8.700H6.800V12H4.200V8.700H2z"/>',
  bottom: '<path d="M2 12.600h12V14H2zM4.200 3h2.600v8.200H4.200zm5 3h2.600v5.200H9.200z"/>',
  'text-left': '<path d="M2.500 3.500h11v1.400h-11zm0 3.600h7v1.400h-7zm0 3.600h9.500v1.400H2.500z"/>',
  'text-center': '<path d="M2.500 3.500h11v1.400h-11zm2 3.600h7v1.400h-7zm-1.200 3.600h9.400v1.400H3.300z"/>',
  'text-right': '<path d="M2.500 3.500h11v1.400h-11zm4 3.600h7v1.400h-7zM4 10.700h9.500v1.400H4z"/>',
  full: '<path d="M2 2h4.500v1.400H3.400v3.100H2zm7.500 0H14v4.500h-1.400V3.400H9.500zM2 9.500h1.400v3.100h3.100V14H2zm10.600 0H14V14H9.500v-1.400h3.100z"/>',
  play: '<path d="M4 2.500v11l9.500-5.500z"/>',
  pause: '<path d="M3.500 2.500h3v11h-3zm6 0h3v11h-3z"/>',
  back: '<path d="M11 3.500v9L5 8z"/><path d="M3 3.500h1.500v9H3z"/>',
  next: '<path d="M5 3.500v9L11 8z"/><path d="M11.500 3.500H13v9h-1.500z"/>',
  loop: '<path d="M4.600 4h6.600V2.200L14 4.700l-2.800 2.500V5.400H4.900v2H3.500V5.100zm6.800 8H4.800v1.800L2 11.300l2.800-2.500v1.800h6.300v-2h1.400v2.300z"/>',
  magnet: '<path fill-rule="evenodd" d="M3 2.500h3.300v5.300a1.700 1.700 0 0 0 3.400 0V2.500H13v5.300a5 5 0 0 1-10 0zm1.300 1.300v1.200H5V3.800zm6.700 0v1.200h.7V3.800z"/>',
  split: '<path d="M7.300 1.500h1.400v13H7.300zM2 5h3.800v1.400H3.400v3.200h2.400V11H2zm8.200 0H14v6h-3.800V9.600h2.400V6.400h-2.400z"/>',
  warning: '<path fill-rule="evenodd" d="M8 2l6.600 11.600H1.400zm-.7 4.200v3.900h1.400V6.200zm0 4.900v1.300h1.400v-1.300z"/>',
  ellipse: '<path fill-rule="evenodd" d="M8 2.300a5.700 5.700 0 1 1 0 11.400A5.700 5.700 0 0 1 8 2.300zm0 1.400a4.300 4.300 0 1 0 0 8.600 4.300 4.300 0 0 0 0-8.600z"/>',
  line: '<path d="M12.500 2.500l1 1-10 10-1-1z"/>',
  arrow: '<path d="M7 3h6v6h-1.400V5.400L4 13l-1-1 7.600-7.600H7z"/>',
  triangle: '<path fill-rule="evenodd" d="M8 2.200l6.200 11.300H1.800zm0 2.900l-3.800 7h7.600z"/>',
  star: '<path d="M8 1.800l1.800 4.100 4.500.4-3.400 3 1 4.400L8 11.400l-3.900 2.300 1-4.400-3.400-3 4.500-.4z"/>',
  polygon: '<path fill-rule="evenodd" d="M4.700 2.500h6.600L14.500 8l-3.200 5.500H4.700L1.500 8zm.8 1.400L3.100 8l2.400 4.100h5L12.900 8l-2.400-4.100z"/>',
};

export function icon(name, size = 16) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon-${name}`);
  svg.innerHTML = ICONS[name] ?? ICONS.file;
  return svg;
}

// Buttons in the page itself only say which icon they have.
for (const element of document.querySelectorAll('[data-icon]')) element.prepend(icon(element.dataset.icon, Number(element.dataset.size) || 16));

/** A button with only an icon. The title says what it does, for the mouse and for VoiceOver. */
export const iconButton = (name, title, act, more = {}) => {
  const button = make('button', { type: 'button', title, className: 'icon', onclick: act, ...more }, icon(name));
  button.ariaLabel = title.replace(/ \([^)]*\)$/, '');
  return button;
};

/* Questions and messages */

/** Resolves to 'yes' or 'no', or to '' when the question was closed with Esc. */
export function ask({ title, text, yes, no }) {
  const box = $('ask');
  box.querySelector('h2').textContent = title;
  box.querySelector('p').textContent = text;
  const [left, right] = box.querySelectorAll('button');
  [left.textContent, right.textContent] = [no, yes];
  return new Promise((answer) => {
    box.returnValue = '';
    left.onclick = right.onclick = ({ target }) => box.close(target.value);
    box.onclose = () => answer(box.returnValue);
    box.showModal();
  });
}

/** Asks for a name. Resolves to the name, or to null when the person gives up. */
export function askName({ title, label, value, yes }) {
  const box = $('name-it');
  const input = box.querySelector('input');
  box.querySelector('h2').textContent = title;
  box.querySelector('label span').textContent = label;
  box.querySelector('.main').textContent = yes;
  box.querySelector('[type="button"]').onclick = () => box.close();
  input.value = value;
  return new Promise((answer) => {
    box.returnValue = '';
    box.onclose = () => answer(box.returnValue === 'yes' ? input.value.trim() || null : null);
    box.showModal();
    input.select();
  });
}

let toastTimer = 0;
/** @param act what the button in the message does, `label` is what is on it */
export function toast(text, act, label = 'Undo') {
  const box = $('toast');
  box.querySelector('span').textContent = text?.message ?? text;
  const button = box.querySelector('button');
  button.hidden = !act;
  button.textContent = label;
  button.onclick = () => {
    box.hidden = true;
    act();
  };
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.hidden = true), act ? 8000 : 6000);
}

/** The dialog after a review was saved, with the message for the agent on the clipboard. */
export async function handOver(message, reveal) {
  const box = $('saved');
  const again = $('copy');
  $('message').textContent = message;
  await invoke('copy_text', { text: message });
  $('reveal').onclick = reveal;
  again.onclick = () => invoke('copy_text', { text: message }).then(() => (again.textContent = 'Copied'));
  $('done').onclick = () => box.close();
  box.onclose = () => (again.textContent = 'Copy again');
  box.showModal();
}

/**
 * Puts a small form next to a mark, where it covers the least.
 * @param room the box it has to stay in, as a DOMRect
 * @param mark { left, top, right, bottom } in that box, or null when there is none
 */
export function placeBeside(form, room, mark) {
  const [w, h, air] = [form.offsetWidth, form.offsetHeight, 34];
  let place = { x: (room.width - w) / 2, y: room.height - h - 24 };
  if (mark) {
    const middle = (mark.top + mark.bottom - h) / 2;
    const places = [
      { x: mark.right + air, y: middle },
      { x: mark.left - air - w, y: middle },
      { x: (mark.left + mark.right - w) / 2, y: mark.bottom + air },
      { x: (mark.left + mark.right - w) / 2, y: mark.top - air - h },
    ];
    const fits = ({ x, y }, i) => (i < 2 ? x >= 8 && x + w <= room.width - 8 : y >= 8 && y + h <= room.height - 8);
    place = places.find(fits) ?? { x: room.width - w - 16, y: room.height - h - 16 };
  }
  form.style.left = `${clamp(place.x, 8, Math.max(room.width - w - 8, 8))}px`;
  form.style.top = `${clamp(place.y, 8, Math.max(room.height - h - 8, 8))}px`;
}

/* Menus and other small windows on top */

let closeTop = null;

/** Shows a box next to a button, or at a point. Closes with Esc or a click somewhere else. */
export function popover(where, content, { onclose = () => {}, side = 'below' } = {}) {
  closeTop?.();
  const box = make('div', { className: 'popover' }, content);
  document.body.append(box);
  const spot = where instanceof Element ? where.getBoundingClientRect() : { left: where.x, right: where.x, top: where.y, bottom: where.y };
  const [w, h] = [box.offsetWidth, box.offsetHeight];
  const [x, y] = side === 'left' ? [spot.left - w - 8, spot.top - 8] : [spot.left, spot.bottom + (where instanceof Element ? 6 : 0)];
  const above = side === 'below' && y + h > innerHeight - 8 && spot.top - h - 6 > 8;
  box.style.left = `${clamp(x, 8, Math.max(innerWidth - w - 8, 8))}px`;
  box.style.top = `${clamp(above ? spot.top - h - 6 : y, 8, Math.max(innerHeight - h - 8, 8))}px`;
  const outside = (event) => {
    if (box.contains(event.target)) return;
    // A click on the button that opened it only closes it.
    if (where instanceof Element && where.contains(event.target)) {
      where.addEventListener('click', (click) => click.stopImmediatePropagation(), { capture: true, once: true });
    }
    close();
  };
  const escape = (key) => {
    if (key.key !== 'Escape') return;
    key.preventDefault();
    key.stopPropagation();
    close();
  };
  function close() {
    if (closeTop !== close) return;
    closeTop = null;
    box.remove();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', escape, true);
    onclose();
  }
  closeTop = close;
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', escape, true);
  addEventListener('blur', close, { once: true });
  return close;
}

/** @param items [{ label, keys, act, danger, off, on }] with null for a line between two groups */
export function menu(where, items) {
  const list = make('div', { className: 'menu' });
  list.role = 'menu';
  const close = popover(where, list);
  for (const item of items) {
    if (!item) {
      if (list.lastChild && list.lastChild.localName !== 'hr') list.append(make('hr'));
      continue;
    }
    const button = make(
      'button',
      {
        type: 'button',
        className: item.danger ? 'danger' : '',
        disabled: Boolean(item.off),
        onclick: () => {
          close();
          item.act();
        },
      },
      make('span', { className: 'check' }, item.on ? '✓' : ''),
      item.icon ? icon(item.icon) : null,
      make('span', { className: 'label' }, item.label),
      item.keys ? make('kbd', {}, keys(item.keys)) : null,
    );
    button.role = 'menuitem';
    list.append(button);
  }
  list.classList.toggle('plain', !items.some((item) => item?.on));
  // Its size is only known now, and it may not hang over the edge.
  const box = list.parentElement;
  box.style.left = `${clamp(parseFloat(box.style.left), 8, innerWidth - box.offsetWidth - 8)}px`;
  const spot = where instanceof Element ? where.getBoundingClientRect().bottom + 6 : where.y;
  box.style.top = `${clamp(spot, 8, Math.max(innerHeight - box.offsetHeight - 8, 8))}px`;
  list.addEventListener('keydown', (key) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[key.key];
    if (!step) return;
    key.preventDefault();
    const buttons = [...list.querySelectorAll('button:not(:disabled)')];
    buttons.at((buttons.indexOf(document.activeElement) + step) % buttons.length)?.focus();
  });
  list.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  return close;
}

/**
 * Follows the pointer from a press until it is let go. `start` and `move` only hear about it after
 * a real drag, so a small slip of the hand is still a click. `stop(event, dragged)` is always
 * called. It listens to the whole window, because the thing that was pressed may be drawn again.
 */
export function drag(down, { start = () => {}, move = () => {}, stop = () => {}, slip = 3 }) {
  let dragged = false;
  const moved = (event) => {
    if (event.pointerId !== down.pointerId) return;
    if (!event.buttons) return ended(event); // it was let go where nobody could see it, in another app
    if (!dragged && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < slip) return;
    // First this, so `stop` cleans up even when `start` fails.
    const first = !dragged;
    dragged = true;
    if (first) start(event);
    move(event, event.clientX - down.clientX, event.clientY - down.clientY);
  };
  const ended = (event) => {
    if (event.pointerId !== down.pointerId) return;
    for (const [type, act] of listeners) removeEventListener(type, act);
    stop(event, dragged);
  };
  const listeners = [['pointermove', moved], ['pointerup', ended], ['pointercancel', ended]];
  for (const [type, act] of listeners) addEventListener(type, act);
}

/** Runs work once for every picture on the screen, however often it is asked for. Only the newest
 *  counts. `flush` does at once what is still waiting. */
export function perFrame(work) {
  let next = null;
  let frame = 0;
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    const now = next;
    next = null;
    if (now) work(...now);
  };
  const ask = (...args) => {
    next = args;
    frame ||= requestAnimationFrame(flush);
  };
  return Object.assign(ask, { flush });
}

/** True when somebody is typing, so letters are letters and not shortcuts. */
export const isTyping = (target = document.activeElement) => Boolean(target?.closest?.('textarea, select, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="range"])'));

/** Remembers small choices of the person, such as the height of the timeline. */
export const remembered = (name, otherwise) => {
  try {
    return JSON.parse(localStorage.getItem(`overshoot:${name}`)) ?? otherwise;
  } catch {
    return otherwise;
  }
};
export const remember = (name, value) => localStorage.setItem(`overshoot:${name}`, JSON.stringify(value));

// How the preview shows: how sharp, over the whole screen, and with how much room between the sides.
// None of this changes the video.

import * as editor from './editor.js';
import { page, state } from './editor.js';
import * as stage from './stage.js';
import { $, clamp, drag, isTyping, menu, remember, remembered } from './ui.js';

const { getCurrentWindow } = window.__TAURI__.window;

/* Resolution */

const RESOLUTIONS = [
  [1, 'Full'],
  [1 / 2, 'Half'],
  [1 / 3, 'Third'],
  [1 / 4, 'Quarter'],
];
const nameOf = (quality) => RESOLUTIONS.find(([one]) => one === quality)?.[1];

function setResolution(quality, { again = true } = {}) {
  page.quality = nameOf(quality) ? quality : 1;
  $('resolution').firstElementChild.textContent = nameOf(page.quality);
  if (!again) return;
  remember('resolution', page.quality);
  editor.reload();
}
setResolution(remembered('resolution', 1), { again: false });
$('resolution').onclick = () => menu($('resolution'), RESOLUTIONS.map(([quality, label]) => ({ label, on: quality === page.quality, act: () => quality !== page.quality && setResolution(quality) })));

/* The whole screen */

/** While it is on: { view, own, there }. `own` is whether the window went full screen for this. */
let full = null;
let quiet = 0;

/** The buttons and the mouse go away when nobody moves it. */
function stir() {
  clearTimeout(quiet);
  document.body.classList.remove('quiet');
  if (full) quiet = setTimeout(() => document.body.classList.add('quiet'), 2000);
}

export async function enterFull() {
  if (full || !state.comp) return;
  const mine = (full = { view: stage.viewOf(), own: false, there: false });
  await stage.finishWriting();
  if (full !== mine) return;
  document.activeElement?.blur(); // the space bar plays, and does not press the button again
  document.body.classList.add('full');
  $('full').ariaPressed = 'true';
  stage.fit();
  stir();
  const before = getCurrentWindow();
  if (await before.isFullscreen()) return;
  mine.own = true;
  await before.setFullscreen(true);
  if (full !== mine) await before.setFullscreen(false);
}

export async function leaveFull() {
  if (!full) return;
  const { view, own } = full;
  full = null;
  stir();
  document.body.classList.remove('full');
  $('full').ariaPressed = 'false';
  stage.setView(view);
  if (own && (await getCurrentWindow().isFullscreen())) await getCurrentWindow().setFullscreen(false);
}

const toggleFull = () => (full ? leaveFull() : enterFull());
$('full').onclick = toggleFull;
$('cover').onclick = editor.togglePlay;
$('middle').addEventListener('pointermove', stir);

// macOS has ways of its own to leave the full screen.
addEventListener('resize', async () => {
  const mine = full;
  if (!mine?.own) return;
  const there = await getCurrentWindow().isFullscreen();
  if (there) mine.there = true;
  else if (mine.there && full === mine) await leaveFull();
});

const fullKeys = {
  ' ': editor.togglePlay,
  ArrowLeft: (event) => editor.stepFrames(event.shiftKey ? -10 : -1),
  ArrowRight: (event) => editor.stepFrames(event.shiftKey ? 10 : 1),
  Home: () => editor.go(0),
  End: () => editor.go(editor.lastMoment()),
  f: leaveFull,
  Escape: leaveFull,
};

/** @returns whether the key did something, or null when it is not for the preview. On the whole
 *  screen no other key works, because nobody could see what it changes. */
export function key(event) {
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
  const name = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (!full) {
    if (!plain || name !== 'f' || event.repeat || isTyping(event.target)) return null;
    void enterFull();
    return true;
  }
  if (!plain || !fullKeys[name]) return false;
  void fullKeys[name](event);
  return true;
}

/* The sides */

/** The picture always keeps at least this much. */
const MIDDLE = 380;
const SIDES = {
  left: { edge: $('left-edge'), usual: 236, least: 180, most: 520, way: 1 },
  right: { edge: $('right-edge'), usual: 300, least: 260, most: 560, way: -1 },
};
for (const [name, side] of Object.entries(SIDES)) side.wish = remembered(name, side.usual);

/** As wide as wished, as far as the window has room for it. */
function layOut() {
  const spare = Math.max(innerWidth - MIDDLE - SIDES.left.least - SIDES.right.least, 0);
  const extra = Object.values(SIDES).map(({ wish, least, most }) => clamp(wish, least, most) - least);
  const share = Math.min(spare / (extra[0] + extra[1] || 1), 1);
  Object.entries(SIDES).forEach(([name, side], i) => {
    side.width = Math.round(side.least + extra[i] * share);
    document.body.style.setProperty(`--${name}`, `${side.width}px`);
  });
}

for (const [name, side] of Object.entries(SIDES)) {
  const other = name === 'left' ? SIDES.right : SIDES.left;
  side.edge.addEventListener('pointerdown', (down) => {
    if (down.button) return;
    const before = side.width;
    drag(down, {
      slip: 0,
      start: () => document.body.classList.add('pulling'),
      move: (_, dx) => {
        side.wish = clamp(before + dx * side.way, side.least, Math.max(Math.min(side.most, innerWidth - MIDDLE - other.width), side.least));
        layOut();
      },
      stop: () => {
        document.body.classList.remove('pulling');
        remember(name, side.wish);
      },
    });
  });
  side.edge.addEventListener('dblclick', () => {
    side.wish = side.usual;
    layOut();
    remember(name, side.usual);
  });
}
addEventListener('resize', layOut);
layOut();

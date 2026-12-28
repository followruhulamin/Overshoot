// The page in the hidden window that makes the pictures. It shows one frame of a composition at a
// time, with the number of that frame below it in black and white. The app takes a picture, reads
// the number, and so knows for sure which frame it is looking at.

import { check, report } from '../check.js';
import { filesOf } from '../layers.js';
import { parse } from '../source.js';

const query = new URLSearchParams(location.search);
const scale = Number(query.get('scale') ?? 1);
const strip = document.getElementById('strip');
const CELLS = 24;
const tell = (message) => fetch('/__overshoot/tell', { method: 'POST', body: JSON.stringify(message) }).catch(() => {});

const cells = Array.from({ length: CELLS }, () => strip.appendChild(document.createElement('i')));
/** White, black, then the number with its largest part first, and a last cell that makes it even. */
function mark(number) {
  const bits = Array.from({ length: CELLS - 3 }, (_, i) => (number >> (CELLS - 4 - i)) & 1);
  const even = bits.reduce((sum, bit) => sum + bit, 0) % 2;
  for (const [i, bit] of [1, 0, ...bits, even].entries()) cells[i].style.background = bit ? '#fff' : '#000';
}

/** Reads a composition and the precomps in it as text, and lists the mistakes. */
async function checks() {
  const files = new Set(await fetch('/__overshoot/files').then((answer) => answer.json()));
  const paths = new Set([query.get('comp')]);
  const found = [];
  for (const path of paths) {
    const answer = await fetch(`${address(path)}?raw`);
    if (!answer.ok) continue;
    const text = await answer.text();
    found.push(...check(text, (file) => files.has(file)).map((problem) => report(path, [problem])));
    for (const { name, path: inner } of filesOf(parse(text))) if (name === 'data-composition-src') paths.add(inner);
  }
  return found;
}

const address = (path) => `/${path.split('/').map(encodeURIComponent).join('/')}`;
const checked = checks().catch(() => []);
const frame = document.createElement('iframe');
frame.sandbox = 'allow-scripts allow-same-origin'; // a page may not send the whole window somewhere else
frame.src = `${address(query.get('comp'))}?render=${scale}`;
await new Promise((done) => {
  frame.onload = done;
  document.body.prepend(frame);
});
const page = frame.contentWindow.__overshoot;

if (page) {
  await page.ready;
  frame.style.transform = `scale(${scale})`;
  strip.style.top = `${Math.round(page.height * scale)}px`;
  let known = page.problems();
  /** Called by the app. The number changes in the same moment as the picture above it. */
  window.draw = async (number, time) => {
    try {
      await page.pause(time);
    } catch (error) {
      await tell({ failed: error?.message ?? String(error) });
    }
    const problems = page.problems();
    if (problems.length > known.length) await tell({ problems: (known = problems) });
    mark(number);
  };
  await tell({ ready: { width: page.width, height: page.height, fps: page.fps, duration: page.duration, sounds: page.sounds(), problems: known, checks: await checked } });
} else {
  await tell({ failed: `${query.get('comp')} could not be loaded.` });
}

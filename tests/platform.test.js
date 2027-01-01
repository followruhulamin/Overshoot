import assert from 'node:assert/strict';
import { test } from 'node:test';
import { winKeys, winWords } from '../src/platform.js';

test('keys have their names of Windows', () => {
  for (const [mac, windows] of [
    ['⇧⌘C', 'Ctrl+Shift+C'],
    ['⌘,', 'Ctrl+,'],
    ['⌘+', 'Ctrl++'],
    ['⌘−', 'Ctrl+−'],
    ['⇧', 'Shift'],
    ['Enter. Use ⇧Enter for a new line.', 'Enter. Use Shift+Enter for a new line.'],
    ['One frame, with ⇧ ten', 'One frame, with Shift ten'],
    ['Close this video and go to the first screen (⇧⌘W)', 'Close this video and go to the first screen (Ctrl+Shift+W)'],
    ['Jump to edges. ⌘ turns it off for a moment.', 'Jump to edges. Ctrl turns it off for a moment.'],
    ['Space', 'Space'],
  ]) assert.equal(winKeys(mac), windows);
});

test('things have their names of Windows', () => {
  assert.equal(winWords('You can take it out of the Bin again in Finder.'), 'You can take it out of the Recycle Bin again in Explorer.');
  assert.equal(winWords('This Mac can’t play it. On this Mac'), 'This PC can’t play it. On this PC');
  assert.equal(winWords('Binary'), 'Binary');
});

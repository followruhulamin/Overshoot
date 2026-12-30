import assert from 'node:assert/strict';
import { test } from 'node:test';
import { envelope, isNear } from '../src/runtime/sound.js';

const clip = { start: 10, end: 14, rise: 1, fall: 2 };

test('a sound rises, stays and falls', () => {
  assert.deepEqual(envelope(clip, 10), [[10, 0], [11, 1], [12, 1], [14, 0]]);
});

test('a sound that is joined halfway begins as loud as it is there', () => {
  assert.deepEqual(envelope(clip, 10.5), [[10.5, 0.5], [11, 1], [12, 1], [14, 0]]);
  assert.deepEqual(envelope(clip, 13), [[13, 0.5], [14, 0]]);
});

test('without fades it is as loud from the start to the end', () => {
  assert.deepEqual(envelope({ start: 0, end: 3, rise: 0, fall: 0 }, 0), [[0, 1], [3, 1]]);
});

test('sounds are planned before they start, and not after they end', () => {
  assert.equal(isNear(clip, 7), true);
  assert.equal(isNear(clip, 2), false);
  assert.equal(isNear(clip, 14), false);
});

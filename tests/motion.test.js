import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EASES, PRESETS, between, easing, forPiece, lengthOf, presetState, readAnimate, readColour, readPreset, stylesAt, valueAt, writeAnimate, writePreset } from '../src/motion.js';

const near = (a, b, slack = 1e-3) => assert.ok(Math.abs(a - b) < slack, `${a} is not ${b}`);
const rest = { opacity: 1, translate: null, scale: [1, 1], rotate: 0, filter: '' };
const styles = (attributes, time, more = {}) =>
  stylesAt({ tracks: readAnimate(attributes.animate ?? '').tracks, arriving: readPreset(attributes.in), leaving: readPreset(attributes.out, true), length: 4, ...more.motion }, time, { ...rest, ...more.rest });

test('every ease starts at 0 and arrives at 1', () => {
  for (const [name, curve] of Object.entries(EASES)) {
    near(curve(0), 0);
    near(curve(1), 1);
    assert.ok(Number.isFinite(curve(0.37)), name);
  }
  near(easing('ease-in-out')(0.5), 0.5);
  near(easing('cubic-bezier(0.33, 0, 0.67, 1)')(0.5), 0.5);
  assert.ok(Math.max(...Array.from({ length: 50 }, (_, i) => easing('back-out')(i / 50))) > 1, 'goes past its goal');
});

test('knows eases by the names GSAP gives them', () => {
  assert.equal(easing('power3.out'), EASES['quart-out']);
  assert.equal(easing('expo.inOut'), EASES['expo-in-out']);
  assert.equal(easing('none'), EASES.linear);
  assert.equal(easing('wobbly'), null);
  assert.equal(easing('cubic-bezier(1, 2)'), null);
  assert.equal(easing('constructor'), null);
});

test('mixes numbers, units, lists and colours', () => {
  assert.equal(between('0', '100', 0.25), '25');
  assert.equal(between('10px', '20px', 0.5), '15px');
  assert.equal(between('0', '50%', 0.5), '25%');
  assert.equal(between('40px', '0', 0.5), '20px');
  assert.equal(between('0px 10px', '10px 0px', 0.5), '5px 5px');
  assert.equal(between('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(between('#f00', 'rgb(0 0 255 / 0)', 0.5), 'rgb(128 0 128 / 0.5)');
  assert.equal(between('10px', '20%', 0.5), '10px', 'different units jump');
  assert.equal(between('none', 'block', 0.9), 'none');
  assert.equal(between('none', 'block', 1), 'block');
  assert.equal(between('0', '10', 1.2), '12', 'an overshoot goes past the goal');
  assert.deepEqual(readColour('#ff660080').map((value) => Math.round(value * 100) / 100), [255, 102, 0, 0.5]);
  assert.equal(readColour('#ff66'.slice(0, 6) + '0'), null);
});

test('keyframes survive a round trip', () => {
  const text = 'x: 0s -200, 0.8s 0 expo-out; opacity: 0s 0, 0.4s 1; background-color: 1s rgb(1, 2, 3), 2s #fff hold';
  const { tracks, problems } = readAnimate(text);
  assert.deepEqual(problems, []);
  assert.deepEqual(tracks[0], { property: 'x', keys: [{ time: 0, value: '-200', ease: null }, { time: 0.8, value: '0', ease: 'expo-out' }] });
  assert.equal(tracks[2].keys[0].value, 'rgb(1, 2, 3)');
  assert.equal(writeAnimate(tracks), text);
  assert.equal(readAnimate('x: 500ms 1, 0s 0').tracks[0].keys[1].time, 0.5, 'sorted by time');
  assert.equal(readAnimate('scaleX: 0s 1; rotation: 0s 5; backgroundColor: 0s red').tracks.map((track) => track.property).join(), 'scale-x,rotate,background-color');
});

test('says what is wrong with keyframes', () => {
  assert.equal(readAnimate('x 0s 1').problems.length, 1);
  assert.equal(readAnimate('x: 1 2').problems.length, 1);
  assert.equal(readAnimate('x: 0s 1; x: 1s 2').problems.length, 1);
  assert.deepEqual(readAnimate(null), { tracks: [], problems: [] });
});

test('a value holds before the first and after the last keyframe', () => {
  const [track] = readAnimate('x: 1s 10, 2s 20 linear').tracks;
  assert.deepEqual([0, 1, 1.5, 2, 9].map((time) => valueAt(track, time)), ['10', '10', '15', '20', '20']);
});

test('reads and writes how a layer arrives', () => {
  assert.deepEqual(readPreset('rise 0.8s expo-out word 0.05s'), { name: 'rise', duration: 0.8, delay: 0, ease: 'expo-out', by: 'word', gap: 0.05, problem: null });
  assert.deepEqual(readPreset('fade'), { name: 'fade', duration: 0.6, delay: 0, ease: 'cubic-out', by: null, gap: 0, problem: null });
  assert.equal(readPreset('rise 0.6s by words').by, 'word');
  assert.equal(readPreset('type').by, 'letter');
  const late = readPreset('rise 0.6s 0.2s word 0.1s expo-out');
  assert.deepEqual([late.duration, late.delay, late.gap, late.ease], [0.6, 0.2, 0.1, 'expo-out']);
  assert.equal(writePreset(late), 'rise 0.6s 0.2s expo-out word 0.1s');
  assert.equal(readPreset(''), null);
  assert.equal(readPreset('none'), null);
  assert.match(readPreset('zoom').problem, /no motion called “zoom”/);
  assert.match(readPreset('fade 2').problem, /“2”/);
  assert.equal(writePreset(readPreset('rise 0.8s expo-out word 0.05s')), 'rise 0.8s expo-out word 0.05s');
  assert.equal(writePreset(readPreset('fade 400ms cubic-in', true), true), 'fade 0.4s');
  for (const name of Object.keys(PRESETS)) assert.deepEqual(readPreset(writePreset(readPreset(name))), readPreset(name));
});

test('a layer arrives, rests and leaves', () => {
  const both = { in: 'rise 1s linear', out: 'fade 1s linear' };
  assert.deepEqual(styles(both, 0), { opacity: '0', translate: '0px 60px' });
  assert.deepEqual(styles(both, 0.5), { opacity: '0.5', translate: '0px 30px' });
  assert.deepEqual(styles(both, 2), {}, 'at rest nothing is touched');
  assert.deepEqual(styles(both, 3.5), { opacity: '0.5' });
  assert.deepEqual(styles(both, 4), { opacity: '0' });
});

test('a delay waits at the start, and leaves early at the end', () => {
  const attributes = { in: 'fade 1s 0.5s linear', out: 'fade 1s 0.5s linear' };
  assert.deepEqual([0.5, 1, 1.5, 2.5, 3, 3.5, 4].map((time) => Number(styles(attributes, time).opacity ?? 1)), [0, 0.5, 1, 1, 0.5, 0, 0]);
});

test('words arrive one after the other', () => {
  const preset = readPreset('fade 1s linear word 0.5s');
  assert.equal(lengthOf(preset, 3), 2);
  assert.deepEqual([0, 1, 2].map((piece) => presetState(forPiece(preset, piece, 3), null, 1, 9).opacity), [1, 0.5, 0]);
  const leaving = readPreset('fade 1s linear word 0.5s', true);
  assert.deepEqual([0, 1, 2].map((piece) => presetState(null, forPiece(leaving, piece, 3, true), 9, 9).opacity), [0, 0, 0], 'all gone at the end');
  assert.deepEqual([0, 1, 2].map((piece) => presetState(null, forPiece(leaving, piece, 3, true), 7.5, 9).opacity), [0.5, 1, 1]);
});

test('motion adds to the design', () => {
  const design = { opacity: 0.5, translate: ['-50%', '10px'], scale: [2, 2], rotate: 10, filter: 'saturate(2)' };
  assert.deepEqual(styles({ animate: 'x: 0s 20; blur: 0s 4' }, 1, { rest: design }), { translate: 'calc(-50% + 20px) calc(10px + 0px)', filter: 'saturate(2) blur(4px)' });
  assert.deepEqual(styles({ in: 'grow 1s linear' }, 0, { rest: design }), { opacity: '0', scale: '1.2 1.2' });
  assert.deepEqual(styles({ animate: 'scale: 0s 3; rotate: 0s 45; opacity: 0s 1' }, 1, { rest: design }), { opacity: '1', scale: '3 3', rotate: '45deg' });
  assert.deepEqual(styles({ animate: 'letter-spacing: 0s 0, 1s 10px linear' }, 0.5), { 'letter-spacing': '5px' });
});

test('a wipe leaves nothing of the element to see at first', () => {
  assert.equal(styles({ in: 'wipe 1s linear' }, 0)['clip-path'], 'inset(-20% 100% -20% -20%)');
  assert.equal(styles({ in: 'wipe 1s linear' }, 1)['clip-path'], undefined);
});

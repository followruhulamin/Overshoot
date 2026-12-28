import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check } from '../src/check.js';
import { freeId, readComposition } from '../src/layers.js';
import { parse } from '../src/source.js';

const comp = (inner, attributes = 'data-width="1920" data-height="1080" data-duration="10" data-fps="25"') => `<body><div data-composition-id="main" ${attributes}>\n${inner}\n</div></body>`;

test('finds the layers with the one in front first', () => {
  const { layers, duration, fps, width } = readComposition(
    comp(`
      <div id="back"></div>
      <video id="shot" src="assets/video/a.mp4" data-start="1" data-duration="4"></video>
      <audio id="song" src="assets/audio/song.mp3" data-start="0"></audio>
      <h1 id="title" data-start="2" data-duration="3">Hello <span>you</span></h1>
      <div id="intro" data-composition-src="compositions/intro.html" data-start="5"></div>
      <svg id="star" data-start="0" data-duration="1"></svg>
      <div data-three="three/cube.js" data-start="0" data-duration="1"></div>
      <div data-blender="blender/logo.blend" data-start="0" data-duration="1"></div>
      <div id="card" data-start="0" data-duration="2"><h2>One</h2><p>Two</p></div>
      <script></script>`),
  );
  assert.deepEqual([duration, fps, width], [10, 25, 1920]);
  assert.deepEqual(
    layers.map(({ name, kind, start, duration }) => [name, kind, start, duration]),
    [
      ['card', 'group', 0, 2],
      ['logo.blend', 'blender', 0, 1],
      ['cube.js', 'three', 0, 1],
      ['star', 'shape', 0, 1],
      ['intro', 'comp', 5, 5],
      ['Hello you', 'text', 2, 3],
      ['shot', 'video', 1, 4],
      ['back', 'shape', 0, 10],
      ['song', 'audio', 0, 10],
    ],
  );
});

test('z-index decides before the order in the file', () => {
  const { layers } = readComposition(comp('<p id="a" style="z-index: 5">a</p><p id="b">b</p><p id="c" style="z-index:9">c</p>'));
  assert.deepEqual(layers.map(({ id }) => id), ['c', 'a', 'b']);
});

test('a start can follow another layer', () => {
  const { layers } = readComposition(comp('<p id="a" data-start="1" data-duration="2">a</p><p id="b" data-start="a + 0.5" data-duration="1">b</p><p id="c" data-start="b">c</p><p id="d" data-start="d">d</p>'));
  assert.deepEqual(Object.fromEntries(layers.map(({ id, start }) => [id, start])), { a: 1, b: 3.5, c: 4.5, d: 0 });
});

test('layers in a layer follow it', () => {
  const { layers } = readComposition(comp('<div id="scene" data-start="0" data-duration="4"><div><p id="in" data-start="1" data-duration="1">x</p></div></div><p id="top">t</p>'));
  assert.deepEqual(layers.map(({ id, inside }) => [id, inside !== null]), [['top', false], ['scene', false], ['in', true]]);
});

test('without a duration the last layer decides', () => {
  const html = comp('<audio id="v" src="v.mp3" data-start="2"></audio>', '');
  assert.equal(readComposition(html, { 2: 7 }).duration, 9);
  assert.equal(readComposition(html).duration, 2);
  assert.equal(readComposition(comp('', '')).duration, 5);
  assert.equal(readComposition('<p>no</p>'), null);
});

test('new ids are readable and never used twice', () => {
  const doc = parse('<p id="title"></p><p id="title-2"></p>');
  assert.equal(freeId(doc, 'Title'), 'title-3');
  assert.equal(freeId(doc, 'Größe & Preis!'), 'gro-e-preis');
  assert.equal(freeId(doc, '3 reasons'), 'layer-3-reasons');
  assert.equal(freeId(doc, 'শিরোনাম'), 'layer');
});

test('a good composition has no problems', () => {
  assert.deepEqual(check(comp('<h1 id="t" data-start="0" data-duration="2" data-in="rise 0.5s word" data-animate="x: 0s 0, 1s 10">Hi</h1><img src="assets/images/a%20b.png">'), (path) => path === 'assets/images/a b.png'), []);
});

test('points at mistakes with their line', () => {
  const problems = check(
    comp(`<h1 id="a" data-start="0" data-duration="0" data-in="zoom">x</h1>
<p id="a" data-start="12" data-duration="1" data-animate="x: soon 5">y</p>
<img src="assets/images/gone.png" data-start="later">
<img src="https://example.com/fine.png">
<script>const x = Math.random(); setInterval(draw)</script>`),
    () => false,
  );
  const said = (line, words) => assert.ok(problems.some((problem) => problem.line === line && problem.text.includes(words)), `${line}: ${words}\n${JSON.stringify(problems, null, 1)}`);
  said(2, 'data-duration="0"');
  said(2, 'no motion called “zoom”');
  said(3, 'already used on line 2');
  said(3, 'It never shows');
  said(3, 'soon 5');
  said(4, 'gone.png');
  said(4, 'later');
  said(1, 'Timers');
  assert.equal(problems.length, 8);
  assert.equal(check('<p>hello</p>')[0].level, 'error');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, changePreset, duplicate, earliest, element, moveInTime, moveLayers, newShape, newText, outermost, precompose, removeLayers, reorder, reshape, reshapeEdits, split, startText, trimEnd, trimStart, withFreeIds } from '../src/edits.js';
import { partsOf, readComposition } from '../src/layers.js';
import { shapePath } from '../src/shapes.js';
import { apply, byId, follow, get, parse, setAttributes, styleOf } from '../src/source.js';

const page = `<!doctype html>
<html>
  <head>
    <style>
      #main { background: #123; color: #fff; font-family: Inter }
      [data-composition-id="main"] .big { font-size: 90px }
    </style>
  </head>
  <body>
    <div id="main" class="dark" data-composition-id="main" data-width="1920" data-height="1080" data-fps="30" data-duration="10" style="background: url('a.png'); color: #eee">
      <video id="clip" src="assets/video/a.mp4" data-start="1" data-duration="4" data-media-start="2" data-playback-rate="2" data-fade-in="1" data-fade-out="1"></video>
      <h1 id="title" class="big" data-start="clip + 0.5" data-duration="2" data-in="rise" data-out="fade" data-animate="x: 0s 0, 1s 100">Hello <b>you</b></h1>
      <div id="box" style="z-index: 2"></div>
      <div id="card"><p>One</p><img src="a.png"></div>
      <script>1</script>
    </div>
  </body>
</html>
`;
const open = (text = page) => {
  const doc = parse(text);
  const comp = readComposition(doc);
  return { doc, comp, layer: (id) => comp.layers.find((one) => one.id === id) };
};
const attrs = (text, id, ...names) => names.map((name) => get(byId(parse(text), id), name));

test('a layer that follows another one keeps following it', () => {
  const { doc, layer } = open();
  assert.equal(layer('title').start, 5.5);
  assert.equal(startText(layer('title'), 6), 'clip + 1');
  assert.equal(startText(layer('title'), 5), 'clip');
  assert.equal(startText(layer('title'), 4.25), 'clip - 0.75');
  assert.equal(startText(layer('clip'), 1 / 3), '0.333');
  assert.equal(startText(layer('clip'), -2), '0');
  assert.deepEqual(attrs(apply(page, moveInTime(doc, layer('box'), 2)), 'box', 'data-start', 'data-duration'), ['2', '10'], 'gets a time of its own');
});

test('layers that move together keep their distance', () => {
  const { doc, comp, layer } = open();
  // The title starts after the clip, so it only has to be moved when the clip stays.
  const both = apply(page, moveLayers(doc, comp, [layer('clip'), layer('title')], 1));
  assert.deepEqual([...attrs(both, 'clip', 'data-start'), ...attrs(both, 'title', 'data-start')], ['2', 'clip + 0.5']);
  assert.deepEqual(attrs(apply(page, moveLayers(doc, comp, [layer('title')], 1)), 'title', 'data-start'), ['clip + 1.5']);
  const group = '<div data-composition-id="a" data-duration="9"><div id="g" data-start="1" data-duration="5"><p id="p" data-start="2">x</p><p id="q" data-start="p + 1">y</p></div></div>';
  const inner = open(group);
  const moved = apply(group, moveLayers(inner.doc, inner.comp, [inner.layer('g')], 2));
  assert.deepEqual([...attrs(moved, 'g', 'data-start'), ...attrs(moved, 'p', 'data-start'), ...attrs(moved, 'q', 'data-start')], ['3', '4', 'p + 1']);
});

test('trimming keeps the rest at the same moment', () => {
  const { doc, layer } = open();
  const clip = apply(page, trimStart(doc, layer('clip'), 2));
  assert.deepEqual(attrs(clip, 'clip', 'data-start', 'data-duration', 'data-media-start'), ['2', '3', '4'], 'twice as fast, so twice as far in the file');
  assert.equal(readComposition(clip).layers.find(({ id }) => id === 'title').start, 5.5);
  const title = apply(page, trimStart(doc, layer('title'), 6));
  assert.deepEqual(attrs(title, 'title', 'data-start', 'data-duration', 'data-animate', 'data-media-start'), ['clip + 1', '1.5', 'x: -0.5s 0, 0.5s 100', null]);
  assert.deepEqual(attrs(apply(page, trimEnd(doc, layer('clip'), 3)), 'clip', 'data-start', 'data-duration'), ['1', '2']);
  assert.equal(earliest(layer('clip')), 0, 'two seconds of the file are left, at double speed that is one');
  assert.equal(earliest({ ...layer('clip'), start: 5 }), 4);
});

test('cutting gives two halves that look like one', () => {
  const { doc, comp, layer } = open();
  const { edits, ids } = split(doc, comp, [layer('clip'), layer('title')], 6);
  assert.deepEqual(ids, ['title-2'], 'the clip is over by then');
  const text = apply(page, edits);
  assert.deepEqual(attrs(text, 'title', 'data-duration', 'data-in', 'data-out'), ['0.5', 'rise', null]);
  assert.deepEqual(attrs(text, 'title-2', 'data-start', 'data-duration', 'data-in', 'data-out', 'data-animate'), ['6', '1.5', null, 'fade', 'x: -0.5s 0, 0.5s 100']);
  const clip = apply(page, split(doc, comp, [layer('clip')], 2).edits);
  assert.deepEqual(attrs(clip, 'clip', 'data-start', 'data-duration', 'data-fade-in', 'data-fade-out'), ['1', '1', '1', null]);
  assert.deepEqual(attrs(clip, 'clip-2', 'data-start', 'data-duration', 'data-media-start', 'data-fade-in', 'data-fade-out'), ['2', '3', '4', null, '1']);
  assert.equal(get(byId(parse(clip), 'title'), 'data-start'), 'clip-2 + 0.5', 'still after the end of the whole');
  assert.equal(readComposition(clip).layers.find(({ id }) => id === 'title').start, 5.5);
});

test('new layers go in front, but not behind the scripts', () => {
  const { doc, comp } = open();
  const text = apply(page, add(doc, newText(comp, { x: 10.4, y: 20, w: 300 }, { start: 1, duration: 5 }, 'A & B')));
  const now = readComposition(text);
  assert.equal(now.layers.find(({ kind }) => kind === 'text').id, 'text');
  assert.match(text, /<\/div>\n      <div id="text" data-start="1" data-duration="5" style="position: absolute; left: 10px; top: 20px; width: 300px; font-size: 98px; font-weight: 700; line-height: 1.15">A &amp; B<\/div>\n      <script>/);
  const empty = '<div data-composition-id="x" data-width="100" data-height="100">\n</div>';
  assert.equal(apply(empty, add(parse(empty), '<p id="a"></p>')), '<div data-composition-id="x" data-width="100" data-height="100">\n  <p id="a"></p>\n</div>');
});

test('every copy gets names of its own', () => {
  const { doc } = open();
  const copy = withFreeIds(doc, '<svg id="box"><linearGradient id="g"/><path id="title" fill="url(#g)"/></svg><p data-start="box + 1" id="new">x</p><i></i>');
  assert.deepEqual(copy.ids, ['box-2', 'new', 'layer']);
  assert.equal(copy.html, '<svg id="box-2"><linearGradient id="g"/><path id="title-2" fill="url(#g)"/></svg><p data-start="box-2 + 1" id="new">x</p><i id="layer"></i>');
  const twice = duplicate(doc, [byId(doc, 'box'), byId(doc, 'title')]);
  assert.deepEqual(twice.ids, ['box-2', 'title-2']);
  const text = apply(page, twice.edits);
  assert.deepEqual(parse(text).nodes.filter((node) => node.parent.index === 4).map((node) => get(node, 'id')), ['clip', 'title', 'title-2', 'box', 'box-2', 'card', null]);
});

test('deleting a layer does not move the ones that came after it', () => {
  const { doc, comp } = open();
  const text = apply(page, removeLayers(doc, comp, [byId(doc, 'clip'), byId(doc, 'card')]));
  assert.equal(byId(parse(text), 'clip'), null);
  assert.equal(get(byId(parse(text), 'title'), 'data-start'), '5.5');
  assert.deepEqual(outermost([byId(doc, 'card'), byId(doc, 'card').children[0]]).map((node) => node.tag), ['div']);
  const both = apply(page, removeLayers(doc, comp, [byId(doc, 'clip'), byId(doc, 'title')]));
  assert.equal(parse(both).nodes.length, doc.nodes.length - 3);
});

test('layers change places', () => {
  const { doc } = open();
  const order = (text) => readComposition(text).layers.map(({ id }) => id);
  assert.deepEqual(order(page), ['box', 'card', 'title', 'clip'], 'box has a z-index');
  const front = reorder(doc, byId(doc, 'title'), byId(doc, 'box'), true);
  assert.deepEqual(order(front), ['title', 'box', 'card', 'clip']);
  const behind = reorder(doc, byId(doc, 'box'), byId(doc, 'clip'), false);
  assert.deepEqual(order(behind), ['card', 'title', 'clip', 'box']);
  assert.equal(styleOf(byId(parse(behind), 'box'))['z-index'], undefined);
  assert.equal(reorder(doc, byId(doc, 'box'), byId(doc, 'card').children[0], true), page, 'not into another layer');
});

test('layers move into a precomp and look the same there', () => {
  const { doc, comp, layer } = open();
  const { text, file, id } = precompose(doc, comp, [layer('title'), layer('clip')], { name: 'Opening', path: 'compositions/opening.html' });
  assert.equal(id, 'opening');
  const [outside, inside] = [readComposition(text), readComposition(file)];
  assert.deepEqual(outside.layers.map((one) => [one.id, one.kind, one.start, one.duration]), [['box', 'shape', 0, 10], ['card', 'group', 0, 10], ['opening', 'comp', 1, 6.5]]);
  assert.deepEqual(inside.layers.map((one) => [one.id, one.start, one.duration]), [['title', 4.5, 2], ['clip', 0, 4]]);
  assert.equal(inside.duration, 6.5);
  assert.equal(get(byId(parse(file), 'title'), 'data-start'), 'clip + 0.5');
  assert.ok(file.includes('[data-composition-id="opening"] .big'));
  assert.deepEqual(styleOf(inside.root), { color: '#eee', background: 'none' });
  assert.equal(get(inside.root, 'class'), 'dark');
  // Another layer that followed one of them keeps its moment.
  const follower = page.replace('<div id="box"', '<div id="box" data-start="title + 1"');
  const again = open(follower);
  const moved = precompose(again.doc, again.comp, [again.layer('title')], { name: 'T', path: 'compositions/t.html' });
  assert.equal(get(byId(parse(moved.text), 'box'), 'data-start'), '8.5');
  assert.equal(get(byId(parse(moved.file), 'title'), 'data-start'), '0');
});

test('shapes are made to measure', () => {
  assert.equal(shapePath('line', 600, 20), 'M0 10H600');
  assert.equal(shapePath('triangle', 100, 80), 'M50 0L100 80L0 80Z');
  const numbers = shapePath('star', 200, 100).match(/[\d.]+/g).map(Number);
  assert.equal(numbers.length, 20);
  assert.deepEqual([Math.min(...numbers), Math.max(...numbers)], [0, 200], 'fills its box');
  const html = newShape('arrow', { x: 0, y: 0, w: 300, h: 40 }, { start: 0, duration: 1 }, '#f00');
  const doc = parse(html);
  const again = apply(html, reshapeEdits(doc, doc.nodes[0], reshape(doc.nodes[0], 500, 60)));
  assert.match(again, /viewBox="0 0 500 60"/);
  assert.match(again, /d="M0 30H500M470 0L500 30L470 60"/);
  assert.equal(again.match(/viewbox/gi).length, 1);
  assert.equal(reshape(parse(newShape('ellipse', { x: 0, y: 0, w: 1, h: 1 }, { start: 0, duration: 1 }, 'red')).nodes[0], 5, 5), null);
});

test('a motion can be changed piece by piece', () => {
  const layer = (text) => parse(`<p data-in="${text}">`).nodes[0];
  assert.equal(changePreset(layer('rise 0.6s 0.2s expo-out word 0.05s'), false, { duration: 1 }), 'rise 1s 0.2s expo-out word 0.05s');
  assert.equal(changePreset(layer('rise 0.8s 0.2s expo-out word 0.05s'), false, { name: 'pop' }), 'pop 0.8s 0.2s word 0.05s');
  assert.equal(changePreset(layer('rise 0.8s'), false, { by: 'letter' }), 'rise 0.8s letter 0.03s');
  assert.equal(changePreset(layer('rise 0.8s'), false, { name: 'type' }), 'type 0.02s letter 0.03s');
  assert.equal(changePreset(layer('type'), false, { name: 'fade' }), 'fade 0.6s');
  assert.equal(changePreset(layer('rise'), false, { name: 'none' }), null);
  assert.equal(changePreset(parse('<p>').nodes[0], false, { name: 'wipe' }), 'wipe 0.6s');
});

test('writes elements the way a person would', () => {
  assert.equal(element('img', { src: 'a "b".png', alt: '', hidden: true, title: null }, { left: '1px', top: undefined }), '<img src="a &quot;b&quot;.png" alt="" hidden style="left: 1px" />');
});

test('finds elements again after a change', () => {
  const doc = parse(page);
  const at = (one, id) => byId(one, id).index;
  const check = (text, ids) => {
    const after = parse(text);
    const map = follow(doc, after);
    for (const id of ids) assert.equal(map.get(at(doc, id)), at(after, id), id);
    return { after, map };
  };
  check(page.replace('<video', '<p>new</p>\n<video'), ['main', 'clip', 'title', 'box', 'card']);
  check(apply(page, setAttributes(doc, byId(doc, 'title'), { 'data-in': 'pop' })), ['clip', 'title', 'box']);
  check(reorder(doc, byId(doc, 'title'), byId(doc, 'card'), true), ['clip', 'title', 'box', 'card']);
  const { map } = check(page.replace(/ *<h1.*<\/h1>\n/, ''), ['clip', 'box', 'card']);
  assert.equal(map.get(at(doc, 'title')), undefined);
  const picture = byId(doc, 'card').children[1].index;
  assert.equal(follow(doc, parse(page.replace('<p>One</p>', '<p>Two</p>'))).get(picture), picture);
});

test('shows what is inside a group', () => {
  const { doc, layer } = open();
  assert.deepEqual(partsOf(doc, layer('card')).map(({ kind, name, duration }) => [kind, name, duration]), [['text', 'One', 10], ['image', 'a.png', 10]]);
  assert.deepEqual(partsOf(doc, layer('title')), []);
});

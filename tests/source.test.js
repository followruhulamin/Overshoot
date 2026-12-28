import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annotate, apply, byId, changeStyle, difference, fromPlainText, get, innerOf, insert, lineOf, move, outer, parse, plainText, remove, setAttributes, setInner, setStyles, styleOf } from '../src/source.js';

const page = `<!doctype html>
<html lang="en">
  <head>
    <style>
      /* a > b { "quoted" } */
      .clip { position: absolute }
    </style>
  </head>
  <body>
    <!-- <div id="ghost"> is only a comment -->
    <div id="main" data-composition-id="main">
      <h1 id="title" class="clip" style="left: 40px; color: red">Hello &amp; <span>welcome</span></h1>
      <img id="logo" src='assets/images/logo.png'>
      <svg id="star" viewBox="0 0 10 10"><path d="M0 0L10 10"/><circle r="2" /></svg>
    </div>
    <script>if (1 < 2) document.write("<div id='no'></div>");</script>
  </body>
</html>
`;

test('finds the elements a browser would find', () => {
  const doc = parse(page);
  assert.deepEqual(doc.nodes.map(({ tag }) => tag), ['html', 'head', 'style', 'body', 'div', 'h1', 'span', 'img', 'svg', 'path', 'circle', 'script']);
  const main = byId(doc, 'main');
  assert.deepEqual(main.children.map((node) => get(node, 'id')), ['title', 'logo', 'star']);
  assert.equal(get(byId(doc, 'logo'), 'src'), 'assets/images/logo.png');
  assert.equal(innerOf(doc, byId(doc, 'title')), 'Hello &amp; <span>welcome</span>');
  assert.equal(byId(doc, 'ghost'), null);
  assert.equal(byId(doc, 'no'), null);
  assert.equal(lineOf(doc, byId(doc, 'logo')), 13);
});

test('copes with tags that were never closed', () => {
  const doc = parse('<ul><li>One<li>Two <b>bold</ul><p>First<p>Second<div>Block</div>');
  assert.deepEqual(doc.root.children.map(({ tag }) => tag), ['ul', 'p', 'p', 'div']);
  assert.deepEqual(doc.nodes[0].children.map((node) => innerOf(doc, node)), ['One', 'Two <b>bold']);
  const open = parse('<div><section><p>text');
  assert.deepEqual(open.nodes.map(({ end }) => end), [21, 21, 21]);
  for (const odd of ['a < b', '<', '<div', '<div class="x', '</p>', '<!--', '<br/>', '<a href=x/y>z</a>', '']) assert.doesNotThrow(() => parse(odd), odd);
  assert.equal(get(parse('<a href=x/y>z</a>').nodes[0], 'href'), 'x/y');
});

test('changes only what it has to', () => {
  const doc = parse(page);
  const title = byId(doc, 'title');
  const edits = [...setStyles(doc, title, { color: '#fff', top: '12px' }), ...setAttributes(doc, title, { 'data-start': 1.5 }), ...setAttributes(doc, byId(doc, 'logo'), { src: 'assets/images/new.png' })];
  assert.equal(
    apply(page, edits),
    page.replace('style="left: 40px; color: red"', 'style="left: 40px; color: #fff; top: 12px" data-start="1.5"').replace("src='assets/images/logo.png'", "src='assets/images/new.png'"),
  );
});

test('attributes can be added, emptied and removed', () => {
  const set = (html, changes) => {
    const doc = parse(html);
    return apply(html, setAttributes(doc, doc.nodes[0], changes));
  };
  assert.equal(set('<video src="a.mp4"></video>', { muted: '' }), '<video src="a.mp4" muted></video>');
  assert.equal(set('<video src="a.mp4" muted></video>', { muted: null }), '<video src="a.mp4"></video>');
  assert.equal(set('<video muted src="a.mp4"></video>', { muted: null, src: null }), '<video></video>');
  assert.equal(set('<p>x</p>', { title: 'a "b" & c' }), '<p title="a &quot;b&quot; &amp; c">x</p>');
  assert.equal(set("<p data-params='{\"a\":1}'>x</p>", { 'data-params': '{"a":2}' }), "<p data-params='{\"a\":2}'>x</p>");
  assert.equal(set('<p a="1" b="2">x</p>', { a: '1', b: '2', c: null }), '<p a="1" b="2">x</p>', 'nothing to do');
  assert.equal(set('<div\n  id="a"\n  class="b"\n>x</div>', { 'data-start': '0' }), '<div\n  id="a"\n  class="b"\n  data-start="0"\n>x</div>', 'keeps one attribute per line');
});

test('styles keep their order and their neighbours', () => {
  assert.equal(changeStyle('', { color: 'red' }), 'color: red');
  assert.equal(changeStyle('color:red', { left: '1px' }), 'color:red; left: 1px');
  assert.equal(changeStyle('color: red; left: 2px;', { color: null }), 'left: 2px;');
  assert.equal(changeStyle('color: red', { color: null }), '');
  assert.equal(changeStyle('background: url("a;b:c.png") center; color: red', { color: 'blue' }), 'background: url("a;b:c.png") center; color: blue');
  assert.equal(changeStyle('left: 1px; left: 2px', { left: '3px' }), 'left: 1px; left: 3px');
  assert.equal(changeStyle('--Size: 4px; color: red', { '--Size': '5px' }), '--Size: 5px; color: red');
});

test('a colour written after a shorthand wins', () => {
  assert.equal(changeStyle('background-color: red; background: blue', { 'background-color': 'green' }), 'background: blue; background-color: green');
  assert.equal(changeStyle('font: 700 40px Inter', { 'font-size': '60px' }), 'font: 700 40px Inter; font-size: 60px');
});

test('reads styles with quotes and brackets in them', () => {
  const doc = parse(`<p style="font-family: 'A; B', serif; width: calc(100% - (2px * 3)); /* note; */ color: rgb(1, 2, 3)">x</p>`);
  assert.deepEqual(styleOf(doc.nodes[0]), { 'font-family': "'A; B', serif", width: 'calc(100% - (2px * 3))', color: 'rgb(1, 2, 3)' });
});

test('text goes out and comes back', () => {
  const doc = parse('<h1>\n    One &lt;two&gt;<br />\n    three\n  </h1><h2>a <b>b</b></h2><h3></h3>');
  assert.equal(plainText(doc, doc.nodes[0]), 'One <two>\nthree');
  assert.equal(plainText(doc, doc.nodes[2]), null, 'holds more than text');
  assert.equal(plainText(doc, doc.nodes[4]), '');
  assert.equal(fromPlainText('One <two>\nthree & four'), 'One &lt;two&gt;<br />three &amp; four');
  assert.equal(apply(doc.text, setInner(doc, doc.nodes[4], 'x')).slice(-10), '<h3>x</h3>');
});

test('new elements line up with the ones around them', () => {
  const doc = parse(page);
  const main = byId(doc, 'main');
  const added = apply(page, insert(doc, main, null, '<div id="box">\n  <p>in</p>\n</div>'));
  assert.ok(added.includes('</svg>\n      <div id="box">\n        <p>in</p>\n      </div>\n    </div>'), added);
  const before = apply(page, insert(doc, main, byId(doc, 'logo'), '<p>x</p>'));
  assert.ok(before.includes('</h1>\n      <p>x</p>\n      <img'), before);
  const empty = parse('  <div id="a"></div>');
  assert.equal(apply(empty.text, insert(empty, empty.nodes[0], null, '<p>x</p>')), '  <div id="a">\n    <p>x</p>\n  </div>');
});

test('taking an element out leaves no empty line', () => {
  const doc = parse(page);
  const without = apply(page, remove(doc, byId(doc, 'logo')));
  assert.equal(without, page.replace("      <img id=\"logo\" src='assets/images/logo.png'>\n", ''));
  const inline = parse('<p>a <b>b</b> c</p>');
  assert.equal(apply(inline.text, remove(inline, inline.nodes[1])), '<p>a  c</p>');
});

test('elements can change places', () => {
  const order = (text) => byId(parse(text), 'main').children.map((node) => get(node, 'id'));
  const doc = parse(page);
  const [main, title, logo, star] = ['main', 'title', 'logo', 'star'].map((id) => byId(doc, id));
  assert.deepEqual(order(apply(page, move(doc, title, main, null))), ['logo', 'star', 'title']);
  assert.deepEqual(order(apply(page, move(doc, star, main, title))), ['star', 'title', 'logo']);
  assert.deepEqual(move(doc, title, main, logo), [], 'already there');
  assert.deepEqual(move(doc, star, main, null), [], 'already last');
  assert.equal(outer(doc, star), '<svg id="star" viewBox="0 0 10 10"><path d="M0 0L10 10"/><circle r="2" /></svg>');
});

test('two changes to one place are refused', () => {
  assert.throws(() => apply('abc', [{ from: 0, to: 2, text: '' }, { from: 1, to: 3, text: '' }]));
});

test('numbers the elements and changes nothing else', () => {
  const doc = parse(page);
  const marked = annotate(doc);
  assert.ok(marked.includes('<h1 data-os="5" id="title"'));
  assert.ok(marked.includes('<script data-os="11">if (1 < 2) document.write("<div id=\'no\'>'));
  assert.equal(marked.replace(/ data-os="\d+"/g, ''), page);
});

test('sees what changed between two versions', () => {
  const doc = parse(page);
  const changed = (text) => difference(doc, parse(text));
  assert.deepEqual(changed(page), []);
  assert.deepEqual(changed(page.replace('left: 40px', 'left: 50px').replace('id="logo" ', 'id="logo" alt="" ')), [
    { index: 5, attrs: { style: 'left: 50px; color: red' } },
    { index: 7, attrs: { alt: '' } },
  ]);
  assert.deepEqual(changed(page.replace('Hello', 'Bye')), [{ index: 5, inner: 'Bye &amp; <span data-os="6">welcome</span>' }]);
  assert.deepEqual(changed(page.replace('welcome', 'there')), [{ index: 6, inner: 'there' }]);
  assert.deepEqual(changed(page.replace('.clip {', '.clip, .x {'))?.map(({ index }) => index), [2]);
  assert.deepEqual(changed(page.replace('      <img', '\n\n      <img')), [], 'empty lines do not show');
  assert.equal(changed(page.replace('1 < 2', '2 < 1')), null, 'scripts only run once');
  assert.equal(changed(page.replace('data-composition-id="main"', 'data-composition-id="other"')), null, 'only counts when the page loads');
});

test('sees which elements came and went', () => {
  const doc = parse(page);
  const changed = (text) => difference(doc, parse(text));
  const [title, logo] = [byId(doc, 'title'), byId(doc, 'logo')];
  assert.deepEqual(changed(apply(page, remove(doc, logo))), [{ at: 7, gone: 1 }]);
  assert.deepEqual(changed(apply(page, insert(doc, title.parent, logo, '<p id="new">A <b>b</b></p>'))), [
    { at: 7, come: 2, html: '<p data-os="7" id="new">A <b data-os="8">b</b></p>', parent: 4, before: 9 },
  ]);
  assert.deepEqual(changed(apply(page, insert(doc, title.parent, null, '<p id="new">A</p>')))?.[0], { at: 11, come: 1, html: '<p data-os="11" id="new">A</p>', parent: 4, before: null });
  assert.deepEqual(changed(page.replace('<span>welcome</span>', 'welcome')), [{ at: 6, gone: 1 }, { index: 5, inner: 'Hello &amp; welcome' }]);
  assert.equal(changed(page.replace('<img', '<script>1</script><img')), null, 'a new script has to run');
  assert.equal(changed(page.replace('<img', '<b></b><img').replace('<circle', '<path/><circle')), null, 'in two places');
});

/** Does to a page, as text, what the stage does to the real one. */
function patched(marked, changes) {
  const numbered = (doc, index) => doc.nodes.find((node) => get(node, 'data-os') === String(index));
  const renumber = (text, from, by) => text.replace(/ data-os="(\d+)"/g, (whole, index) => (Number(index) >= from ? ` data-os="${Number(index) + by}"` : whole));
  for (const change of changes) {
    if ('gone' in change) {
      for (let index = change.at; index < change.at + change.gone; index++) {
        const doc = parse(marked);
        const node = numbered(doc, index);
        if (node) marked = apply(marked, remove(doc, node));
      }
      marked = renumber(marked, change.at + change.gone, -change.gone);
    } else if ('html' in change) {
      marked = renumber(marked, change.at, change.come);
      const doc = parse(marked);
      marked = apply(marked, insert(doc, numbered(doc, change.parent), change.before === null ? null : numbered(doc, change.before), change.html));
    } else {
      let doc = parse(marked);
      marked = apply(marked, setAttributes(doc, numbered(doc, change.index), change.attrs ?? {}));
      doc = parse(marked);
      if (change.inner !== undefined) marked = apply(marked, setInner(doc, numbered(doc, change.index), change.inner));
    }
  }
  return marked;
}

test('elements that traded places need a new page', () => {
  const doc = parse('<div id="main"><div id="a" data-three="a.js"></div><div id="b"></div></div>');
  const swapped = parse('<div id="main"><div id="b"></div><div id="a" data-three="a.js"></div></div>');
  assert.equal(difference(doc, swapped), null);
  // Another name for the same thing is only another attribute.
  const renamed = parse('<div id="main"><div id="first" data-three="a.js"></div><div id="b"></div></div>');
  assert.deepEqual(difference(doc, renamed), [{ index: doc.nodes.findIndex((node) => get(node, 'id') === 'a'), attrs: { id: 'first' } }]);
});

test('a patched page is the same as a new one', () => {
  let seed = 7;
  const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  const shape = (text) => parse(text).nodes.map((node) => `${node.parent.index} ${node.tag} ${node.attrs.map(({ name, value }) => `${name}=${value}`).sort()}`).join('\n');
  const bare = (text) => text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  let patches = 0;
  for (let round = 0; round < 400; round++) {
    const layers = Array.from({ length: 1 + random(5) }, (_, i) => ['<p id="a#">x <b>y</b></p>', '<div id="a#"><i></i><img src="#.png"></div>', '<svg id="a#"><path d="M0 0"/></svg>', '<div>same</div>'][random(4)].replaceAll('#', i));
    const before = `<style>p{}</style>\n<div data-composition-id="x">\n  ${layers.join('\n  ')}\n  <script>1</script>\n</div>\n<footer>end</footer>`;
    const doc = parse(before);
    const root = doc.nodes[1];
    const nodes = root.children.slice(0, -1);
    const one = nodes[random(nodes.length)];
    const edits = [
      () => remove(doc, one),
      () => insert(doc, root, one, '<p id="new">n<b>e</b>w</p>'),
      () => insert(doc, root, root.children.at(-1), '<div id="new"></div>\n<div id="newer"><b></b></div>'),
      () => [...remove(doc, one), ...setAttributes(doc, root, { 'data-duration': '9' })],
      () => setStyles(doc, one, { left: `${random(9)}px` }),
    ][random(5)]();
    const after = apply(before, edits);
    const changes = difference(doc, parse(after));
    if (!changes) continue;
    patches++;
    const [done, wanted] = [patched(annotate(doc), changes), annotate(parse(after))];
    assert.equal(shape(done), shape(wanted), `${before}\n->\n${after}`);
    assert.equal(bare(done), bare(wanted));
  }
  assert.ok(patches > 390, `${patches} of 400 without loading the page again`);
});

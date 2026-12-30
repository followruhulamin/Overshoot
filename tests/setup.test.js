import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { check } from '../src/check.js';
import { readComposition } from '../src/layers.js';
import { composition, fileName, fill, guide, mainOf, projectFiles, slug, TEMPLATES } from '../src/setup.js';

const read = (name) => readFile(new URL(`../src/templates/${name}`, import.meta.url), 'utf8');
const templates = Object.fromEntries(await Promise.all(TEMPLATES.map(async (name) => [name, await read(name)])));
const wish = { name: 'Fish & "Chips"', width: 1080, height: 1920, fps: 25, duration: 12 };

test('a new project has everything and nothing is left to fill in', () => {
  const files = new Map(projectFiles(templates, wish, { main: 'index.html', isNew: true }));
  assert.deepEqual([...files.keys()], ['.overshoot/overshoot.json', 'AGENTS.md', 'CLAUDE.md', 'script/script.md', 'index.html']);
  assert.deepEqual(JSON.parse(files.get('.overshoot/overshoot.json')), { overshoot: 1, name: wish.name, main: 'index.html' });
  for (const [path, text] of files) assert.doesNotMatch(text, /\{\{\w+\}\}/, path);
  const comp = readComposition(files.get('index.html'));
  assert.deepEqual([comp.width, comp.height, comp.fps, comp.duration, comp.layers[0].name], [1080, 1920, 25, 12, wish.name]);
  assert.deepEqual(check(files.get('index.html')), []);
});

test('a folder that already has a composition keeps it', () => {
  assert.deepEqual(mainOf(['compositions/a.html', 'index.html'], ['index.html']), { main: 'index.html', isNew: false });
  assert.deepEqual(mainOf(['compositions/a.html', 'film.html'], ['film.html']), { main: 'film.html', isNew: false });
  assert.deepEqual(mainOf(['compositions/a.html'], ['compositions']), { main: 'index.html', isNew: true });
  assert.deepEqual(mainOf([], ['Index.html']), { main: 'video.html', isNew: true }, 'a website is not a video');
  assert.equal(projectFiles(templates, wish, { main: 'index.html', isNew: false }).length, 4);
});

test('the guide leaves the words of others alone', () => {
  const fresh = fill(templates['AGENTS.md'], { name: 'A', main: 'index.html' });
  assert.equal(guide(null, fresh), fresh);
  assert.equal(guide('  \n', fresh), fresh);
  const mine = '# My rules\n\nAlways use red.\n';
  const both = guide(mine, fresh);
  assert.ok(both.startsWith('# My rules\n\nAlways use red.\n\n<!-- overshoot:start'));
  assert.equal(guide(both, fresh), both, 'nothing to do the second time');
  const newer = guide(`${both}\nMore of mine.`, fresh.replace('# A', '# B'));
  assert.ok(newer.includes('# B') && !newer.includes('# A\n') && newer.endsWith('More of mine.'));
});

test('the examples in the guide are right', () => {
  const guideText = templates['AGENTS.md'];
  const example = /```html\n(<!doctype html>[\s\S]*?)```/.exec(guideText)[1];
  assert.deepEqual(check(example), []);
  const comp = readComposition(example);
  assert.equal(comp.layers.length, 3);
  // Every small example stands in a composition of its own.
  const pieces = [...guideText.matchAll(/```html\n(?!<!doctype)([\s\S]*?)```/g)].map(([, html]) => html.replaceAll('…', ''));
  assert.ok(pieces.length >= 7);
  for (const html of pieces) {
    const problems = check(`<div data-composition-id="x" data-width="10" data-height="10" data-duration="9">\n${html}\n</div>`).filter(({ text }) => !/already used|never shows/.test(text));
    assert.deepEqual(problems, [], html);
  }
});

test('names become ids', () => {
  assert.equal(slug('Opening shot!'), 'opening-shot');
  assert.equal(slug('3 – Über uns'), 'c3-uber-uns');
  assert.equal(slug('নাম'), 'composition');
  assert.equal(fileName('আমার ভিডিও 1'), 'আমার-ভিডিও-1');
  assert.equal(fileName('../Größe / 2'), 'größe-2');
  assert.equal(fileName('?'), 'untitled');
});

test('a new composition is one', async () => {
  const text = composition(await read('composition.html.txt'), { name: 'Name <tag>', width: 800, height: 600, fps: 30, duration: 4 });
  const comp = readComposition(text);
  assert.deepEqual([comp.id, comp.width, comp.duration, comp.layers.length], ['name-tag', 800, 4, 0]);
  assert.deepEqual(check(text), []);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentMessage, clock, closeUp, grid, outputScale, pickFrames, pictures, rate, reviewMarkdown } from '../src/review.js';

const video = {
  name: 'product-video-v3.mp4',
  path: '/Volumes/Videos/product-video-v3.mp4',
  width: 1920,
  height: 1080,
  times: Array.from({ length: 2760 }, (_, i) => i / 30),
  end: 92,
  fps: 30,
  variable: false,
};
const comment = (more) => ({ at: 372, start: 372, end: 372, shape: { x: 1412, y: 318 }, text: 'Move it left.', must: true, ...more });

test('times are easy to read and never show 60 seconds', () => {
  assert.equal(clock(0), '00:00.00');
  assert.equal(clock(12.4), '00:12.40');
  assert.equal(clock(59.999), '01:00.00');
  assert.equal(clock(3723.4), '1:02:03.40');
});

test('frame rates are written the way video people write them', () => {
  assert.deepEqual([30, 30000 / 1001, 24000 / 1001].map(rate), ['30 fps', '29.97 fps', '23.976 fps']);
});

test('a comment says when, where and what, and links its pictures', () => {
  const text = reviewMarkdown(video, [comment()]);
  assert.match(text, /^# Review: product-video-v3\.mp4\n/);
  assert.match(text, /Video: \/Volumes\/Videos\/product-video-v3\.mp4\nFormat: 1920×1080, 30 fps, 01:32\.00 long\nComments: 1 \(1 must fix\)/);
  assert.match(text, /## 1\. 00:12\.40, frame 372 \(must fix\)\n\nSpot: x 1412, y 318\n\n> Move it left\.\n\n!\[Full frame\]\(01-full\.png\)\n!\[Close-up\]\(01-close\.png\)\n$/);
  assert.doesNotMatch(text, /-frames\.png/, 'only explains pictures that are there');
});

test('a stretch of time names both ends and the frame that was marked', () => {
  const text = reviewMarkdown(video, [comment({ at: 640, start: 600, end: 645, shape: { x: 10, y: 20, w: 300, h: 90 }, must: false })]);
  assert.match(text, /## 1\. 00:20\.00 to 00:21\.50, frames 600 to 645 \(nice to have\)/);
  assert.match(text, /Area: x 10, y 20, 300 wide, 90 high, marked at 00:21\.33 \(frame 640\)/);
  assert.match(text, /\(01-full\.png\)[^]*\(01-close\.png\)[^]*\(01-frames\.png\)/);
});

test('says so when the pictures are smaller than the video', () => {
  assert.match(reviewMarkdown({ ...video, width: 3840, height: 2160 }, [comment()]), /whole frame, reduced to 1920×1080\. The pink mark/);
  assert.doesNotMatch(reviewMarkdown(video, [comment()]), /reduced/);
});

test('comments without a spot only get the pictures that help', () => {
  assert.deepEqual(pictures(comment({ shape: null })), ['full']);
  assert.deepEqual(pictures(comment({ shape: null, start: 1, end: 9 })), ['frames']);
  assert.doesNotMatch(reviewMarkdown(video, [comment({ shape: null })]), /pink|Spot/);
});

test('text in a comment cannot break the layout', () => {
  const text = reviewMarkdown(video, [comment({ text: '# Big\n\n## 2. not a comment' })]);
  assert.match(text, /\n> # Big\n>\n> ## 2\. not a comment\n/);
  assert.equal(text.match(/^## /gm).length, 1);
});

test('without a dependable frame rate the agent is told to go by time', () => {
  assert.match(reviewMarkdown({ ...video, variable: true }, [comment()]), /about 30 fps, variable[^]*Go by the times/);
  const unknown = reviewMarkdown({ ...video, fps: null }, [comment()]);
  assert.match(unknown, /frame rate unknown[^]*go by the times/);
  assert.match(unknown, /## 1\. 00:12\.40 \(must fix\)/);
});

test('the message for the agent has both full paths', () => {
  const message = agentMessage(video, [comment(), comment()], '/Volumes/Videos/product-video-v3_review');
  assert.match(message, /2 comments/);
  assert.match(message, /\/Volumes\/Videos\/product-video-v3_review\/review\.md/);
  assert.match(message, /\/Volumes\/Videos\/product-video-v3\.mp4/);
});

test('close-ups surround the spot and stay inside the frame', () => {
  assert.deepEqual(closeUp({ x: 960, y: 540 }, 1920, 1080), { x: 640, y: 360, w: 640, h: 360 });
  assert.deepEqual(closeUp({ x: 0, y: 0 }, 1920, 1080), { x: 0, y: 0, w: 640, h: 360 });
  assert.deepEqual(closeUp({ x: 1919, y: 1079 }, 1920, 1080), { x: 1280, y: 720, w: 640, h: 360 });
  assert.deepEqual(closeUp({ x: 0, y: 0, w: 1920, h: 1080 }, 1920, 1080), { x: 0, y: 0, w: 1920, h: 1080 });
  const box = { x: 900, y: 500, w: 400, h: 100 };
  const around = closeUp(box, 1920, 1080);
  assert.ok(around.x < box.x && around.y < box.y && around.x + around.w > box.x + box.w && around.y + around.h > box.y + box.h);
});

test('small pictures are enlarged, big ones are shrunk', () => {
  assert.equal(outputScale(640, 360, { atLeast: 1280 }), 2);
  assert.equal(outputScale(200, 100, { atLeast: 1280 }), 3);
  assert.equal(outputScale(1920, 1080), 1);
  assert.equal(outputScale(3840, 2160), 0.5);
});

test('a contact sheet covers the whole stretch', () => {
  assert.deepEqual(pickFrames(600, 645), [600, 606, 611, 617, 623, 628, 634, 639, 645]);
  assert.deepEqual(pickFrames(10, 12), [10, 11, 12]);
  assert.deepEqual(pickFrames(10, 10), [10]);
  assert.deepEqual(grid(9, 1920, 1080), { columns: 3, rows: 3 });
  assert.deepEqual(grid(9, 1080, 1920), { columns: 5, rows: 2 });
  assert.deepEqual(grid(2, 1920, 1080).rows * grid(2, 1920, 1080).columns, 2);
});

test('comments on a composition name the element and its line', () => {
  const comp = { ...video, name: 'index.html', path: '/Films/launch/index.html', project: '/Films/launch' };
  const about = { file: 'index.html', line: 14, tag: 'h1', id: 'title', words: 'Good morning' };
  const text = reviewMarkdown(comp, [comment({ about }), comment({ about: { file: 'compositions/end.html', tag: 'div', id: null, words: '' } })]);
  assert.match(text, /^# Review: index\.html\n\nComposition: \/Films\/launch\/index\.html\n/);
  assert.match(text, /Spot: x 1412, y 318\n\nElement: `<h1 id="title">` in index\.html, line 14, “Good morning”\n\n> Move it left\./);
  assert.match(text, /Element: `<div>` in compositions\/end\.html\n/);
  const message = agentMessage(comp, [comment()], '/Films/launch/review/index.html_review');
  assert.match(message, /AGENTS\.md/);
  assert.match(message, /read \/Films\/launch\/review\/index\.html_review\/review\.md\nIt has one comment\./);
});

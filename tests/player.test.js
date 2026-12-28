import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Player, middleOf } from '../src/player.js';

/** Stands in for the <video>. Jumps finish only when the test says so. */
class FakeVideo extends EventTarget {
  paused = true;
  asked = [];
  #time = 0;
  get currentTime() {
    return this.#time;
  }
  set currentTime(time) {
    this.#time = time;
    this.asked.push(time);
  }
  requestVideoFrameCallback(call) {
    this.draw = (mediaTime) => call(0, { mediaTime });
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  run(time) {
    this.#time = time;
  }
  arrive() {
    this.dispatchEvent(new Event('seeked'));
  }
}

const thirty = Array.from({ length: 90 }, (_, i) => i / 30);
function setUp() {
  const video = new FakeVideo();
  const player = new Player(video);
  player.load(thirty, 3);
  video.arrive();
  video.asked.length = 0;
  return { video, player };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('finds the frame for a time, also right on the edge', () => {
  const { player } = setUp();
  assert.deepEqual([0, 0.0333, 1 / 30, 1.999, 2, 2.99, 99].map((time) => player.frameAt(time)), [0, 1, 1, 60, 60, 89, 89]);
});

test('jumps to the middle of a frame', async () => {
  const { video, player } = setUp();
  const shown = player.show(12);
  near(video.asked[0], 12.5 / 30);
  video.arrive();
  await shown;
  assert.equal(player.frame, 12);
  near(middleOf(player, 89), (89 / 30 + 3) / 2);
});

test('while a jump is running only the newest request counts', async () => {
  const { video, player } = setUp();
  const all = [5, 6, 7, 8].map((frame) => player.show(frame));
  assert.equal(video.asked.length, 1);
  video.arrive();
  assert.equal(video.asked.length, 2);
  near(video.asked[1], 8.5 / 30);
  video.arrive();
  await Promise.all(all);
  assert.equal(player.frame, 8);
});

test('stays inside the video', () => {
  const { player } = setUp();
  player.show(-3);
  assert.equal(player.frame, 0);
  player.show(500);
  assert.equal(player.frame, 89);
});

test('a pause ends on one exact frame, whatever the clock says', async () => {
  const { video, player } = setUp();
  await player.play();
  video.run(0.6); // the clock lags behind ...
  video.draw(21 / 30); // ... the last frame that was drawn
  const paused = player.pause();
  assert.equal(player.frame, 21);
  near(video.asked[0], 21.5 / 30);
  video.arrive();
  await paused;
});

test('works from the clock when the video never reports a drawn frame', () => {
  const { video, player } = setUp();
  player.play();
  video.run(1.01);
  player.pause();
  assert.equal(player.frame, 30);
});

test('an old report does not pull a new jump back', () => {
  const { video, player } = setUp();
  video.draw(80 / 30);
  player.show(3);
  video.arrive();
  video.dispatchEvent(new Event('pause'));
  assert.equal(player.frame, 3);
});

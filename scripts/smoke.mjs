// Renders a small project with the finished app, and looks closely at what comes out:
//
//   node scripts/smoke.mjs <the app> [folder with ffmpeg and ffprobe]
//
// It works on a Mac and on Windows. The project is made in a temporary folder and stays there.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const app = resolve(process.argv[2]);
const tool = (name) => (process.argv[3] ? join(resolve(process.argv[3]), name) : name);
// A name with a space and with letters that are not in ASCII.
const root = join(mkdtempSync(join(tmpdir(), 'overshoot-')), 'Smöke test');
const assets = join(root, 'assets');
mkdirSync(assets, { recursive: true });
mkdirSync(join(root, '.overshoot'));
writeFileSync(join(root, '.overshoot/overshoot.json'), JSON.stringify({ name: 'Smoke test', main: 'index.html' }));
const [W, H] = [640, 360];

const page = (id, length, inside) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <style>#${id} { background: #1c7ed6; } div { position: absolute; }</style>
  </head>
  <body>
    <div id="${id}" data-composition-id="${id}" data-width="${W}" data-height="${H}" data-fps="30" data-duration="${length}">
${inside}
    </div>
  </body>
</html>
`;
// Every frame has a grey of its own in the left half: 40, 46, 52 and so on.
writeFileSync(join(root, 'clip.html'), page('clip', 1, '      <div id="grey" data-animate="background-color: 0s rgb(40 40 40), 1s rgb(220 220 220) linear" style="left: 0px; top: 0px; width: 320px; height: 360px"></div>'));
writeFileSync(join(root, 'clear.html'), page('clear', 0.5, '      <div id="red" style="left: 320px; top: 0px; width: 320px; height: 360px; background: rgb(255 0 0 / 0.5)"></div>').replace('background: #1c7ed6', 'background: transparent'));
writeFileSync(
  join(root, 'index.html'),
  page('index', 2, `      <video id="film" src="assets/clip.mov" data-start="0.5" style="position: absolute; left: 0px; top: 0px"></video>
      <audio id="tone" src="assets/tone.wav" data-start="1"></audio>
      <div id="words" style="left: 340px; top: 20px; width: 280px; color: #fff; font: 700 40px Arial">Hello</div>`),
);

const RATE = 48000;
const wav = Buffer.alloc(44 + RATE * 2);
wav.write('RIFF', 0), wav.writeUInt32LE(36 + RATE * 2, 4), wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16), wav.writeUInt16LE(1, 20), wav.writeUInt16LE(1, 22), wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE * 2, 28), wav.writeUInt16LE(2, 32), wav.writeUInt16LE(16, 34), wav.write('data', 36), wav.writeUInt32LE(RATE * 2, 40);
for (let i = 0; i < RATE; i++) wav.writeInt16LE(Math.round(Math.sin((i * 440 * 2 * Math.PI) / RATE) * 16000), 44 + i * 2);
writeFileSync(join(assets, 'tone.wav'), wav);

/** Runs the app, and does not wait forever. */
const run = (...args) =>
  new Promise((done, failed) => {
    const began = performance.now();
    const child = spawn(app, [...args, '--project', root]);
    const late = setTimeout(() => child.kill(), 150_000);
    let [said, wrong] = ['', ''];
    child.stdout.on('data', (data) => (said += data));
    child.stderr.on('data', (data) => (wrong += data));
    child.on('error', failed);
    child.on('close', (code) => {
      clearTimeout(late);
      console.log(`${args.join(' ')}: ${code}, ${((performance.now() - began) / 1000).toFixed(1)} s`);
      if (code !== 0) failed(new Error(`${args.join(' ')} ended with ${code}\n${said}\n${wrong}`));
      else done(said);
    });
  });
const ask = (name, args) => {
  const { status, stdout, stderr, error } = spawnSync(tool(name), args, { maxBuffer: 1 << 30 });
  assert.equal(status, 0, `${name}: ${error ?? stderr}`);
  return stdout;
};
/** The newest file in `render/` with this ending. */
const made = (name) => {
  const file = readdirSync(join(root, 'render')).find((file) => file.startsWith(name));
  assert.ok(file, `render/${name}…`);
  return join(root, 'render', file);
};
const pixelsOf = (file) => {
  const all = ask('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-']);
  const size = W * H * 4;
  assert.equal(all.length % size, 0);
  return Array.from({ length: all.length / size }, (_, i) => all.subarray(i * size, (i + 1) * size));
};
const at = (frame, x, y) => [...frame.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
const near = (found, wanted, by, what) => assert.ok(found.every((value, i) => Math.abs(value - wanted[i]) <= by), `${what}: ${found} and not ${wanted}`);
const BLUE = [0x1c, 0x7e, 0xd6, 255];
const grey = (frame) => Array(3).fill(40 + frame * 6);

// The clip first: the other composition shows it.
await run('render', 'clip.html', '--format', 'prores', '--name', 'clip');
const clip = pixelsOf(made('clip'));
assert.equal(clip.length, 30);
clip.forEach((frame, i) => {
  near(at(frame, 100, 100).slice(0, 3), grey(i), 3, `clip ${i}`);
  near(at(frame, 500, 100), BLUE, 3, `clip ${i}`);
});
writeFileSync(join(assets, 'clip.mov'), readFileSync(made('clip')));

for (const format of ['h264', 'hevc']) {
  await run('render', 'index.html', '--format', format, '--name', format);
  const frames = pixelsOf(made(format));
  assert.equal(frames.length, 60, format);
  frames.forEach((frame, i) => {
    const inside = i >= 15 && i < 45;
    near(at(frame, 100, 200).slice(0, 3), inside ? grey(i - 15) : BLUE, 5, `${format} ${i}`);
    near(at(frame, 600, 300), BLUE, 4, `${format} ${i}`);
  });
  assert.ok(frames[0].some((value, i) => i % 4 === 0 && value > 240), 'there is text');
  const sound = ask('ffmpeg', ['-v', 'error', '-i', made(format), '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-']);
  const loud = (from, to) => {
    let most = 0;
    for (let i = Math.round(from * RATE); i < to * RATE; i++) most = Math.max(most, Math.abs(sound.readInt16LE(i * 2)));
    return most / 32768;
  };
  assert.ok(loud(0, 0.95) < 0.01 && Math.abs(loud(1.1, 1.9) - 0.488) < 0.05, `sound: ${loud(0, 0.95)}, ${loud(1.1, 1.9)}`);
}

await run('render', 'clear.html', '--format', 'prores-alpha', '--name', 'clear');
const clear = pixelsOf(made('clear'));
assert.equal(clear.length, 15);
assert.ok(at(clear[3], 100, 100)[3] <= 1 && Math.abs(at(clear[3], 500, 100)[3] - 128) <= 2, `${at(clear[3], 100, 100)} ${at(clear[3], 500, 100)}`);

await run('render', 'clip.html', '--format', 'gif', '--name', 'moving');
near(at(pixelsOf(made('moving'))[2], 500, 100), BLUE, 4, 'gif');
await run('render', 'index.html', '--format', 'mp3', '--name', 'sound');
const [codec, length] = String(ask('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,duration', '-of', 'csv=p=0', made('sound')])).trim().split(',');
// Encoders put a little silence around it, or take a little off.
assert.ok(codec === 'mp3' && Math.abs(length - 2) < 0.06, `${codec}, ${length}`);

const picture = (await run('look', 'index.html', '1')).trim().split(/\r?\n/).find((line) => /\.(png|jpe?g)$/i.test(line));
assert.ok(picture, 'look prints a path');
const seen = ask('ffmpeg', ['-v', 'error', '-i', resolve(root, picture.trim()), '-vf', `scale=${W}:${H}:flags=neighbor`, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-']);
near(at(seen, 600, 300), BLUE, 3, 'look');
near(at(seen, 100, 200).slice(0, 3), grey(15), 4, 'look');
await run('check');
console.log(`All good. The project is in ${root}`);

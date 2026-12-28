// Makes the pictures of a review. Every frame comes from the Mac side, which can fetch exact
// frames. A picture taken from the <video> in the window may still hold an older frame.

import { drawMark } from './marks.js';
import { middleOf } from './player.js';
import { clock, closeUp, grid, outputScale, pickFrames, pictureName, pictures } from './review.js';

const { invoke } = window.__TAURI__.core;

function blank(width, height) {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [Math.round(width), Math.round(height)];
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  return context;
}

/** One frame on a canvas. `longest` limits the longer side, 0 keeps the full size. A composition
    brings a `grab` of its own, because there is no file to take the frame from. A `quick` one may be
    from a moment nearby. */
export async function grab(video, frame, longest = 0, quick = false) {
  if (video.grab) return video.grab(frame, longest);
  const bytes = await invoke('grab_frame', { time: middleOf(video, frame), longest, quick });
  const head = new DataView(bytes);
  const [width, height, time] = [head.getUint32(0, true), head.getUint32(4, true), head.getFloat64(8, true)];
  // The first frame of a trimmed clip may have started before the cut.
  const right = quick || !video.fps || Math.abs(time - video.times[frame]) < 0.002 || (frame === 0 && time < video.times[0]);
  if (!right) throw new Error(`The picture at ${clock(video.times[frame])} shows another moment.`);
  const context = blank(width, height);
  context.putImageData(new ImageData(new Uint8ClampedArray(bytes, 16), width, height), 0, 0);
  return context.canvas;
}

/** Copies a part of a picture onto a canvas of its own. */
function cut(source, { x, y, w, h }, scale) {
  const context = blank(w * scale, h * scale);
  context.drawImage(source, x, y, w, h, 0, 0, context.canvas.width, context.canvas.height);
  return context;
}

const painters = {
  async full(video, comment, number, frame) {
    const scale = outputScale(video.width, video.height);
    const context = cut(await frame(), { x: 0, y: 0, w: video.width, h: video.height }, scale);
    const unit = Math.max(context.canvas.width, context.canvas.height) / 960;
    if (comment.shape) drawMark(context, comment.shape, number, { scale, unit });
    return context;
  },

  async close(video, comment, number, frame) {
    const area = closeUp(comment.shape, video.width, video.height);
    return cut(await frame(), area, outputScale(area.w, area.h, { atLeast: 1280 }));
  },

  /** Up to nine moments side by side, each with its time below it. */
  async frames(video, comment) {
    const picked = pickFrames(comment.start, comment.end);
    const { columns, rows } = grid(picked.length, video.width, video.height);
    const [gap, label] = [12, 36];
    const room = { w: (1920 - gap) / columns - gap, h: (1920 - gap) / rows - gap - label };
    const scale = Math.min(room.w / video.width, room.h / video.height, 1);
    const [w, h] = [Math.round(video.width * scale), Math.round(video.height * scale)];
    const context = blank(columns * (w + gap) + gap, rows * (h + label + gap) + gap);
    context.fillStyle = '#1b1b1b';
    context.fillRect(0, 0, context.canvas.width, context.canvas.height);
    context.fillStyle = '#fff';
    context.font = '600 20px system-ui';
    context.textBaseline = 'middle';
    for (const [i, number] of picked.entries()) {
      const [x, y] = [gap + (i % columns) * (w + gap), gap + Math.floor(i / columns) * (h + label + gap)];
      context.drawImage(await grab(video, number, Math.max(w, h)), x, y, w, h);
      const text = clock(video.times[number]) + (video.fps ? `, frame ${number}` : '');
      context.fillText(text, x + 2, y + h + label / 2, w - 4);
    }
    return context;
  },
};

/** Makes all pictures of one comment and hands them over one by one as PNG bytes. */
export async function takePictures(video, comment, index, save) {
  let kept; // the full frame is used twice, so fetch it once
  const frame = () => (kept ??= grab(video, comment.at));
  for (const kind of pictures(comment)) {
    const { canvas } = await painters[kind](video, comment, index + 1, frame);
    const png = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    if (!png) throw new Error('A picture could not be made.');
    await save(pictureName(index, kind), new Uint8Array(await png.arrayBuffer()));
  }
}

/** The small picture in the list: the spot itself, or the whole frame when nothing was marked. */
export async function thumbnail(video, comment) {
  const whole = { x: 0, y: 0, w: video.width, h: video.height };
  const area = comment.shape ? closeUp(comment.shape, video.width, video.height) : whole;
  const scale = outputScale(area.w, area.h, { atMost: 600 });
  // No larger than it has to be: a whole frame of 4K is 33 MB.
  const longest = Math.max(video.width, video.height);
  const picture = await grab(video, comment.at, scale < 1 ? Math.ceil(longest * scale) : 0);
  const size = Math.max(picture.width, picture.height) / longest;
  const context = cut(picture, { x: area.x * size, y: area.y * size, w: area.w * size, h: area.h * size }, scale / size);
  const jpeg = await new Promise((done) => context.canvas.toBlob(done, 'image/jpeg', 0.85));
  return URL.createObjectURL(jpeg);
}

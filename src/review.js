// What the AI agent gets: the text of review.md, the message to paste, and which parts of
// the video each picture shows. No screen and no files here, so all of it can be tested.

/** 12.4 → "00:12.40", 3723.4 → "1:02:03.40" */
export function clock(seconds) {
  const total = Math.round(seconds * 100);
  const two = (value) => String(value).padStart(2, '0');
  const [hours, minutes] = [Math.floor(total / 360000), Math.floor(total / 6000) % 60];
  const rest = `${two(minutes)}:${two(Math.floor(total / 100) % 60)}.${two(total % 100)}`;
  return hours ? `${hours}:${rest}` : rest;
}

/** 29.97002997 → "29.97 fps" */
export const rate = (fps) => `${Number(fps.toFixed(3))} fps`;

export const isStretch = (comment) => comment.end > comment.start;

/** The pictures saved with a comment. */
export function pictures(comment) {
  if (comment.shape) return isStretch(comment) ? ['full', 'close', 'frames'] : ['full', 'close'];
  return isStretch(comment) ? ['frames'] : ['full'];
}

export const pictureName = (index, kind) => `${String(index + 1).padStart(2, '0')}-${kind}.png`;

const CAPTIONS = { full: 'Full frame', close: 'Close-up', frames: 'Frames from start to end' };

/**
 * @param video { name, path, width, height, times, end, fps, variable }. `fps` is null when unknown.
 * A composition has `project` too, the folder it is in.
 * @param comments sorted, each { at, start, end, shape, text, must } with frame numbers. In a
 * composition `about` tells which element is meant: { file, line, tag, id, words }
 */
export function reviewMarkdown(video, comments) {
  const must = comments.filter((comment) => comment.must).length;
  const nice = comments.length - must;
  const used = new Set(comments.flatMap(pictures));
  const pointed = comments.some((comment) => comment.shape);
  const counts = [must && `${must} must fix`, nice && `${nice} nice to have`].filter(Boolean).join(', ');
  const scale = outputScale(video.width, video.height);
  const reduced = scale < 1 ? `, reduced to ${Math.round(video.width * scale)}×${Math.round(video.height * scale)}` : '';
  const speed = !video.fps ? 'frame rate unknown' : video.variable ? `about ${rate(video.fps)}, variable` : rate(video.fps);

  const notes = [
    !video.fps
      ? 'The frame rate could not be read, so go by the times.'
      : video.variable
        ? 'The frame rate is not constant. Go by the times. The frame numbers count the frames stored in the file.'
        : 'Frame numbers start at 0, so the first frame of the video is frame 0.',
    pointed && 'Spots are in video pixels, measured from the top left corner of the picture.',
    used.has('full') && `\`-full.png\` is the whole frame${reduced}.` + (pointed ? ' The pink mark shows the spot. It is not part of the video.' : ''),
    used.has('close') && '`-close.png` is a close-up of the same spot, without the mark.',
    used.has('frames') && '`-frames.png` shows the video from the start to the end of that part. Read it left to right, then down.',
    video.project && 'Lines were counted when this review was saved. Look for the element itself when the file has changed since.',
  ];

  return [
    `# Review: ${video.name}`,
    '',
    `${video.project ? 'Composition' : 'Video'}: ${video.path}`,
    `Format: ${video.width}×${video.height}, ${speed}, ${clock(video.end)} long`,
    `Comments: ${comments.length} (${counts})`,
    '',
    'How to read this review:',
    '',
    ...notes.filter(Boolean).map((note) => `- ${note}`),
    ...comments.flatMap((comment, index) => ['', ...section(video, comment, index)]),
    '',
  ].join('\n');
}

function section(video, comment, index) {
  const time = (frame) => clock(video.times[frame]);
  const where = isStretch(comment)
    ? `${time(comment.start)} to ${time(comment.end)}` + (video.fps ? `, frames ${comment.start} to ${comment.end}` : '')
    : time(comment.at) + (video.fps ? `, frame ${comment.at}` : '');
  const lines = [`## ${index + 1}. ${where} (${comment.must ? 'must fix' : 'nice to have'})`, ''];
  if (comment.shape) {
    const marked = isStretch(comment) ? `, marked at ${time(comment.at)}` + (video.fps ? ` (frame ${comment.at})` : '') : '';
    lines.push(spot(comment.shape) + marked, '');
  }
  if (comment.about) lines.push(`Element: ${elementOf(comment.about)}`, '');
  // Quoted line by line, so nothing in a comment can be mistaken for the layout of the review.
  lines.push(...comment.text.split('\n').map((line) => `> ${line}`.trimEnd()), '');
  lines.push(...pictures(comment).map((kind) => `![${CAPTIONS[kind]}](${pictureName(index, kind)})`));
  return lines;
}

function spot(shape) {
  return shape.w
    ? `Area: x ${shape.x}, y ${shape.y}, ${shape.w} wide, ${shape.h} high`
    : `Spot: x ${shape.x}, y ${shape.y}`;
}

/** `<h1 id="title">` in index.html, line 14, “Good morning” */
function elementOf({ file, line, tag, id, words }) {
  const place = `${file}${line ? `, line ${line}` : ''}`;
  return `\`<${tag}${id ? ` id="${id}"` : ''}>\` in ${place}${words ? `, “${words}”` : ''}`;
}

/** The text to paste into the agent. */
export function agentMessage(video, comments, folder) {
  const count = comments.length === 1 ? 'one comment' : `${comments.length} comments`;
  if (video.project) {
    return [
      `Please work through my comments on ${video.name} in this Overshoot project: ${video.project}`,
      '',
      'Read AGENTS.md in that folder first. It explains how the project works.',
      `Then read ${folder}/review.md`,
      `It has ${count}. Each one says when and where, which element it is about, and has pictures in the same folder.`,
      'Look at the same moments again when you are done.',
    ].join('\n');
  }
  return [
    `Please fix the video ${video.name} using my review.`,
    '',
    `Read this first: ${folder}/review.md`,
    `It has ${count}. Each one says when and where in the video, with pictures in the same folder.`,
    `The video itself: ${video.path}`,
  ].join('\n');
}

/**
 * The part of the frame a close-up shows. AI tools shrink big pictures, so small text and
 * edges get lost in the full frame. Around a point it is a third of the frame; a box gets
 * some air on every side.
 */
export function closeUp(shape, width, height) {
  const boxed = Boolean(shape.w);
  const w = Math.min(width, Math.round(boxed ? Math.max(shape.w * 1.4, width / 5) : width / 3));
  const h = Math.min(height, Math.round(boxed ? Math.max(shape.h * 1.4, height / 5) : height / 3));
  const centre = { x: shape.x + (shape.w ?? 0) / 2, y: shape.y + (shape.h ?? 0) / 2 };
  const fit = (middle, size, limit) => Math.round(Math.min(Math.max(middle - size / 2, 0), limit - size));
  return { x: fit(centre.x, w, width), y: fit(centre.y, h, height), w, h };
}

/** Small close-ups are enlarged so the agent can read them. Nothing is larger than it needs to be. */
export function outputScale(width, height, { atLeast = 0, atMost = 1920 } = {}) {
  const longest = Math.max(width, height);
  return Math.min(Math.max(1, Math.min(atLeast / longest, 3)), atMost / longest);
}

/** Up to `most` frames, evenly spread, always with the first and the last one. */
export function pickFrames(start, end, most = 9) {
  const count = Math.min(most, end - start + 1);
  if (count < 2) return [start];
  return Array.from({ length: count }, (_, i) => Math.round(start + (i * (end - start)) / (count - 1)));
}

/** Rows and columns for a contact sheet: close to a normal wide picture, with few empty cells. */
export function grid(count, width, height) {
  let best = { miss: Infinity };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const shape = (columns * width) / (rows * height);
    const miss = Math.abs(Math.log(shape / (16 / 9))) + (columns * rows - count) / count;
    if (miss <= best.miss) best = { columns, rows, miss };
  }
  return { columns: best.columns, rows: best.rows };
}

// Plays the sound of the stage. An <audio> element starts late, and a jump in it is silent for a
// moment, so when the picture is heavy it misses words. Here files are decoded beforehand, and each
// sound is given to macOS a little early with its exact moment. A slow picture can't disturb it.

globalThis.addEventListener?.('pagehide', () => void context?.close());

/** Longer files would take too much memory. They play as elements. */
const LONGEST = 300;
/** How far ahead a sound is planned: longer than a heavy scene ever holds up the page. */
const AHEAD = 5;
/** Further off than this, a sound starts again at the right place. A slow frame alone stays below. */
const OFF = 0.25;

let context = null;
let broken = false;
let resting = 0;
/** Decoded files by address: null until they are ready, and for good when they can't be decoded. */
const files = new Map();
/** What plays now or is about to, by element. */
const sounding = new Map();

const addressOf = (element) => element.currentSrc || element.src;

/** Decodes the file of an element, once. Nobody has to wait: until then the element itself plays. */
export async function decode(element) {
  const url = addressOf(element);
  if (!url.startsWith(`${location.origin}/`) || files.has(url) || !(element.duration <= LONGEST)) return;
  files.set(url, null);
  try {
    context ??= new AudioContext();
    const bytes = await (await fetch(url)).arrayBuffer();
    files.set(url, await context.decodeAudioData(bytes));
  } catch {
    // The element plays it, or reports what is wrong.
  }
}

/** Whether a clip can play here. A changed speed can't: it would change the pitch as well. */
export const canPlay = (clip) => !broken && clip.rate === 1 && Boolean(files.get(addressOf(clip.element)));

/** Before the first sound, and again after a rest. */
export function wake() {
  clearTimeout(resting);
  if (!context || context.state === 'running') return;
  const failed = setTimeout(() => {
    broken = context.state !== 'running';
    if (broken) silence();
  }, 1000);
  context.resume().then(() => clearTimeout(failed), () => {});
}

/** Nothing plays any more. The connection to the speakers stays open for a while. */
export function rest() {
  clearTimeout(resting);
  silence();
  if (context?.state === 'running') resting = setTimeout(() => void context.suspend(), 5000);
}

/** Stops one sound, or all of them. */
export function silence(element = null) {
  for (const one of element ? [element] : [...sounding.keys()]) {
    if (!sounding.has(one)) continue;
    const { source, fades } = sounding.get(one);
    sounding.delete(one);
    // A sound that stops from one sample to the next clicks.
    fades.gain.cancelScheduledValues(context.currentTime);
    fades.gain.setTargetAtTime(0, context.currentTime, 0.004);
    source.stop(context.currentTime + 0.03);
  }
}

/** Stops everything that is not one of these elements. */
export function keepOnly(elements) {
  for (const element of [...sounding.keys()]) if (!elements.has(element)) silence(element);
}

export const isNear = (clip, now) => now >= clip.start - AHEAD && now < clip.end;

/** Lets a clip sound as it should at `now`, or plans it when it starts soon. */
export function play(clip, now, level) {
  const { element, start, end, from } = clip;
  const read = (name) => Math.max(Number.parseFloat(element.getAttribute(name)) || 0, 0);
  const [rise, fall] = [read('data-fade-in'), read('data-fade-out')];
  const key = [addressOf(element), start, end, from, rise, fall, element.loop].join('|');
  const old = sounding.get(element);
  if (old) {
    const heard = old.now + context.currentTime - old.at;
    if (old.key === key && Math.abs(now - heard) < OFF) {
      old.volume.gain.setTargetAtTime(level, context.currentTime, 0.01);
      return;
    }
    silence(element);
  }
  const buffer = files.get(addressOf(element));
  const at = context.currentTime;
  const source = new AudioBufferSourceNode(context, { buffer });
  const fades = new GainNode(context);
  const volume = new GainNode(context, { gain: level });
  source.connect(fades).connect(volume).connect(context.destination);
  const first = Math.max(now, start);
  const when = (time) => at + Math.max(time - now, 0);
  for (const [time, value] of envelope({ start, end, rise, fall }, first)) {
    if (time === first) fades.gain.setValueAtTime(value, when(time));
    else fades.gain.linearRampToValueAtTime(value, when(time));
  }
  let offset = from + first - start;
  if (element.loop && buffer.duration > from) {
    Object.assign(source, { loop: true, loopStart: from, loopEnd: buffer.duration });
    offset = from + ((first - start) % (buffer.duration - from));
  }
  source.start(when(first), Math.max(offset, 0));
  source.stop(when(end));
  sounding.set(element, { source, fades, volume, key, now, at });
}

/** The fades as [time, loudness] points with straight lines between them, from `first` on. */
export function envelope({ start, end, rise, fall }, first) {
  const at = (time) => Math.max((rise > 0 ? Math.min((time - start) / rise, 1) : 1) * (fall > 0 ? Math.min((end - time) / fall, 1) : 1), 0);
  const corners = [rise > 0 && start + rise, fall > 0 && end - fall, end].filter((time) => time !== false && time > first && time <= end);
  return [first, ...new Set(corners.sort((a, b) => a - b))].map((time) => [time, at(time)]);
}

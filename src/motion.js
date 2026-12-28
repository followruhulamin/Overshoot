// How things move. A composition describes motion in three attributes, and this file reads and
// writes them and works out what an element looks like at any moment:
//
//   data-in="rise 0.6s 0.2s expo-out"            how it arrives: 0.6s long, after 0.2s
//   data-out="fade 0.4s"                         how it leaves
//   data-animate="x: 0s -200, 0.8s 0 expo-out"   keyframes, in seconds from its own start
//
// Everything depends on the time alone, so a frame always looks the same, in any order.

/* Easing */

const bezier = (x1, y1, x2, y2) => {
  const at = (a, b, t) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  return (x) => {
    if (x <= 0 || x >= 1) return Math.min(Math.max(x, 0), 1);
    let [low, high] = [0, 1];
    for (let i = 0; i < 40; i++) {
      const middle = (low + high) / 2;
      if (at(x1, x2, middle) < x) low = middle;
      else high = middle;
    }
    return at(y1, y2, low);
  };
};

const bounce = (x) => {
  const [n, d] = [7.5625, 2.75];
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x - 1.5 / d) ** 2 + 0.75;
  if (x < 2.5 / d) return n * (x - 2.25 / d) ** 2 + 0.9375;
  return n * (x - 2.625 / d) ** 2 + 0.984375;
};

const INWARD = {
  sine: (x) => 1 - Math.cos((x * Math.PI) / 2),
  quad: (x) => x ** 2,
  cubic: (x) => x ** 3,
  quart: (x) => x ** 4,
  quint: (x) => x ** 5,
  expo: (x) => (x <= 0 ? 0 : 2 ** (10 * x - 10)),
  circ: (x) => 1 - Math.sqrt(1 - x ** 2),
  back: (x) => 2.70158 * x ** 3 - 1.70158 * x ** 2,
  elastic: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : -(2 ** (10 * x - 10)) * Math.sin(((x * 10 - 10.75) * 2 * Math.PI) / 3)),
  bounce: (x) => 1 - bounce(1 - x),
};

export const EASES = {
  linear: (x) => x,
  ease: bezier(0.25, 0.1, 0.25, 1),
  'ease-in': bezier(0.42, 0, 1, 1),
  'ease-out': bezier(0, 0, 0.58, 1),
  'ease-in-out': bezier(0.42, 0, 0.58, 1),
  hold: (x) => (x >= 1 ? 1 : 0),
};
for (const [name, curve] of Object.entries(INWARD)) {
  EASES[`${name}-in`] = curve;
  EASES[`${name}-out`] = (x) => 1 - curve(1 - x);
  EASES[`${name}-in-out`] = (x) => (x < 0.5 ? curve(2 * x) / 2 : 1 - curve(2 - 2 * x) / 2);
}

/** "power3.out" and "expo.out" come from GSAP. People and agents mix them up, so both work. */
function easeName(text) {
  const name = text.toLowerCase().replace('.', '-').replace(/^power([1-4])/, (_, power) => ['quad', 'cubic', 'quart', 'quint'][power - 1]);
  if (name === 'none') return 'linear';
  return name.replace(/inout$/, 'in-out');
}

/** The curve with this name, or null when there is none. */
export function easing(text) {
  const curve = /^cubic-bezier\(([^)]*)\)$/i.exec(text);
  if (curve) {
    const points = curve[1].split(',').map(Number);
    return points.length === 4 && points.every(Number.isFinite) ? bezier(...points) : null;
  }
  const name = easeName(text);
  return Object.hasOwn(EASES, name) ? EASES[name] : null;
}

/* Values */

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/** `#f60`, `#ff6600cc` or `rgb(255 102 0 / 0.8)` as four numbers. Null for anything else. */
export function readColour(text) {
  const hex = /^#([\da-f]{3,8})$/i.exec(text)?.[1];
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const full = hex.length < 6 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const [r, g, b, a = 255] = full.match(/../g).map((pair) => parseInt(pair, 16));
    return [r, g, b, a / 255];
  }
  const parts = /^rgba?\(([^)]*)\)$/i.exec(text)?.[1].match(/[-+.\d]+%?/g);
  if (!parts || parts.length < 3) return null;
  const part = (value, whole) => (value.endsWith('%') ? (parseFloat(value) / 100) * whole : parseFloat(value));
  return [part(parts[0], 255), part(parts[1], 255), part(parts[2], 255), parts[3] ? part(parts[3], 1) : 1];
}

export function writeColour([r, g, b, a]) {
  const whole = [r, g, b].map((value) => Math.round(Math.min(Math.max(value, 0), 255)));
  if (a >= 1) return `#${whole.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  return `rgb(${whole.join(' ')} / ${Number(Math.max(a, 0).toFixed(3))})`;
}

const round = (value, digits = 4) => Number(value.toFixed(digits));

/** A value on the way from one to the other. Jumps at the end when the two have nothing in common. */
export function between(from, to, progress) {
  if (progress <= 0) return from;
  if (progress === 1) return to;
  const mix = (a, b) => a + (b - a) * progress;
  const [a, b] = [readColour(from), readColour(to)];
  if (a && b) return writeColour(a.map((value, i) => mix(value, b[i])));
  if (`${from}${to}`.includes('#')) return from; // a colour inside something longer, such as a gradient
  const [start, end] = [from.match(NUMBER) ?? [], to.match(NUMBER) ?? []];
  const unit = (text) => text.replace(NUMBER, '#');
  // "0" and "100px" belong together: a bare zero takes the unit of the other side.
  const shape = start.length === 1 && Number(start[0]) === 0 && unit(from) === '#' ? unit(to) : unit(from);
  const other = end.length === 1 && Number(end[0]) === 0 && unit(to) === '#' ? shape : unit(to);
  if (!start.length || start.length !== end.length || shape !== other) return from;
  let i = 0;
  return shape.replace(/#/g, () => {
    const value = mix(Number(start[i]), Number(end[i]));
    i++;
    return round(value);
  });
}

/* Keyframes: "opacity: 0s 0, 0.4s 1 ease-out; y: 0s 40, 0.6s 0" */

/** Splits on a separator, but not inside brackets, so `rgb(1, 2, 3)` stays in one piece. */
function split(text, separator) {
  const parts = [''];
  let depth = 0;
  for (const letter of text) {
    if (letter === '(') depth++;
    if (letter === ')') depth--;
    if (depth <= 0 && separator.test(letter)) parts.push('');
    else parts[parts.length - 1] += letter;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

export const seconds = (text) => {
  const found = /^([-+]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i.exec(text);
  return found ? Number(found[1]) / (found[2].toLowerCase() === 'ms' ? 1000 : 1) : null;
};

/** `scaleX`, `rotation` and `backgroundColor` are easy to write by habit. They mean the same. */
function propertyName(text) {
  const name = text.startsWith('--') ? text : text.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  return { rotation: 'rotate', alpha: 'opacity' }[name] ?? name;
}

/** @returns { tracks: [{ property, keys: [{ time, value, ease }] }], problems: [text] } */
export function readAnimate(text) {
  const tracks = [];
  const problems = [];
  for (const part of split(text ?? '', /;/)) {
    const colon = part.indexOf(':');
    const property = propertyName(part.slice(0, Math.max(colon, 0)).trim());
    if (!property) {
      problems.push(`“${part}” has no property name. Write it like “opacity: 0s 0, 0.5s 1”.`);
      continue;
    }
    const keys = [];
    for (const step of split(part.slice(colon + 1), /,/)) {
      const tokens = split(step, /\s/);
      const time = seconds(tokens[0] ?? '');
      if (time === null || tokens.length < 2) {
        problems.push(`“${step}” in ${property} should be a time and a value, like “0.5s 100”.`);
        continue;
      }
      const last = tokens.length > 2 && easing(tokens.at(-1)) ? tokens.pop() : null;
      keys.push({ time, value: tokens.slice(1).join(' '), ease: last });
    }
    keys.sort((a, b) => a.time - b.time);
    const known = tracks.find((track) => track.property === property);
    if (known) problems.push(`${property} is there twice. Put all its keyframes in one list.`);
    else if (keys.length) tracks.push({ property, keys });
  }
  return { tracks, problems };
}

export function writeAnimate(tracks) {
  const key = ({ time, value, ease }) => `${round(time, 3)}s ${value}${ease ? ` ${ease}` : ''}`;
  return tracks.filter(({ keys }) => keys.length).map(({ property, keys }) => `${property}: ${keys.map(key).join(', ')}`).join('; ');
}

/** The value at a moment. Each key says how to arrive at it, so its ease shapes the way there. */
export function valueAt({ keys }, time) {
  const next = keys.findIndex((key) => key.time > time);
  if (next === 0) return keys[0].value;
  if (next < 0) return keys.at(-1).value;
  const [from, to] = [keys[next - 1], keys[next]];
  const curve = easing(to.ease ?? 'ease-in-out') ?? EASES.linear;
  return between(from.value, to.value, curve((time - from.time) / (to.time - from.time)));
}

/* Arriving and leaving */

/** What each one looks like when it is furthest away. `leave` is only there when it differs. */
export const PRESETS = {
  fade: { label: 'Fade', away: { opacity: 0 } },
  rise: { label: 'Rise', away: { opacity: 0, y: 60 }, leave: { opacity: 0, y: -60 } },
  drop: { label: 'Drop', away: { opacity: 0, y: -60 }, leave: { opacity: 0, y: 60 } },
  left: { label: 'Move left', away: { opacity: 0, x: 120 }, leave: { opacity: 0, x: -120 } },
  right: { label: 'Move right', away: { opacity: 0, x: -120 }, leave: { opacity: 0, x: 120 } },
  grow: { label: 'Grow', away: { opacity: 0, scale: 0.6 }, leave: { opacity: 0, scale: 1.4 } },
  shrink: { label: 'Shrink', away: { opacity: 0, scale: 1.4 }, leave: { opacity: 0, scale: 0.6 } },
  pop: { label: 'Pop', away: { scale: 0 }, ease: ['back-out', 'back-in'] },
  spin: { label: 'Spin', away: { opacity: 0, scale: 0.4, rotate: -90 }, leave: { opacity: 0, scale: 0.4, rotate: 90 } },
  blur: { label: 'Blur', away: { opacity: 0, blur: 24 } },
  wipe: { label: 'Wipe', away: { right: 100 }, leave: { left: 100 } },
  'wipe-up': { label: 'Wipe up', away: { top: 100 }, leave: { bottom: 100 } },
  draw: { label: 'Draw line', away: { draw: 0 } },
  type: { label: 'Type', away: { opacity: 0 }, ease: ['hold', 'hold'], by: 'letter' },
};

export const PIECES = ['word', 'letter', 'line'];
const GAPS = { word: 0.06, letter: 0.03, line: 0.12 };

/**
 * Reads "rise 0.6s 0.2s expo-out word 0.05s": the name, how long it takes, how long it waits first,
 * the ease, and for text the pieces it is cut into with the time between them.
 *
 * @returns { name, duration, delay, ease, by, gap, problem } or null when there is nothing
 */
export function readPreset(text, leaving = false) {
  const tokens = split((text ?? '').trim(), /\s/);
  if (!tokens.length || tokens[0] === 'none') return null;
  const name = tokens.shift().toLowerCase();
  const preset = Object.hasOwn(PRESETS, name) ? PRESETS[name] : null;
  if (!preset) return { name, problem: `There is no motion called “${name}”. Use one of: ${Object.keys(PRESETS).join(', ')}.` };

  const times = [];
  let [ease, by, gap, problem] = [null, preset.by ?? null, null, null];
  for (const token of tokens) {
    const word = token.toLowerCase().replace(/s$/, '');
    if (PIECES.includes(word)) [by, gap] = [word, undefined];
    else if (seconds(token) !== null) {
      if (gap === undefined) gap = seconds(token); // the first time after "word"
      else times.push(seconds(token));
    } else if (easing(token)) ease = token;
    else if (token !== 'by') problem = `“${token}” is not a time, an ease, or one of: ${PIECES.join(', ')}.`;
  }
  return {
    name,
    duration: times[0] ?? (name === 'type' ? 0.02 : 0.6),
    delay: times[1] ?? 0,
    ease: ease ?? usualEase(name, leaving),
    by,
    gap: by ? (gap ?? GAPS[by]) : 0,
    problem,
  };
}

const usualEase = (name, leaving) => PRESETS[name].ease?.[leaving ? 1 : 0] ?? (leaving ? 'cubic-in' : 'cubic-out');

export function writePreset({ name, duration, delay, ease, by, gap }, leaving = false) {
  const time = (value) => `${round(value, 3)}s`;
  return [name, time(duration), delay > 0 && time(delay), ease && ease !== usualEase(name, leaving) && ease, by, by && time(gap ?? GAPS[by])].filter(Boolean).join(' ');
}

/** How long a motion takes for something cut into this many pieces. */
export const lengthOf = (preset, pieces = 1) => (preset?.duration ?? 0) + (preset?.delay ?? 0) + (preset?.gap ?? 0) * Math.max(pieces - 1, 0);

const STILL = { opacity: 1, x: 0, y: 0, scale: 1, rotate: 0, blur: 0, left: 0, right: 0, top: 0, bottom: 0, draw: 1 };

/** The same motion for one of several pieces: each one waits for the ones before it. */
export const forPiece = (preset, piece, pieces, leaving = false) => preset && { ...preset, delay: preset.delay + (leaving ? pieces - 1 - piece : piece) * preset.gap, gap: 0 };

/**
 * What the motions in `data-in` and `data-out` do at `time` seconds after the start of a layer that
 * shows for `length` seconds. These are changes on top of how it looks at rest.
 */
export function presetState(arriving, leaving, time, length) {
  const state = { ...STILL };
  const blend = (away, amount) => {
    for (const [name, value] of Object.entries(away)) {
      const now = STILL[name] + (value - STILL[name]) * amount;
      if (name === 'opacity' || name === 'scale' || name === 'draw') state[name] *= now;
      else state[name] += now;
    }
  };
  if (arriving && PRESETS[arriving.name]) {
    const progress = share(time - arriving.delay, arriving.duration);
    blend(PRESETS[arriving.name].away, 1 - easing(arriving.ease)(progress));
  }
  if (leaving && PRESETS[leaving.name] && Number.isFinite(length)) {
    // A delay means that it is gone that long before the end.
    const progress = share(time - length + leaving.delay + leaving.duration, leaving.duration);
    const preset = PRESETS[leaving.name];
    blend(preset.leave ?? preset.away, easing(leaving.ease)(progress));
  }
  return state;
}

const share = (time, duration) => (duration > 0 ? Math.min(Math.max(time / duration, 0), 1) : time >= 0 ? 1 : 0);

/** Properties with a meaning of their own. Every other name in `data-animate` is a CSS property. */
export const OWN = { x: 0, y: 0, scale: 1, 'scale-x': 1, 'scale-y': 1, rotate: 0, opacity: 1, blur: 0 };

/**
 * The styles of an element at a moment. `rest` holds its own opacity, translate, scale, rotate and
 * filter, so motion adds to the design and never replaces it by accident.
 */
export function stylesAt({ tracks, arriving, leaving, length }, time, rest) {
  const state = presetState(arriving, leaving, time, length);
  const styles = {};
  const own = {};
  for (const track of tracks) {
    const value = valueAt(track, Math.max(time, 0));
    if (Object.hasOwn(OWN, track.property)) own[track.property] = parseFloat(value) || 0;
    else styles[track.property] = value;
  }

  const opacity = (own.opacity ?? rest.opacity) * state.opacity;
  if (opacity !== rest.opacity) styles.opacity = `${round(Math.min(Math.max(opacity, 0), 1))}`;

  const [x, y] = [(own.x ?? 0) + state.x, (own.y ?? 0) + state.y];
  if (x || y) styles.translate = rest.translate ? `calc(${rest.translate[0]} + ${round(x)}px) calc(${rest.translate[1]} + ${round(y)}px)` : `${round(x)}px ${round(y)}px`;

  const even = own.scale ?? 1;
  const scaled = 'scale' in own || 'scale-x' in own || 'scale-y' in own;
  const size = (scaled ? [even * (own['scale-x'] ?? 1), even * (own['scale-y'] ?? 1)] : rest.scale).map((value) => round(value * state.scale));
  if (size[0] !== rest.scale[0] || size[1] !== rest.scale[1]) styles.scale = `${size[0]} ${size[1]}`;

  const turn = (own.rotate ?? rest.rotate) + state.rotate;
  if (turn !== rest.rotate) styles.rotate = `${round(turn)}deg`;

  const blur = (own.blur ?? 0) + state.blur;
  if (blur > 0) styles.filter = `${rest.filter ? `${rest.filter} ` : ''}blur(${round(blur)}px)`;

  const edges = [state.top, state.right, state.bottom, state.left];
  // An open side lies a little outside the element, so shadows and the tails of letters are not cut off.
  if (edges.some(Boolean)) styles['clip-path'] = `inset(${edges.map((edge) => `${round(edge * 1.2 - 20)}%`).join(' ')})`;

  if (state.draw < 1) styles['--draw'] = `${round(state.draw)}`;
  return styles;
}

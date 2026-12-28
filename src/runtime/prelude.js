// Runs before anything else in a composition, because its scripts may count on these from their
// first line. Overshoot adds it to every page it shows, so it is never part of the file itself.

(() => {
  /** Timelines of GSAP and the like. Overshoot moves the ones it finds here. */
  window.__timelines ??= {};

  /** The element this composition was placed with, when it is a precomp. */
  const host = () => {
    try {
      return window.frameElement?.closest('[data-composition-src]') ?? null;
    } catch {
      return null;
    }
  };

  const json = (text, otherwise) => {
    try {
      return JSON.parse(text) ?? otherwise;
    } catch {
      return otherwise;
    }
  };

  /** What the composition declares, with the values of the place it is used in. */
  const getVariables = () => {
    const holder = document.querySelector('[data-composition-variables]');
    const declared = json(holder?.getAttribute('data-composition-variables'), []);
    const values = Object.fromEntries((Array.isArray(declared) ? declared : []).map(({ id, default: value }) => [id, value]));
    return { ...values, ...json(host()?.getAttribute('data-variable-values'), {}) };
  };
  window.__hyperframes ??= {};
  window.__hyperframes.getVariables ??= getVariables;

  // The same numbers every time the page loads, so the video looks like the preview.
  let seed = 0x6d2b79f5;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };

  /** Mistakes in the page, for the person or agent who wrote it. */
  const problems = [];
  window.__overshootProblems = problems;
  const place = (file, line) => {
    const path = file ? decodeURI(new URL(file, location.href).pathname.slice(1)) : '';
    return path && !path.startsWith('__overshoot') ? `${path}${line ? `:${line}` : ''}: ` : '';
  };
  const add = (text) => {
    if (problems.length < 50 && !problems.includes(text)) problems.push(text);
    window.dispatchEvent(new Event('overshoot:problem'));
  };
  window.addEventListener(
    'error',
    ({ message, filename, lineno, target }) => {
      if (message) return add(`${place(filename, lineno)}${message}`);
      const address = target?.currentSrc || target?.src || target?.href;
      if (address) add(`<${target.localName}> could not load ${decodeURI(address.replace(location.origin, '').replace(/[?#].*$/, ''))}`);
    },
    true,
  );
  window.addEventListener('unhandledrejection', ({ reason }) => add(`${place(reason?.sourceURL, reason?.line)}${reason?.message ?? reason}`));
  window.__overshootProblem = add;

  // The rest comes after the scripts of the page itself, because those may still be making things.
  document.addEventListener('DOMContentLoaded', () => {
    document.head.append(Object.assign(document.createElement('script'), { type: 'module', src: '/__overshoot/runtime/runtime.js' }));
  });
})();

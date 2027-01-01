// Runs before anything else in a composition, because its scripts may count on these from their
// first line. Overshoot adds it to every page it shows, so it is never part of the file itself.

(() => {
  // On Windows the app puts its own tools in every page. They are not for the pages of a project.
  for (const name of ['__TAURI__', '__TAURI_INTERNALS__', '__TAURI_EVENT_PLUGIN_INTERNALS__', 'isTauri']) {
    try {
      delete window[name];
    } catch {
      // The app turns their messages down as well.
    }
  }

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

  // Drawings, their textures and opened pictures are on the graphics card, and a browser takes its time
  // to give that back. A page that goes away does it at once, because the next one is often as large.
  const drawings = new Set();
  const cards = new Set();
  const held = new Set();
  const hold = (set, thing) => {
    set.add(new WeakRef(thing));
    if (set.size % 2000 === 0) for (const one of set) if (!one.deref()) set.delete(one);
    return thing;
  };
  for (const kind of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    const getContext = kind?.prototype.getContext;
    if (!getContext) continue;
    const known = new WeakSet();
    kind.prototype.getContext = function (...how) {
      const context = getContext.apply(this, how);
      if (context && !known.has(this)) {
        known.add(this);
        hold(drawings, this);
        if (context.fenceSync) hold(cards, context);
      }
      return context;
    };
  }
  for (const kind of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    for (const what of ['Texture', 'Renderbuffer', 'Buffer']) {
      const create = kind?.prototype[`create${what}`];
      if (!create) continue;
      kind.prototype[`create${what}`] = function () {
        const thing = create.call(this);
        if (thing) held.add({ gl: new WeakRef(this), what, thing: new WeakRef(thing) });
        if (held.size % 2000 === 0) for (const one of held) if (!one.thing.deref()) held.delete(one);
        return thing;
      };
    }
  }
  const openPicture = window.createImageBitmap;
  const pictures = new Set();
  if (openPicture) window.createImageBitmap = async (...how) => hold(pictures, await openPicture.apply(window, how));
  const live = (set) => [...set].map((one) => one.deref()).filter(Boolean);

  // A scene hands its work to the graphics card and goes on at once. Somebody who drags along the
  // timeline would pile up seconds of work, and then the whole window waits. So a frame only counts
  // as shown when the card is done with the one before it.
  let marks = [];
  window.__overshootKeepUp = async () => {
    const before = marks;
    marks = live(cards).flatMap((gl) => {
      const mark = gl.isContextLost() ? null : gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (mark) gl.flush();
      return mark ? [{ gl, mark }] : [];
    });
    const until = performance.now() + 2000;
    for (const { gl, mark } of before) {
      while (!gl.isContextLost() && gl.getSyncParameter(mark, gl.SYNC_STATUS) !== gl.SIGNALED && performance.now() < until) await new Promise((done) => setTimeout(done, 2));
      gl.deleteSync(mark);
    }
  };

  window.addEventListener('pagehide', () => {
    for (const picture of live(pictures)) picture.close();
    for (const { gl, what, thing } of held) if (thing.deref()) gl.deref()?.[`delete${what}`](thing.deref());
    for (const canvas of live(drawings)) {
      try {
        const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
        gl?.finish();
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        [canvas.width, canvas.height] = [0, 0];
      } catch {
        // It was handed to somebody else.
      }
    }
  });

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

// The composition on the stage of the editor. It lives in a frame of its own, because it runs
// scripts that Overshoot did not write. This side sends it changes and asks it where things are.

import { site } from './platform.js';
import { annotate, difference } from './source.js';
import { invoke, make } from './ui.js';

const PATIENCE = 30_000;

/** The answer to a question, or an error when it takes too long. */
const within = (time, answer) => Promise.race([answer, new Promise((_, failed) => setTimeout(failed, time, new Error('The page does not answer.')))]);

/** The address of a file in the project. */
export const address = (path, extra = '') => `${site('project')}/${path.split('/').map(encodeURIComponent).join('/')}${extra}`;

/** Resolves when the window has shown what changed until now. A hidden window doesn't draw, so not
 *  longer than a moment. */
const painted = () =>
  new Promise((done) => {
    setTimeout(done, 60);
    requestAnimationFrame(() => setTimeout(done));
  });

export class Page {
  /** The time the page shows, or should show. */
  time = 0;
  /** Tells about things that happen in the page: { problems }, { written }, { typing }, { left }. */
  ontell = () => {};

  /** How sharp 3D scenes and Blender frames are drawn: 1 is as sharp as the video. */
  quality = 1;

  #holder;
  #shown = null; // { frame, doc, file }
  #wanted = null; // { file, doc, size }
  #coming = null; // the frame that is loading behind the one that shows
  #stale = false; // files around the page changed
  #busy = null;
  #waiting = new Map(); // answers to come, by number
  #last = 0;
  #seeking = null;

  constructor(holder) {
    this.#holder = holder;
    window.addEventListener('message', ({ source, data }) => this.#hear(source, data));
  }

  get frame() {
    return this.#shown?.frame ?? null;
  }

  /** The text the page shows now. */
  get doc() {
    return this.#shown?.doc ?? null;
  }

  #hear(source, data) {
    if (!data || typeof data !== 'object') return;
    const waiting = this.#waiting.get(data.answer);
    if (waiting?.frame.contentWindow === source) {
      this.#waiting.delete(data.answer);
      if (data.error) waiting.failed(new Error(data.error));
      else waiting.done(data.value);
    } else if (data.ready) {
      if (this.#coming?.contentWindow === source) this.#coming.ready(data.ready);
    } else if (source === this.frame?.contentWindow) {
      this.ontell(data);
    }
  }

  #ask(frame, call, args) {
    return new Promise((done, failed) => {
      const id = ++this.#last;
      this.#waiting.set(id, { frame, done, failed });
      frame.contentWindow.postMessage({ call, id, args }, '*');
    });
  }

  /** Asks the page for something. Rejects when the page went away in the meantime. */
  call(name, ...args) {
    if (!this.#shown) return Promise.reject(new Error('There is no page.'));
    return this.#ask(this.#shown.frame, name, args);
  }

  close() {
    this.#wanted = null;
    this.#coming?.ready(null);
    if (this.#shown) this.#remove(this.#shown.frame);
    this.#shown = null;
  }

  #remove(frame) {
    frame.remove();
    for (const [id, waiting] of this.#waiting) {
      if (waiting.frame !== frame) continue;
      this.#waiting.delete(id);
      waiting.failed(new Error('The page went away.'));
    }
  }

  /**
   * Shows the newest text of a composition. Small changes are made in the page itself, larger ones
   * load it again. While one is on its way, the ones after it are taken together.
   *
   * @param fresh load it again in any case, because files that it uses changed
   * @returns what the page says about itself, or null when nothing changed in it
   */
  show(file, doc, size, { fresh = false } = {}) {
    if (this.#coming && this.#wanted?.file !== file) this.#coming.ready(null); // nobody waits for it any more
    this.#wanted = { file, doc, size };
    this.#stale ||= fresh;
    this.#busy ??= this.#work().finally(() => (this.#busy = null));
    return this.#busy;
  }

  async #work() {
    let about = null;
    while (this.#wanted && (this.#stale || this.#wanted.file !== this.#shown?.file || this.#wanted.doc !== this.#shown.doc)) {
      const wanted = this.#wanted;
      const changes = !this.#stale && wanted.file === this.#shown?.file ? difference(this.#shown.doc, wanted.doc) : null;
      if (changes) {
        try {
          if (changes.length) about = { ...(await within(10_000, this.call('patch', changes))), patched: true };
          if (this.#shown) this.#shown.doc = wanted.doc;
          continue;
        } catch {
          // Loading it again always works.
        }
      }
      this.#stale = false;
      about = (await this.#load(wanted)) ?? about;
    }
    return about;
  }

  /** Loads a page behind the one that shows, and changes them over when it is ready. */
  async #load({ file, doc, size }) {
    const number = await invoke('set_stage', { html: annotate(doc) });
    if (this.#wanted?.file !== file) return null;
    const frame = make('iframe', { className: 'coming', allow: 'autoplay', title: 'The composition' });
    frame.sandbox = 'allow-scripts allow-same-origin'; // no way to the window around it
    Object.assign(frame.style, { width: `${size.width}px`, height: `${size.height}px` });
    frame.src = address(file, `?stage=${number}&quality=${this.quality}`);
    this.#coming = frame;
    const about = await new Promise((done) => {
      frame.ready = done;
      setTimeout(done, PATIENCE, { problems: ['This composition takes very long to load.'], lengths: {} });
      this.#holder.append(frame);
    });
    if (about && this.#wanted?.file === file) await this.#ask(frame, 'seek', [this.time]).catch(() => {});
    this.#coming = null;
    if (!about || this.#wanted?.file !== file) {
      this.#remove(frame);
      return null;
    }
    const old = this.#shown?.frame;
    this.#shown = { frame, doc, file };
    frame.classList.remove('coming');
    if (old) this.#remove(old);
    return about;
  }

  /** Shows one moment. While the page is busy only the newest one counts. */
  seek(time) {
    this.time = time;
    this.#seeking ??= this.#catch().finally(() => (this.#seeking = null));
    return this.#seeking;
  }

  async #catch() {
    let shown = null;
    while (this.#shown && shown !== this.time) {
      await painted(); // the playhead goes first: a scene that is shown for the first time can take a while
      shown = this.time;
      await this.call('seek', shown).catch(() => {});
    }
  }

  /** One moment of a video that is playing. Nobody waits for the answer. */
  play(time) {
    this.time = time;
    this.frame?.contentWindow.postMessage({ play: time }, '*');
  }
}

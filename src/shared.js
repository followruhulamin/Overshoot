// A text file that others change too. An AI agent works in the same folder, so before every save
// Overshoot makes sure that the file is still the one it knows.

const { invoke } = window.__TAURI__.core;

export class SharedText {
  /** The newest text, also when it is not on the disk yet. */
  text;
  #disk; // what is on the disk, as far as we know
  #writes = 0;
  #saving = null;
  #timer = 0;

  /**
   * @param outside called with the text somebody else wrote. When there was a change here at the
   * same moment, that comes second, and the answer is the text to go on with.
   */
  constructor(path, text, { outside, failed }) {
    Object.assign(this, { path, text, outside, failed });
    this.#disk = text;
  }

  static async open(path, listeners) {
    return new SharedText(path, await invoke('read_text', { path }), listeners);
  }

  get isSaved() {
    return this.text === this.#disk;
  }

  write(text, delay = 120) {
    this.text = text;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.save(), delay);
  }

  /** Resolves when the newest text is on the disk. */
  save() {
    clearTimeout(this.#timer);
    this.#saving ??= this.#run().finally(() => (this.#saving = null));
    return this.#saving;
  }

  async #run() {
    try {
      while (this.text !== this.#disk) {
        const text = this.text;
        this.#writes++;
        if (await invoke('write_text', { path: this.path, text, seen: this.#disk })) {
          this.#disk = text;
          continue;
        }
        const theirs = await invoke('read_text', { path: this.path });
        this.#disk = theirs;
        if (theirs !== text) this.text = (await this.outside(theirs, text)) ?? theirs;
      }
    } catch (error) {
      this.failed(error);
    }
  }

  /** Looks whether somebody else changed the file. */
  async check() {
    if (!this.isSaved) return this.save();
    const before = this.#writes;
    let theirs;
    try {
      theirs = await invoke('read_text', { path: this.path });
    } catch {
      return; // moved or deleted, which shows in the list of files
    }
    if (this.#writes !== before || !this.isSaved) return this.check();
    if (theirs === this.#disk) return;
    this.#disk = this.text = theirs;
    await this.outside(theirs, null);
  }
}

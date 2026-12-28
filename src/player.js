// Moves the video frame by frame.
//
// A <video> only knows times, and its clock is off: after a pause it can be several frames away
// from the picture on screen. So the app never trusts a pause. It picks the nearest frame and
// jumps to the middle of it, which is the one moment that can't be mistaken for a neighbour.

export class Player {
  frame = 0;
  times = [0];
  end = 1;
  /** Called whenever the frame changes, or playing starts or stops. */
  onchange = () => {};

  #presented = -1; // time of the last frame the browser says it drew, -1 when unknown
  #target = null; // the frame we want, null when we are there
  #sent = null; // the frame we asked the video for
  #waiting = [];
  #timer = 0;

  constructor(video) {
    this.video = video;
    video.addEventListener('seeked', () => this.#arrive());
    video.addEventListener('play', () => this.#follow());
    // Also covers the end of the video and the media keys on the keyboard.
    video.addEventListener('pause', () => this.#target === null && this.show(this.frameAt(this.#now)));
    const presented = (_, { mediaTime }) => {
      this.#presented = mediaTime;
      video.requestVideoFrameCallback(presented);
    };
    video.requestVideoFrameCallback(presented);
  }

  get last() {
    return this.times.length - 1;
  }

  get playing() {
    return !this.video.paused;
  }

  // Heavy files never report the frames they draw, so the clock is the fallback.
  get #now() {
    return Math.max(this.video.currentTime, this.#presented);
  }

  /** Takes a new video. `times` holds the start of every frame. */
  load(times, end) {
    clearTimeout(this.#timer);
    this.#settle();
    Object.assign(this, { times, end, frame: 0 });
    return this.show(0);
  }

  frameAt(time) {
    let [low, high] = [0, this.last];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.times[middle] <= time + 0.001) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** Shows one frame. Resolves when it is on screen. */
  show(frame) {
    const idle = this.#target === null;
    this.frame = this.#target = Math.min(Math.max(frame, 0), this.last);
    this.#presented = -1;
    if (idle) this.#go();
    this.onchange();
    return new Promise((done) => this.#waiting.push(done));
  }

  async play() {
    if (this.frame === this.last) await this.show(0);
    await this.video.play();
  }

  /** Resolves when the video stands still on one exact frame. */
  async pause() {
    if (this.playing) {
      this.video.pause();
      await this.show(this.frameAt(this.#now));
    } else if (this.#target !== null) {
      await new Promise((done) => this.#waiting.push(done));
    }
  }

  #go(retry = true) {
    this.#sent = this.#target;
    this.video.currentTime = middleOf(this, this.#sent);
    // Once in a while the video never reports back. Ask again once, then move on.
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => (retry ? this.#go(false) : this.#settle()), 2500);
  }

  #arrive() {
    if (this.#target === null) return;
    if (this.#sent === this.#target) this.#settle();
    else this.#go(); // asked for another frame in the meantime
  }

  #settle() {
    clearTimeout(this.#timer);
    this.#target = null;
    for (const done of this.#waiting.splice(0)) done();
  }

  #follow() {
    if (!this.playing) return;
    if (this.#target === null) {
      const frame = this.frameAt(this.#now);
      if (frame !== this.frame) {
        this.frame = frame;
        this.onchange();
      }
    }
    requestAnimationFrame(() => this.#follow());
  }
}

/** The time in the middle of a frame. Works for anything with `times` and `end`. */
export function middleOf({ times, end }, frame) {
  return (times[frame] + (times[frame + 1] ?? end)) / 2;
}

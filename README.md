# Overshoot

**Stop typing *"around 0:12, slightly left of the logo…"* — just point at it.**

Overshoot is a lightweight Mac app for editors, motion designers, filmmakers, and creators who want to give crystal-clear video feedback in seconds. Watch your cut, click the exact spot that feels off, drop a quick note, and hit `⌘S`. Overshoot wraps everything into a tidy folder with pinpoint screenshots and a ready-to-paste summary your AI assistant (or teammate!) can follow without guessing.

---

## Grab It & Go

1. Download the latest **`Overshoot_0.1.0.dmg`** (or `.zip`) from **[GitHub Releases](https://github.com/followruhulamin/Overshoot/releases/latest)**.
2. Drag **Overshoot** into your **Applications** folder.
3. The first time you open it, macOS might pause and say it can't verify the app (we're not notarized with an Apple Developer account yet). Just head to **System Settings › Privacy & Security** and click **Open Anyway** — you only have to do this once.

Works on **macOS 13 or newer** (Apple silicon and Intel Macs).

---

## How It Works

Drop any **MP4, MOV, or M4V** (yes, including ProRes and 4K) right onto the window, then play director:

1. **Find the exact moment** — Scrub, hit `Space` to play, or step one frame at a time with `←` and `→`.
2. **Point, box, or capture a move** — Click a spot, drag a box around a rogue pixel, or mark an `I` → `O` stretch for animations and transitions.
3. **Say what needs love** — Jot your note and tag it **Must fix** or **Nice to have**.
4. **Hit `⌘S` and paste** — Overshoot saves the review right next to your video and copies a neat message to your clipboard. Paste it into Claude, Codex, or your favorite AI agent (or send it to your editor) and let the fixes roll in.

### Handy Shortcuts

| Shortcut | What it does |
| --- | --- |
| Drop a file / `⌘O` | Open a video (MP4, MOV, or M4V) |
| Click the video | Drop a pink pin right on a spot |
| Drag on the video | Draw a box around an element |
| `C` | Leave a note on the whole frame |
| `I`, then `O` | Highlight a moving moment (start → end) |
| `Space` | Play or pause |
| `←` / `→` | Nudge back or forward one frame (`⇧` for 10 frames) |
| `⌘S` | Save your review and copy the message |
| `⌘,` | Open Update Settings |

No need to mash save while you're in the zone — every note auto-saves the instant you add it, and Overshoot reopens your last video when you come back.

---

## What Lands in Your Folder

Right next to your video, Overshoot creates a folder like `launch-reel-v3_review`:

- **`review.md`** — Every note in order, with exact timestamps, frame numbers, and pixel coordinates.
- **`01-full.png`** — The whole frame with a bright pink marker showing exactly where you pointed.
- **`01-close.png`** — A crisp, zoomed-in crop *without* the marker, so fine details and typography stay easy to read.
- **`01-frames.png`** — A mini storyboard strip (up to 9 frames side by side) whenever you comment on a stretch of motion.

Saving again neatly updates the same folder. Exported a brand-new cut with the same filename? Overshoot spots the change and starts a fresh folder (`…_review-2`) so your earlier round of notes stays safe.

---

## Always Fresh, Zero Hassle

Overshoot quietly checks [GitHub Releases](https://github.com/followruhulamin/Overshoot/releases) for new versions and updates itself in a couple of clicks — no hunting down installers.

- Click the version button in the title bar or press `⌘,` to pick how often it checks (daily, weekly, monthly, or never).
- Choose **Overshoot › Check for Updates…** anytime you're curious.
- Prefer doing it yourself? Every update window has a one-click **Download Manually (.zip)** button.

---

<details>
<summary><strong>Want to tinker with the code?</strong></summary>

```sh
npm install
npm run dev      # run Overshoot from source
npm test         # run JS and Rust tests
npm run build    # build Overshoot.app and a .dmg in release/
./release.sh     # build, sign, tag, push, and publish a GitHub Release
```

See [release.md](release.md) for the release and signing workflow.

| File | Role |
| --- | --- |
| `src/main.js` | Main window: opening videos, marking frames, writing notes, saving |
| `src/updater.js` | Update dialogs, preferences, and download progress UI |
| `src/player.js` | Frame-accurate playback and seeking |
| `src/camera.js`, `src/marks.js` | Snapshot rendering and pink marker overlays |
| `src/review.js` | Generates `review.md` and the clipboard message |
| `src-tauri/src/updater.rs` | GitHub update checks, Minisign verification, install & restart |
| `src-tauri/src/frames.rs` | Reads exact frame timestamps from the video container |
| `src-tauri/src/still.rs` | Grabs exact frames with macOS's native video engine |
| `src-tauri/src/stream.rs` | Streams the video file to the player |
| `src-tauri/src/review.rs` | Handles autosave drafts and review folder writes |

Two quick notes if you change the player or snapshots:

- **Never trust the `<video>` element's clock after a pause.** It can drift a few frames from what's actually on screen. `player.js` always seeks to the middle of one exact frame.
- **Never grab stills straight from `<video>`.** It can return a stale frame. `still.rs` fetches the exact frame instead.

</details>

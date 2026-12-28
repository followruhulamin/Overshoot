# Overshoot

A Mac app for reviewing videos, made for work with an AI agent. Watch a video, click what needs
fixing, write a comment. Overshoot saves a folder with a `review.md` and exact pictures, so the agent
knows which moment and which spot you mean.

## Install

1. Download the latest `Overshoot_<version>.dmg` or `Overshoot_v<version>.zip` from [GitHub Releases](https://github.com/followruhulamin/Overshoot/releases/latest) and drag **Overshoot** to Applications.
2. The first time, macOS may say it can't check the app, because it is not signed with an Apple
   Developer account. Go to **System Settings › Privacy & Security** and press **Open Anyway**.

Needs macOS 13 or newer on a Mac with Apple silicon (M1 or later) or Intel.

## Updates

Overshoot automatically checks [GitHub Releases](https://github.com/followruhulamin/Overshoot/releases) for new versions and verifies every download with Minisign before installing and restarting.

- Open **Update Settings** with `⌘,`, the version button in the title bar, or **Overshoot › Update Settings…**.
- Trigger a manual check from **Overshoot › Check for Updates…**.
- Prefer updating by hand? Every update dialog includes a 1-click **Download Manually (.zip)** button.

## Use

| Do this | For |
| --- | --- |
| Drop a video on the window, or `⌘O` | MP4, MOV and M4V, including ProRes and 4K |
| Click the video | Point at a spot |
| Drag on the video | Draw a box around something |
| `C` | Comment on the whole frame |
| `I`, then `O` | Comment on a part, for things that move or take time |
| `Space`, `←` `→`, `⇧←` `⇧→` | Play, one frame, ten frames |
| `⌘S` | Save the review and copy a message for your agent |
| `⌘,` | Open Software Update settings |

Comments are saved as soon as you add them. Overshoot opens your last video again the next time.

## What the agent gets

A folder next to the video, for example `product-video-v3_review`:

- `review.md`: every comment with its time, frame number and position in pixels
- `01-full.png`: the whole frame with a pink mark on the spot
- `01-close.png`: a close-up without the mark
- `01-frames.png`: up to nine moments side by side, for comments on a part

Saving again updates the same folder. When the video file itself has changed, the next review gets
a new folder (`…_review-2`), so older reviews are never overwritten.

## Work on the app

```sh
npm install
npm run dev      # start the app from the source
npm test         # needs Node and Rust
npm run build    # makes the .dmg in release/
./release.sh     # build, sign, tag, push, and publish a GitHub Release
```

See [release.md](release.md) for the full release and signing guide.

| Part | What it does |
| --- | --- |
| `src/main.js` | The window: opening, pointing, writing, the list, saving |
| `src/updater.js` | Software Update modal, preferences, and progress UI |
| `src/player.js` | Moves the video by exact frames |
| `src/camera.js`, `src/marks.js` | The pictures and the pink mark |
| `src/review.js` | The text of `review.md` and the message for the agent |
| `src-tauri/src/updater.rs` | GitHub update checks, Minisign verification, install & restart |
| `src-tauri/src/frames.rs` | Reads the start time of every frame from the file |
| `src-tauri/src/still.rs` | Takes exact pictures with macOS's own video engine |
| `src-tauri/src/stream.rs` | Hands the video to the player |
| `src-tauri/src/review.rs` | Writes the review folder and the autosave |

Two things to know before changing the player or the pictures:

- **Never trust the player's clock after a pause.** It can be several frames away from the picture
  on screen. `player.js` always jumps to the middle of one exact frame.
- **Never take pictures from the `<video>` element.** They can hold an older frame. `still.rs`
  fetches the exact one.

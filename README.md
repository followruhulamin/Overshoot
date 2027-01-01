# Overshoot

**Change the font yourself. Let your AI agent do the rest.**

Overshoot is an app for Mac and Windows, for motion design and video editing, made to work next to an AI agent such as Claude or Codex. You both work in the same project folder. The agent builds the scenes. You change words, fonts, colours, shapes and timing by hand, right on the picture, and point at whatever still needs fixing.

It reviews finished videos too. Click the exact spot that feels off, drop a quick note, and Overshoot turns your notes into a review your agent (or teammate) can follow without guessing.

![Overshoot with a title selected: the files on the left, the video in the middle, everything about the title on the right, and the timeline below](design/edit.png)

It is not an all-in-one video editor, and it doesn't try to be. It is for titles, shapes, footage, sound and 3D that move the way you want.

---

## Grab It & Go

### Mac

1. Download the latest **`.dmg`** (or `.zip`) from **[GitHub Releases](https://github.com/followruhulamin/Overshoot/releases/latest)**.
2. Drag **Overshoot** into your **Applications** folder.
3. The first time you open it, macOS might pause and say it can't verify the app (we're not notarized with an Apple Developer account yet). Head to **System Settings › Privacy & Security** and click **Open Anyway**. You only have to do this once.

Works on **macOS 13 or newer**, on Macs with **Apple silicon**.

### Windows

1. Download **[Overshoot_0.5.0_x64-setup.exe](https://github.com/followruhulamin/Overshoot/releases/download/v0.5.0/Overshoot_0.5.0_x64-setup.exe)** and open it.
2. Windows may say that it protected your PC, because the installer isn't signed yet. Click **More info**, then **Run anyway**.

Works on **Windows 10 and 11** (64-bit). It needs no administrator. Video goes through [ffmpeg](https://ffmpeg.org), which is part of the installer. Wherever you read `⌘` below, press `Ctrl`, and `Alt` for `⌥`.

---

## Make a Video

1. **Choose a folder.** It becomes your project. Is there something in it already? Overshoot offers to sort it: fonts, footage, music and scripts each go where they belong. You see every move first, and you can put everything back.
2. **Write the script.** The **Script** tab is a Markdown editor for your script, your ideas and your to-do list. This is what your agent reads first.
3. **Point your agent at the folder.** Click the project name and choose **Copy message for AI agent**, paste it, and say what you want to see. A guide in the folder (`AGENTS.md`) tells the agent how everything works.
4. **Fix the small things yourself.** Double-click a text to change it. Pick another font, drag a layer, trim it in the timeline. What the agent changes shows up right away, and you can undo that too.
5. **Point at the rest.** Press `C`, click a spot, and write what should change. **Hand to AI agent** saves all your comments with pictures and copies a message to paste.
6. **Press `⌘R`.** The finished video lands in the `render` folder and is waiting for you in the **Review** tab.

### What you can do by hand

- **Text:** any font on your computer or your own font files, size, weight, colour, spacing, alignment and shadow.
- **Shapes:** rectangle, ellipse, line, arrow, triangle, star and polygon.
- **Motion:** 14 ready-made ways to arrive and leave, for a whole layer or word by word, plus keyframes for everything else.
- **Timeline:** trim, split, reorder, snap, change speed and volume, and see the waves of your sound.
- **Precomps:** put layers in a composition of their own, and use it as often as you like with other words or colours.
- **three.js:** 3D scenes as a layer, with settings you can change in the app. Drop a 3D model on the video and it becomes a scene.
- **Blender:** add a `.blend` file, or start a new scene. Overshoot lets Blender render it in the background and plays the frames as a layer.

A project is made of plain HTML files, in the same format as [HyperFrames](https://github.com/heygen-com/hyperframes), so you can open a HyperFrames project as it is.

### Shortcuts for editing

| Shortcut | What it does |
| --- | --- |
| `Space` | Play or pause |
| `←` / `→` | Move the selected layer by a pixel, or go one frame when nothing is selected (`⇧` for 10) |
| `,` / `.` | One frame back or forward |
| `J` / `K` | To the previous or next cut or keyframe |
| `V` `T` `R` `O` `L` `C` | Select, text, rectangle, ellipse, line, comment |
| `↩` or double-click | Change a text, or open a precomp |
| `S` | Split at the playhead |
| `[` / `]` | Move a layer so it starts or ends at the playhead (`⌥` to trim it there) |
| `U` | Show the keyframes of the selected layer |
| `B` / `N` | Start and end of the part to play or render |
| `⇧⌘C` | Make a precomp of the selected layers |
| `⌘D`, `⌘[`, `⌘]` | Duplicate, send backward, bring forward |
| `⌘0`, `⌘+`, `⌘−`, `\` | Fit the picture, zoom in, zoom out, fit the timeline |
| `⌘1` `⌘2` `⌘3` | Script, Edit, Review |
| `⌘R` | Render the video |

---

## Review a Video

In a project, your newest render opens in **Review** by itself. You can also drop any **MP4, MOV or M4V** (yes, including ProRes and 4K) right onto the window, without a project. Then play director:

![A finished video in Review, with two spots marked in pink and the comments about them on the right](design/review.png)

1. **Find the exact moment.** Scrub, hit `Space` to play, or step one frame at a time with `←` and `→`.
2. **Point, box, or capture a move.** Click a spot, drag a box around a rogue pixel, or mark an `I` → `O` stretch for animations and transitions.
3. **Say what needs love.** Jot your note and tag it **Must fix** or **Nice to have**.
4. **Hit `⌘S` and paste.** Overshoot saves the review and copies a neat message to your clipboard. Paste it into Claude, Codex, or your favorite AI agent (or send it to your editor) and let the fixes roll in.

| Shortcut | What it does |
| --- | --- |
| Drop a file / `⌘O` | Open a video |
| Click the video | Drop a pink pin right on a spot |
| Drag on the video | Draw a box around an element |
| `C` | Leave a note on the whole frame |
| `I`, then `O` | Highlight a moving moment (start → end) |
| `Space` | Play or pause |
| `←` / `→` | Nudge back or forward one frame (`⇧` for 10 frames) |
| `⌘S` | Save your review and copy the message |
| **Home** / `⇧⌘W` | Close the video and go to the first screen |

No need to mash save while you're in the zone. Every note auto-saves the instant you add it, and stays with the video when you close it. Whatever is still open when you quit is there again when you come back.

---

## What Lands in Your Folder

```text
My video/
├── script/          your script, ideas and to-dos
├── index.html       the video itself
├── compositions/    precomps
├── assets/          images, video, audio, models, and fonts if you add any
├── three/           three.js scenes
├── blender/         Blender files, and the frames made from them
├── render/          finished videos: my-video-v1.mp4, my-video-v2.mp4 …
├── review/          your comments, with pictures
└── AGENTS.md        tells your AI agent how the project works
```

Everything is a normal file. You can put the folder in Git, Dropbox or a zip, and nothing is hidden in a format of our own. A new render never replaces an old one.

A review is a folder like `launch-reel-v3_review`. In a project it goes to `review/`, otherwise right next to your video:

- **`review.md`**: every note in order, with exact timestamps, frame numbers, and pixel coordinates.
- **`01-full.png`**: the whole frame with a bright pink marker showing exactly where you pointed.
- **`01-close.png`**: a crisp, zoomed-in crop *without* the marker, so fine details and typography stay easy to read.
- **`01-frames.png`**: a mini storyboard strip (up to 9 frames side by side) whenever you comment on a stretch of motion.

Saving again neatly updates the same folder. Exported a brand-new cut with the same filename? Overshoot spots the change and starts a fresh folder (`…_review-2`) so your earlier round of notes stays safe.

---

## Always Fresh, Zero Hassle

Overshoot quietly checks [GitHub Releases](https://github.com/followruhulamin/Overshoot/releases) for new versions and updates itself in a couple of clicks. No hunting down installers.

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

You need Node, Rust, and the Xcode command line tools.

The **[doc/spec](doc/spec/README.md)** folder explains how everything is meant to work: the project format, the editor, rendering, the review, and which file does what. [release.md](release.md) covers releases and signing.

</details>

---

Made by **Ruhul Amin**. More at **[www.ruhulamin.net](https://www.ruhulamin.net)**.

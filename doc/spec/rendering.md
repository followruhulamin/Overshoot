# Rendering

`⌘R` makes a video of a composition in `render/`. It is called `<name>-v1.mp4`, then `-v2`, and never replaces an older one. While it is made the file is hidden, and stopping leaves nothing behind.

| Format | File | For |
| --- | --- | --- |
| H.264 | `.mp4` | Plays everywhere. At most 4096 × 2304 |
| HEVC | `.mp4` | The same quality in about half the size |
| ProRes 422 HQ | `.mov` | More editing in another app |
| ProRes 4444 | `.mov` | The same, with a clear background |

Sizes: 50%, 100% and 200% of the composition in the dialog, any scale on the command line. Colours are Rec. 709, and `#1c7ed6` in a page is `#1c7ed6` in the picture. Only the part between `B` and `N` can be rendered too.

## How a frame is made

1. A hidden window, far outside of every screen, loads the composition in the browser engine of macOS.
2. The app asks for a moment. The page works out every layer for that moment and waits for pictures, precomps and scenes.
3. Below the page is a strip of black and white cells with the number of the frame. The app takes a picture of its own window, reads the number, and only accepts the frame it asked for, in exactly the right size.
4. The pictures go to the encoder of macOS on another thread.

So a render has whatever the page can show: 3D, blur, blending. Nobody has to allow screen recording, because the app only takes pictures of its own window.

- **Footage** is decoded frame by frame by macOS, not by the player of the page, so no frame is ever a little late.
- **Sound** is mixed apart from the picture, at 48 kHz in stereo, with volume, fades and speed. Moments that would be too loud are turned down softly.
- **Speed** on an M4 Max, in a release build: 90 frames of 1080p with four videos in 2.4 seconds, 90 frames of 4K footage in 5.5 seconds.
- The Mac stays awake while rendering. The screen has to stay on.

Mistakes in the page don't stop a render. They are listed when it is done.

## The command line, for agents

Every project has `.overshoot/cli`. It works with the app open or closed, and shows no window.

| Command | |
| --- | --- |
| `look [composition] [seconds …]` | Pictures of these moments. Without moments, nine in one picture. `--sheet`, `--size` |
| `check [composition …]` | Mistakes, one per line with file and line number. All compositions when none is named |
| `render [composition]` | A video. `--format h264\|hevc\|prores\|prores-alpha`, `--scale`, `--from`, `--to`, `--name` |
| `blender <file.blend>` | The frames of a Blender scene |
| `help` | All of this |

Results go to the standard output, everything else to the error output. The exit code is 0 when all is well, 1 when something is wrong, and 2 for a command that is not understood.

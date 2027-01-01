# Rendering

`⌘R` makes a video of a composition in `render/`. It is called `<name>-v1.mp4`, then `-v2`, and never replaces an older one. While it is made the file is hidden, and stopping leaves nothing behind.

| Format | File | For |
| --- | --- | --- |
| H.264 | `.mp4` | Plays everywhere. At most 4096 × 2304 |
| HEVC | `.mp4` | The same quality in about half the size |
| ProRes 422 HQ | `.mov` | More editing in another app |
| ProRes 4444 | `.mov` | The same, with a clear background |
| GIF | `.gif` | Messages and web pages. No sound, 256 colours in a frame, at most 50 fps |
| APNG | `.png` | The same with all colours and soft edges, but larger |
| WAV | `.wav` | Only the sound, 24 bit |
| MP3 | `.mp3` | Only the sound, plays everywhere, 320 kbit/s |
| M4A | `.m4a` | Only the sound, AAC at 256 kbit/s |
| FLAC | `.flac` | Only the sound, smaller than WAV without loss |

The dialog has two tabs, **Video** and **Audio only**. A GIF or an APNG plays again and again or once, keeps a clear background or not, and can have fewer frames per second. In a GIF a pixel is either there or not, so soft edges become hard. A background is only clear where the composition has no colour of its own.

Sizes: 25%, 50%, 100% and 200% of the composition in the dialog, any scale on the command line. Colours are Rec. 709, and `#1c7ed6` in a page is `#1c7ed6` in the picture. Only the part between `B` and `N` can be rendered too.

## How a frame is made

1. A hidden window, far outside of every screen, loads the composition in the browser engine of macOS.
2. The app asks for a moment. The page works out every layer for that moment and waits for pictures, precomps and scenes.
3. Below the page is a strip of black and white cells with the number of the frame. The app takes a picture of its own window, reads the number, and only accepts the frame it asked for, in exactly the right size.
4. The pictures go to the encoder of macOS on another thread.

So a render has whatever the page can show: 3D, blur, blending. Nobody has to allow screen recording, because the app only takes pictures of its own window.

- **Footage** is decoded frame by frame by macOS, not by the player of the page, so no frame is ever a little late.
- **Sound** is mixed apart from the picture, at 48 kHz in stereo, with volume, fades and speed. Moments that would be too loud are turned down softly.
- **GIF and APNG** are written by the app itself (`animate.rs`), frame by frame. Only what changes is stored. The colours of a GIF stay the same for as long as they fit, so the picture is calm. MP3 comes from LAME, the other sound files from macOS.
- **Speed** on an M4 Max, in a release build: 90 frames of 1080p with four videos in 2.4 seconds, 90 frames of 4K footage in 5.5 seconds.
- The Mac stays awake while rendering. The screen has to stay on.

On Windows the page is drawn by WebView2, the pictures are taken the way its developer tools do it, and ffmpeg decodes, encodes and packs. Frames, colours and sound come out the same. It is slower, because every picture goes through a PNG and H.264 is made by the processor.

Mistakes in the page don't stop a render. They are listed when it is done.

## The command line, for agents

Every project has `.overshoot/cli`. It works with the app open or closed, and shows no window.

A render that an agent starts shows in the open window too: *Agent renders 43%* at the top, and a bar with the time that is left above the renders in Review. It can be stopped there, and the agent is told that a person did that. The two talk through small notes in the caches of the Mac (`elsewhere.rs`).

| Command | |
| --- | --- |
| `look [composition] [seconds …]` | Pictures of these moments. Without moments, nine in one picture. `--sheet`, `--size` |
| `check [composition …]` | Mistakes, one per line with file and line number. All compositions when none is named |
| `render [composition]` | A video. `--format h264\|hevc\|prores\|prores-alpha\|gif\|apng\|wav\|mp3\|m4a\|flac`, `--once`, `--clear` and `--fps` for GIF and APNG, `--scale`, `--from`, `--to`, `--name` |
| `blender <file.blend>` | The frames of a Blender scene |
| `help` | All of this |

Results go to the standard output, everything else to the error output. The exit code is 0 when all is well, 1 when something is wrong, and 2 for a command that is not understood.

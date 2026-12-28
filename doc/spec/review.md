# Review

Plays a finished video and collects comments on it. Without a project it reviews any MP4, M4V or MOV that macOS can play. In a project it lists the renders, newest first, and opens a new one by itself.

- **Exact frames.** The frame times come from the file itself, also when the frame rate varies. Stepping always lands in the middle of one frame.
- **Pointing.** Click a spot, drag an area, `C` for the whole frame, `I` and `O` for a part that moves.
- **Comments** have a text and *Must fix* or *Nice to have*. They are saved at once, in the data folder of the app and not next to the video.
- **Home**, at the top left, closes a video that was opened without a project. Its comments are kept, and the next start shows the first screen.
- **A video that was replaced** by another one with the same name asks whether to keep the comments or to start again.
- Videos with few key frames get a copy in the background that is quick to jump around in. Pictures of a review always come from the original.

## A saved review

`⌘S` writes a folder and copies a message for an agent. In a project the folder goes to `review/`, otherwise next to the video, or to a folder that somebody chooses when that place can't be written to.

| File | |
| --- | --- |
| `review.md` | The video, its size and frame rate, how to read the review, and every comment with its time, frame, spot, words and pictures |
| `01-full.png` | The whole frame with a pink mark |
| `01-close.png` | A close-up without the mark |
| `01-frames.png` | Up to nine frames of a part, from start to end |

Saving again updates that folder. Another version of the video gets a new one (`…_review-2`), and files that Overshoot didn't make are left alone.

Comments from the editor use the same layout, as `review/<composition>_review`. They also name the element, with its file and line:

```markdown
## 1. 00:02.50, frame 75 (must fix)

Spot: x 960, y 540

Element: `<div id="title">` in index.html, line 14, “Good morning”

> Make this larger.
```

# Overshoot: the specification

What Overshoot is meant to do, and how. Read this before changing the app. When the app and these pages disagree, one of the two has to be fixed.

| Page | What is in it |
| --- | --- |
| [project-format.md](project-format.md) | The folder, the HTML of a composition, and every attribute |
| [editor.md](editor.md) | The window: Script, Edit, comments, files and keys |
| [rendering.md](rendering.md) | How frames and sound are made, formats, and the command line for agents |
| [review.md](review.md) | The Review tab, and what a saved review looks like |
| [three-and-blender.md](three-and-blender.md) | 3D: three.js scenes and Blender files |
| [architecture.md](architecture.md) | Which file does what, security, and where data is kept |
| [testing.md](testing.md) | How to test, and what is known not to work |

## What it is for

Overshoot is an app for Mac and Windows, for motion design and video editing by hand, next to an AI agent.

1. **Small things take no conversation.** Changing a word, a font or a moment is one action in the app, never a request to an agent.
2. **The agent works in the same files.** A project is a folder of plain HTML, Markdown and media. Somebody who points an agent at that folder has explained everything: `AGENTS.md` in it does the rest.
3. **What you see is what you get.** The stage, the pictures an agent asks for and the final video come from the same page, drawn by the same browser engine.
4. **Pointing beats describing.** In the editor and in a finished video, a click plus a note becomes a comment with the time, the spot, the element and pictures.

## What it is not

- Not an all-in-one video editor. There is no colour grading, no multi-camera editing and no effects library.
- Not a place where files are locked in. Every project works without Overshoot, in any browser and any text editor.
- Not an AI agent. Overshoot never talks to an AI service. It prepares messages for the agent somebody already uses.

## Words

| Word | Meaning |
| --- | --- |
| Project | One folder with everything a video needs |
| Composition | One HTML file with a size, a frame rate and a length |
| Main composition | The video itself, normally `index.html` |
| Precomp | A composition that is used as a layer in another one |
| Layer | Something in a composition with a place and a time |
| Stage | The picture in the middle of the Edit tab |
| Render | A finished video file in `render/` |
| Review | A saved list of comments with pictures, for an agent or a person |

## Rules that hold everywhere

- **A frame depends on its time and on nothing else.** Frames can be drawn in any order, so a render looks like the preview.
- **Nobody's work is lost.** An older render is never replaced, sorting can be put back, deleting goes to the Bin, and an edit never overwrites a file that someone else changed in the meantime.
- **Only what was changed changes.** An edit replaces the few characters it is about. The rest of the file, its spaces and its comments stay as they are.
- **Colours mean something.** The window is neutral grey, so the colours of the video can be judged. Pink is a mark of a comment, soft blue is what is selected, yellow is a guide line. In the timeline every kind of layer has a muted colour of its own.
- **It speaks plainly.** Messages say what happened and what to do next, in short words.

Overshoot is made by Ruhul Amin, [www.ruhulamin.net](https://www.ruhulamin.net). The app says so under *Overshoot › About Overshoot*.

# The window

One window, with three tabs for a project (**Script**, **Edit**, **Review**) and a first screen for when nothing is open. The smallest size is 960 × 620.

## First screen

Two ways to begin: *Choose folder…* makes or opens a project, *Open video…* reviews a video without one. Below are the projects from before. A folder or a video can also be dropped on the window. The last project or video opens again by itself.

## Script

A Markdown editor for every text file of the project.

- The list of texts on the left, the text in the middle, and how it reads on the right. *Write*, *Both* and *Read* choose what shows.
- Buttons for a heading, bold, italic, a list, a to-do list and a table. Tasks can be checked off in the finished text.
- It counts the words, and says how long the text takes to say. In a table only the column with the voice counts.
- *Hand to AI agent…* copies a message with where the script is.
- Changes are saved while typing.

## Edit

### Files (left)

Compositions, three.js scenes, Blender files, 3D models, images, video, sound and fonts, each in a group. The `+` or a drag puts a file in the video: on the picture at that spot, or on the timeline at that moment. *Add files…* copies files into the project. *New…* makes a composition, a three.js scene or a Blender scene. The menu of a file can rename it, which also changes every composition that uses it, or move it to the Bin.

### Stage (middle)

- Click selects, `⇧` adds, dragging on an empty spot draws a frame around several. Clicking again reaches what is inside a group.
- Drag to move, with guide lines at edges and centres. `⇧` keeps it straight, `⌘` turns the guides off.
- The corners change the size, the handle at the top turns. Text is made larger or smaller at its corners and wider at its sides.
- Double-click a text to write in it. Double-click a precomp to go inside. The trail above the picture leads back.
- Several layers can be moved together. Their size changes one at a time.
- Scrolling moves the view, pinching zooms.
- What a script in the page moves can't be changed by hand, and the app says so.

Below the picture:

- **Zoom** of the view.
- **Resolution** of the preview: full, half, third or quarter. 3D scenes and Blender frames are then drawn with fewer pixels, so heavy ones play more smoothly. Text and shapes stay sharp, and renders are never affected.
- **Full screen** (`F`): only the picture. A click or `Space` plays, `←` `→` go one frame, `Esc` or `F` leaves. The button and the mouse hide when nothing moves.

The edges between the picture and the sides can be pulled to make a side wider or narrower. A double-click brings back the usual width.

### Settings (right)

Only what fits the selected layer: place, size, turn, opacity and blend mode; the font with a search, weight, size, line and letter spacing, colour, what is behind it and shadow; fill, line and corners of shapes; speed, volume and fades; settings of precomps and three.js scenes; Blender frames; time; motion; keyframes. The diamond next to a value makes a keyframe. Numbers can be dragged, and arrow keys change them.

With nothing selected it shows the composition: size, background, length and frame rate.

### Timeline (below)

- The layer in front is on top, sound is at the bottom. Rows can be dragged to another order.
- Drag a bar to move it, and its ends to trim. Edges snap to each other and to the playhead.
- Every kind of layer has its own colour: text, shape, image, video, sound, precomp, three.js, Blender. Groups are grey.
- Two or more sounds have a row *Audio* above them. A click on it puts all of them in one row, or shows them again. It can also turn off or lock all of them at once.
- Video shows its frames, sound its waves. The slopes at the ends of a bar are its motions.
- The arrow of a row opens the parts of a group and the keyframes. Keyframes can be dragged, and their menu sets the ease.
- *Split*, *Precomp*, play again and again, zoom, and a field to type a time in.
- Pull the end line to make the composition longer.

### Comments

`C` and a click, or a drag for an area. A comment has a time, a spot, *Must fix* or *Nice to have*, and knows which element was meant. *Hand to AI agent* takes the pictures, saves the review in `review/`, and copies the message. Comments stay in `review/comments.json` until they are deleted, and can be marked as done.

### Problems

A yellow number above the picture lists what is wrong with a composition: missing files, words that are not a motion, double ids, scripts that failed. *Select* goes to the element, *Copy for AI agent* hands over the list.

## Working at the same time as an agent

- A file that changes on the disk shows up right away. What an agent changed is one step to undo.
- Before every save Overshoot checks that the file is still the one it knows. When someone else was faster, their version is kept and the change made here goes on top, or is given up with a message.

## Keys in Edit

| Key | |
| --- | --- |
| `Space` | Play or pause |
| `←` `→` `↑` `↓` | Move what is selected by a pixel, `⇧` ten. Without a selection `←` `→` go one frame |
| `,` `.` / `<` `>` | One frame / ten frames |
| `Home` `End` | First and last frame |
| `J` `K` | Previous and next edge or keyframe |
| `V` `T` `R` `O` `L` `C` | Select, text, rectangle, ellipse, line, comment |
| `↩` | Write in a text, open a precomp |
| `Esc` | One step out: tool, keyframe, group, precomp |
| `S` | Split |
| `[` `]` | Start or end at the playhead. With `⌥` it trims there |
| `F` | Preview over the whole screen |
| `U` | Keyframes of the selected layer |
| `B` `N` | Start and end of the part to play and render |
| `⌫` | Delete |
| `⌘A` `⌘C` `⌘X` `⌘V` `⌘D` | Select all, copy, cut, paste, duplicate |
| `⌘[` `⌘]` | Send backward, bring forward |
| `⇧⌘C` | Make a precomp |
| `⌘0` `⌘+` `⌘−` / `\` | Fit and zoom the picture / fit the timeline |
| `⌘Z` `⇧⌘Z` | Undo, redo |

In the whole window: `⌘1` `⌘2` `⌘3` for the tabs, `⌘R` render, `⌘O` open a video, `⇧⌘O` project, `⇧⌘W` close the project or the video, `⌘S` save the review, `⌘,` updates.

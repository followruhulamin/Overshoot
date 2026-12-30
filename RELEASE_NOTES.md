# Overshoot v0.4.0

Heavy projects are much lighter. In a real 90-second 3D project, memory after opening went from 1.9 GB to about 0.9 GB, opening took 1.5 seconds instead of 3.6, and the heaviest part played at its full 30 frames a second instead of 13.

- Hidden layers no longer load until you show them. This also saves time when rendering.
- Playing draws every frame of the video once, also on a fast screen.
- When an AI agent saves files, the picture only loads again if it uses one of them, and not while you are somewhere else.
- Memory of the old picture is given back much sooner after a reload.

New projects are tidier:

- `overshoot.json` is now inside the `.overshoot` folder. Projects you already have stay as they are and keep working.
- The fonts folder is only made when you add a font.

Older versions of Overshoot can't open a project made with this one.

Overshoot needs a Mac with Apple silicon and macOS 13 or newer. How everything works: https://github.com/followruhulamin/Overshoot

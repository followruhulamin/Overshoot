# three.js and Blender

## three.js

A layer with `data-three="three/globe.js"` shows a scene. three.js 0.188.0 is part of the app, so scenes work without the internet and look the same later. Import it by name: `three`, `three/addons/…`. `scripts/vendor-three.mjs` brings in another version.

```js
export const params = { colour: '#4f7cff', speed: 0.5 };

export default async function ({ canvas, width, height, pixelRatio, duration, params }) {
  // make the scene, load models …
  return (time) => { /* draw the scene as it is at this moment */ };
}
```

- `params` are the settings somebody can change in the app: colours, numbers, words, and true or false. The changed ones are kept in `data-params` of the layer, so a scene can be used twice with other settings.
- The function that comes back gets the time in seconds from the start of the layer. It has to draw from that time alone.
- *New… › three.js scene* makes a scene to start from. A 3D model (`.glb`, `.gltf`, `.obj`, `.fbx`, `.stl` and others) that is added to the video gets a scene of its own.
- A scene that uses `pixelRatio` gets lighter with the resolution of the preview. One that has a fixed size does not.
- three.js draws with WebGL here. Its WebGPU renderer is not included.

## Blender

A layer with `data-blender="blender/logo.blend"` shows the frames Blender rendered from that file. Overshoot does not read `.blend` files itself, and never changes them.

- Blender has to be on the Mac. It is looked for in both Applications folders, also as `Blender 4.5.app`, and then with Spotlight.
- **Render frames** runs Blender in the background with the size, frame range, frame rate and engine of the scene. The frames go to `blender/frames/<name>/` as PNG, with a `frames.json`. The old ones stay until all of the new ones are there.
- With *Film › Transparent* the background is clear.
- Scripts inside a `.blend` file stay off. One scene is rendered at a time, and it can be stopped.
- The app says when the scene was changed after its frames were made. *Open in Blender* opens the file.
- *New… › Blender scene* makes a small scene with the size, length and frame rate of the composition.
- Adding a `.blend` file to the video, or giving a layer another one, dedicates that layer to Blender. To make a whole precomp a Blender scene, open the precomp and put the Blender layer in it.

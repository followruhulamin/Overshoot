// Copies three.js into the app, so scenes work without the internet and look the same next year.
//
//   node scripts/vendor-three.mjs 0.188.0            gets that version from npm
//   node scripts/vendor-three.mjs path/to/package    uses a package that is already unpacked
//
// Only what is useful in a video comes along: loaders, effects, shapes. Everything a chosen file
// imports comes with it.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';

const WANTED = {
  controls: 'OrbitControls',
  curves: 'CurveExtras NURBSCurve NURBSSurface',
  environments: 'RoomEnvironment DebugEnvironment ColorEnvironment',
  geometries: 'BoxLineGeometry ConvexGeometry DecalGeometry ParametricFunctions ParametricGeometry RoundedBoxGeometry TeapotGeometry TextGeometry',
  lights: 'RectAreaLightUniformsLib LightProbeGenerator',
  helpers: 'RectAreaLightHelper',
  lines: 'Line2 LineGeometry LineMaterial LineSegments2 LineSegmentsGeometry Wireframe WireframeGeometry2',
  loaders: 'DRACOLoader EXRLoader FBXLoader FontLoader GLTFLoader HDRLoader LUTCubeLoader MTLLoader OBJLoader PLYLoader RGBELoader STLLoader SVGLoader TTFLoader USDLoader USDZLoader',
  math: 'ColorConverter ConvexHull ImprovedNoise Lut MeshSurfaceSampler SimplexNoise',
  misc: 'GPUComputationRenderer',
  modifiers: 'CurveModifier EdgeSplitModifier SimplifyModifier TessellateModifier',
  objects: 'GroundedSkybox Lensflare MarchingCubes Reflector ShadowMesh Sky Water',
  postprocessing: 'AfterimagePass BloomPass BokehPass ClearPass DotScreenPass EffectComposer FXAAPass FilmPass GlitchPass HalftonePass LUTPass MaskPass OutlinePass OutputPass RenderPass RenderPixelatedPass RenderTransitionPass SMAAPass ShaderPass TexturePass UnrealBloomPass',
  shaders: 'BleachBypassShader BrightnessContrastShader ColorCorrectionShader ColorifyShader CopyShader FocusShader HorizontalBlurShader HorizontalTiltShiftShader HueSaturationShader KaleidoShader LuminosityShader MirrorShader RGBShiftShader SepiaShader SobelOperatorShader TechnicolorShader ToonShader TriangleBlurShader VerticalBlurShader VerticalTiltShiftShader VignetteShader',
  utils: 'BufferGeometryUtils SceneUtils SkeletonUtils',
  libs: 'meshopt_decoder.module',
};
/** Small models are often packed with Draco. This is what unpacks them. */
const FOLDERS = ['libs/draco/gltf'];
/** Files that three.js gets from the internet. These come along too, and pages find them here. */
const OUTSIDE = { 'https://cdn.jsdelivr.net/npm/opentype.js@1.3.4/+esm': { package: 'opentype.js@1.3.4', file: 'dist/opentype.module.js', name: 'opentype.module.js' } };

const source = process.argv[2];
if (!source) throw new Error('Which version? For example: node scripts/vendor-three.mjs 0.188.0');
const folder = existsSync(source) ? source : download(`three@${source}`);
const target = new URL('../src/vendor/three/', import.meta.url).pathname;
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });

const { version } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
for (const file of ['three.module.js', 'three.core.js']) cpSync(join(folder, 'build', file), join(target, file));
cpSync(join(folder, 'LICENSE'), join(target, 'LICENSE'));

const addons = join(folder, 'examples/jsm');
const imports = { three: '/__overshoot/three/three.module.js', 'three/addons/': '/__overshoot/three/addons/', 'three/examples/jsm/': '/__overshoot/three/addons/' };
const queue = Object.entries(WANTED).flatMap(([place, names]) => names.split(' ').map((name) => `${place}/${name}.js`));
const done = new Set();
while (queue.length) {
  const file = queue.pop();
  if (done.has(file)) continue;
  done.add(file);
  if (!existsSync(join(addons, file))) throw new Error(`This version of three.js has no ${file}. Take it off the list, or find its new name.`);
  const text = readFileSync(join(addons, file), 'utf8');
  const paths = [...text.matchAll(/^\s*(?:import|export)\b[^'"`;]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/gm)].map((found) => found[1] ?? found[2] ?? found[3]);
  for (const path of paths) {
    if (path.startsWith('.')) queue.push(normalize(join(dirname(file), path)));
    else if (OUTSIDE[path]) imports[path] = `/__overshoot/three/${bring(OUTSIDE[path])}`;
    else if (path !== 'three') throw new Error(`${file} needs ${path}, which does not come along. Leave the file out.`);
  }
  mkdirSync(join(target, 'addons', dirname(file)), { recursive: true });
  cpSync(join(addons, file), join(target, 'addons', file));
}
for (const place of FOLDERS) cpSync(join(addons, place), join(target, 'addons', place), { recursive: true });
// Overshoot puts this in every page, so `import * as THREE from 'three'` finds the files above.
writeFileSync(join(target, 'imports.json'), JSON.stringify({ imports }));
writeFileSync(join(target, 'VERSION'), `${version}\n`);
console.log(`three.js ${version}: the build and ${done.size} add-ons are in src/vendor/three.`);

function bring({ package: wanted, file, name }) {
  const from = download(wanted);
  cpSync(join(from, file), join(target, name));
  cpSync(join(from, 'LICENSE'), join(target, `${name}.LICENSE`));
  return name;
}

function download(wanted) {
  if (!/^[\w.-]+@\d+\.\d+\.\d+$/.test(wanted)) throw new Error(`“${wanted}” is not a folder or a version number.`);
  const place = mkdtempSync(join(tmpdir(), 'overshoot-vendor-'));
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', wanted, '--json', '--pack-destination', place], { encoding: 'utf8' }));
  execFileSync('tar', ['-xzf', join(place, filename), '-C', place]);
  return join(place, 'package');
}

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const FILE = '{{model}}';

/** These show up in Overshoot, where they can be changed by hand. */
export const params = { turns: 0.5, tilt: 12, size: 1, light: 1, colour: '#ffffff' };

export default async function ({ canvas, width, height, pixelRatio, duration, params }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  const sun = new THREE.DirectionalLight('#ffffff', 1);
  sun.position.set(3, 5, 4);
  scene.add(sun);

  // Whatever size the model has, it fits in the picture.
  const model = await load(FILE);
  const box = new THREE.Box3().setFromObject(model);
  const middle = box.getCenter(new THREE.Vector3());
  model.position.sub(middle);
  const stand = new THREE.Group();
  stand.add(model);
  scene.add(stand);
  const reach = box.getSize(new THREE.Vector3()).length() / 2 || 1;

  const camera = new THREE.PerspectiveCamera(30, width / height, reach / 100, reach * 100);
  const mixer = model.animations?.length ? new THREE.AnimationMixer(model) : null;
  if (mixer) for (const clip of model.animations) mixer.clipAction(clip).play();

  return (time) => {
    const distance = (reach * 1.15) / Math.sin(THREE.MathUtils.degToRad(Math.min(30, 30 * camera.aspect)) / 2);
    const tilt = THREE.MathUtils.degToRad(params.tilt);
    camera.position.set(0, Math.sin(tilt) * distance, Math.cos(tilt) * distance);
    camera.lookAt(0, 0, 0);
    sun.color.set(params.colour);
    scene.environmentIntensity = params.light;
    stand.scale.setScalar(params.size);
    stand.rotation.y = (time / duration) * params.turns * Math.PI * 2;
    mixer?.setTime(time);
    renderer.render(scene, camera);
  };
}

/** Every kind of file has a loader of its own. */
async function load(path) {
  const kind = path.split('.').pop().toLowerCase();
  const url = `/${path}`;
  const material = new THREE.MeshStandardMaterial({ color: '#c8ccd4', roughness: 0.5 });
  if (kind === 'glb' || kind === 'gltf') {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js');
    const loader = new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('/__overshoot/three/addons/libs/draco/gltf/'));
    const { scene, animations } = await loader.loadAsync(url);
    return Object.assign(scene, { animations });
  }
  if (kind === 'fbx') return new (await import('three/addons/loaders/FBXLoader.js')).FBXLoader().loadAsync(url);
  if (kind === 'obj') {
    const model = await new (await import('three/addons/loaders/OBJLoader.js')).OBJLoader().loadAsync(url);
    model.traverse((one) => one.isMesh && (one.material = material));
    return model;
  }
  if (kind === 'stl') return new THREE.Mesh(await new (await import('three/addons/loaders/STLLoader.js')).STLLoader().loadAsync(url), material);
  if (kind === 'ply') {
    const shape = await new (await import('three/addons/loaders/PLYLoader.js')).PLYLoader().loadAsync(url);
    shape.computeVertexNormals();
    return new THREE.Mesh(shape, shape.hasAttribute('color') ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }) : material);
  }
  if (/^usd/.test(kind)) return new (await import('three/addons/loaders/USDLoader.js')).USDLoader().loadAsync(url);
  throw new Error(`${path} can’t be shown. Export it as GLB, FBX, OBJ or STL.`);
}

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/** These show up in Overshoot, where they can be changed by hand. */
export const params = { colour: '#4f7cff', size: 1.6, turns: 0.5 };

export default function ({ canvas, width, height, pixelRatio, duration, params }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 100);
  camera.position.set(0, 1.2, 7);
  camera.lookAt(0, 0, 0);

  const sun = new THREE.DirectionalLight('#ffffff', 3);
  sun.position.set(3, 5, 4);
  scene.add(sun, new THREE.HemisphereLight('#ffffff', '#445566', 1.6));

  const box = new THREE.Mesh(new RoundedBoxGeometry(1, 1, 1, 6, 0.12), new THREE.MeshStandardMaterial({ roughness: 0.35 }));
  scene.add(box);

  // Overshoot asks for one moment at a time, in any order. So everything follows from `time`.
  return (time) => {
    box.material.color.set(params.colour);
    box.scale.setScalar(params.size);
    box.rotation.set(0.35, (time / duration) * params.turns * Math.PI * 2, 0);
    renderer.render(scene, camera);
  };
}

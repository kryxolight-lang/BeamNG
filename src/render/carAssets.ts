/**
 * Imported car models.
 *
 * The models are the Kenney Car Kit (Creative Commons Zero), downloaded as
 * glTF binaries and served from `public/models/cars`.  Every model is
 * measured once - the size of its body and the radius of its wheels - so it
 * can be fitted to the vehicle profile the simulation uses.
 *
 * The body of a model is a single vertex buffer with one index range per
 * material.  The loader merges those ranges into one geometry with groups,
 * so the whole shell can be deformed as a single mesh.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { assetUrl } from '../core/assets';

export interface CarAsset {
  /** the file the model came from */
  url: string;
  /** the merged body of the model, in model space */
  geometry: THREE.BufferGeometry;
  /** the material of every group of the geometry */
  groupMaterials: THREE.Material[];
  /** the name of every group material, so the game can map them */
  groupNames: string[];
  /** the bounds of every group, in model space */
  groupBounds: THREE.Box3[];
  /**
   * the bounds of the lower part of every group.  For the windows this is
   * the belt line of the car, which is where the cabin starts.
   */
  groupBeltBounds: THREE.Box3[];
  /** length of the body along the driving axis */
  length: number;
  /** width of the body */
  width: number;
  /** height of the roof above the ground of the model */
  height: number;
  /** height of the floor of the body above the ground */
  floor: number;
  /** radius of the wheels */
  wheelRadius: number;
  /** distance between the two axles */
  wheelbase: number;
  /** distance between the wheels of one axle */
  track: number;
}

const loader = new GLTFLoader();
const cache = new Map<string, Promise<CarAsset>>();

/**
 * Merges the primitives of the body into one geometry.  The primitives of a
 * model share their vertex buffer, so only the index ranges have to be
 * merged; the result keeps one group per material.
 */
function mergeBody(body: THREE.Object3D): {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  names: string[];
  bounds: THREE.Box3[];
  beltBounds: THREE.Box3[];
} {
  const meshes: THREE.Mesh[] = [];
  body.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) meshes.push(obj as THREE.Mesh);
  });
  if (!meshes.length) throw new Error('the model has no body');

  // the primitives share their attributes, so the first one provides them
  const source = meshes[0];
  const position = source.geometry.getAttribute('position') as THREE.BufferAttribute;
  const normal = source.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const uv = source.geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', position.clone());
  if (normal) geometry.setAttribute('normal', normal.clone());
  if (uv) geometry.setAttribute('uv', uv.clone());
  // the body node carries the offset between the mesh and the ground plane
  geometry.applyMatrix4(body.matrixWorld);

  const indices: number[] = [];
  const materials: THREE.Material[] = [];
  const names: string[] = [];
  const bounds: THREE.Box3[] = [];
  const beltBounds: THREE.Box3[] = [];
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  let start = 0;
  for (const mesh of meshes) {
    const index = mesh.geometry.getIndex();
    if (!index) continue;
    const array = index.array;
    for (let i = 0; i < array.length; i++) indices.push(array[i]);
    geometry.addGroup(start, array.length, materials.length);
    start += array.length;
    const material = mesh.material as THREE.Material;
    materials.push(material);
    names.push(material.name);
    // the bounds of the group, so the cabin of the model can be found
    const box = new THREE.Box3();
    for (let i = 0; i < array.length; i++) {
      const v = array[i];
      box.expandByPoint(new THREE.Vector3(pos.getX(v), pos.getY(v), pos.getZ(v)));
    }
    bounds.push(box);
    // the lower half of the group holds the belt line of the car
    const belt = new THREE.Box3();
    const limit = box.min.y + (box.max.y - box.min.y) * 0.45;
    for (let i = 0; i < array.length; i++) {
      const v = array[i];
      if (pos.getY(v) > limit) continue;
      belt.expandByPoint(new THREE.Vector3(pos.getX(v), pos.getY(v), pos.getZ(v)));
    }
    beltBounds.push(belt.isEmpty() ? box.clone() : belt);
  }
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, materials, names, bounds, beltBounds };
}

/** Measures a wheel: the axle of the wheel lies along the X axis. */
function measureWheel(node: THREE.Object3D): { radius: number; centre: THREE.Vector3 } {
  const box = new THREE.Box3().setFromObject(node);
  const size = new THREE.Vector3();
  box.getSize(size);
  const radius = Math.max(size.y, size.z) * 0.5;
  const centre = new THREE.Vector3();
  box.getCenter(centre);
  return { radius, centre };
}

function buildAsset(url: string, gltf: { scene: THREE.Group }): CarAsset {
  const root = gltf.scene;
  root.updateMatrixWorld(true);

  const bodyNode = root.getObjectByName('body');
  if (!bodyNode) throw new Error(`${url} has no body`);
  const merged = mergeBody(bodyNode);

  const bodyBox = merged.geometry.boundingBox!;
  const size = new THREE.Vector3();
  bodyBox.getSize(size);

  const wheelNodes: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (/^wheel_/i.test(obj.name)) wheelNodes.push(obj);
  });
  if (!wheelNodes.length) throw new Error(`${url} has no wheels`);

  const wheels = wheelNodes.map((node) => measureWheel(node));
  const front = wheels.filter((_, i) => /front/i.test(wheelNodes[i].name));
  const rear = wheels.filter((_, i) => !/front/i.test(wheelNodes[i].name));
  const frontZ = front.length ? front[0].centre.z : 0;
  const rearZ = rear.length ? rear[0].centre.z : 0;
  const leftX = wheels.find((_, i) => /left/i.test(wheelNodes[i].name))?.centre.x ?? 0;
  const rightX = wheels.find((_, i) => /right/i.test(wheelNodes[i].name))?.centre.x ?? 0;

  return {
    url,
    geometry: merged.geometry,
    groupMaterials: merged.materials,
    groupNames: merged.names,
    groupBounds: merged.bounds,
    groupBeltBounds: merged.beltBounds,
    length: size.z,
    width: size.x,
    height: bodyBox.max.y,
    floor: bodyBox.min.y,
    wheelRadius: wheels[0].radius,
    wheelbase: Math.abs(frontZ - rearZ),
    track: Math.abs(leftX - rightX),
  };
}

/**
 * Reads a car model from raw bytes and measures it.  The tests use this to
 * read the models from the disk instead of downloading them.
 */
export async function parseCarAsset(url: string, bytes: ArrayBuffer): Promise<CarAsset> {
  const gltf = await loader.parseAsync(bytes, '');
  return buildAsset(url, gltf);
}

/**
 * Loads a car model and measures it.  The result is cached, so asking for
 * the same model twice only downloads it once.
 */
export function loadCarAsset(url: string): Promise<CarAsset> {
  let entry = cache.get(url);
  if (!entry) {
    entry = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`could not load ${url}: ${res.status}`);
      const buffer = await res.arrayBuffer();
      const gltf = await loader.parseAsync(buffer, '');
      return buildAsset(url, gltf);
    })();
    cache.set(url, entry);
    entry.catch(() => cache.delete(url));
  }
  return entry;
}

/**
 * How a model fits into the game.
 */
export interface CarFit {
  /** the matrix that places the model in the body frame of the vehicle */
  matrix: THREE.Matrix4;
  /** the height the body of the car takes with this fit */
  height: number;
  /** the scale of the model */
  scale: THREE.Vector3;
}

/**
 * Fits a model onto the vehicle profile.
 *
 * The model is built with the length along Z, the width along X and the
 * ground at Y = 0, while the game drives along X with the width along Z.  The
 * matrix therefore scales the model to the size of the vehicle, turns it by
 * 90 degrees and moves it onto the ground.
 *
 * The height of the model follows from the wheels: the game builds the
 * wheels itself, so they have to be the same size as the ones of the model.
 * That keeps the proportions of the car - the big wheels of a low poly car
 * stay big.
 */
export function fitModel(
  asset: CarAsset,
  target: { length: number; width: number; floor: number; wheelRadius: number },
): CarFit {
  const box = asset.geometry.boundingBox!;
  const size = new THREE.Vector3();
  box.getSize(size);
  const centre = new THREE.Vector3();
  box.getCenter(centre);

  const sx = target.length / Math.max(0.01, asset.length);
  const sy = target.wheelRadius / Math.max(0.01, asset.wheelRadius);
  const sz = target.width / Math.max(0.01, asset.width);

  // the model is scaled in its own space first (x = width, z = length)
  const scale = new THREE.Matrix4().makeScale(sz, sy, sx);
  // -90 degrees about Y: the nose of the model ends up pointing along +X
  const rotate = new THREE.Matrix4().makeRotationY(-Math.PI / 2);
  // the centre of the model ends up on the origin and its floor on the
  // ground clearance of the vehicle
  const translate = new THREE.Matrix4().makeTranslation(
    centre.z * sx,
    target.floor - asset.floor * sy,
    -centre.x * sz,
  );

  const matrix = new THREE.Matrix4().copy(translate);
  matrix.multiply(rotate);
  matrix.multiply(scale);

  return {
    matrix,
    height: target.floor + (asset.height - asset.floor) * sy,
    scale: new THREE.Vector3(sz, sy, sx),
  };
}

/** The URL of an imported model. */
export function carModelUrl(name: string): string {
  return assetUrl(`models/cars/${name}.glb`);
}

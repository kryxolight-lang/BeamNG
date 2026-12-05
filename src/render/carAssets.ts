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
  /** the driver that sits in the car, if the model has one */
  driver?: { geometry: THREE.BufferGeometry; material: THREE.Material };
  /**
   * Whether the model faces the other way.
   *
   * The models of the Car Kit are built with their nose towards negative Z,
   * while the karts are built with their nose towards positive Z.
   */
  reversed: boolean;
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
    const mesh = obj as THREE.Mesh;
    // the wheels are rebuilt by the game and the driver sits in the seat,
    // so neither of them belongs to the bodywork
    if (mesh.isMesh && !isWheel(mesh.name) && !isDriver(mesh.name)) meshes.push(mesh);
  });
  if (!meshes.length) throw new Error('the model has no body');

  // The primitives of the Car Kit share their vertex buffer, so only the
  // index ranges have to be merged.  The karts of the other kits keep every
  // part in a buffer of its own, so those have to be concatenated.
  const source = meshes[0];
  const position = source.geometry.getAttribute('position') as THREE.BufferAttribute;
  const shared = meshes.every(
    (m) => m.geometry.getAttribute('position') === position,
  );

  const geometry = new THREE.BufferGeometry();
  const indices: number[] = [];
  const materials: THREE.Material[] = [];
  const names: string[] = [];
  const bounds: THREE.Box3[] = [];
  const beltBounds: THREE.Box3[] = [];

  if (shared) {
    const normal = source.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const uv = source.geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;
    geometry.setAttribute('position', position.clone());
    if (normal) geometry.setAttribute('normal', normal.clone());
    if (uv) geometry.setAttribute('uv', uv.clone());
    // the body node carries the offset between the mesh and the ground plane
    geometry.applyMatrix4(body.matrixWorld);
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
  } else {
    // every part keeps its own vertices, so they are copied one after the
    // other and the indices are moved along
    const outPos: number[] = [];
    const outNrm: number[] = [];
    const outUv: number[] = [];
    let start = 0;
    const inverse = new THREE.Matrix4().copy(body.matrixWorld).invert();
    for (const mesh of meshes) {
      const geo = mesh.geometry.clone();
      // the part is placed where it sits inside the body
      const local = new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld);
      geo.applyMatrix4(local);
      const p = geo.getAttribute('position') as THREE.BufferAttribute;
      const n = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
      const index = geo.getIndex();
      const count = p.count;
      for (let i = 0; i < count; i++) {
        outPos.push(p.getX(i), p.getY(i), p.getZ(i));
        if (n) outNrm.push(n.getX(i), n.getY(i), n.getZ(i));
        if (uv) outUv.push(uv.getX(i), uv.getY(i));
      }
      const array = index ? index.array : null;
      const length = array ? array.length : count;
      for (let i = 0; i < length; i++) {
        indices.push((array ? array[i] : i) + start);
      }
      geometry.addGroup(start, length, materials.length);
      start += count;
      const material = mesh.material as THREE.Material;
      materials.push(material);
      names.push(material.name);
      const box = new THREE.Box3();
      for (let i = 0; i < count; i++) {
        box.expandByPoint(new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)));
      }
      bounds.push(box);
      const belt = new THREE.Box3();
      const limit = box.min.y + (box.max.y - box.min.y) * 0.45;
      for (let i = 0; i < count; i++) {
        if (p.getY(i) > limit) continue;
        belt.expandByPoint(new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)));
      }
      beltBounds.push(belt.isEmpty() ? box.clone() : belt);
      geo.dispose();
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
    if (outNrm.length) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
    if (outUv.length) geometry.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
    // the body node carries the offset between the mesh and the ground plane
    geometry.applyMatrix4(body.matrixWorld);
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

/** Whether a mesh of a model is one of its wheels. */
export function isWheel(name: string): boolean {
  return /^wheel[-_]/i.test(name);
}

/** Whether a mesh of a model is the driver that sits in it. */
export function isDriver(name: string): boolean {
  return /^(character|driver)$/i.test(name);
}

/**
 * Finds the body of a model.
 *
 * The models of the Car Kit keep the body in a node of its own, but the
 * karts and the trucks of the other kits build the whole car in one node.
 */
function findBody(root: THREE.Object3D): THREE.Object3D | undefined {
  const named = root.getObjectByName('body');
  if (named) return named;
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    // the wheels and the driver are not part of the body
    if (mesh.isMesh && !isWheel(mesh.name) && !isDriver(mesh.name)) {
      meshes.push(mesh);
    }
  });
  if (!meshes.length) return undefined;
  if (meshes.length === 1) return meshes[0];
  // the body of a model with several parts is the group they share
  let parent = meshes[0].parent;
  while (parent && parent !== root && !meshes.every((m) => m.parent === parent)) {
    parent = parent.parent;
  }
  return parent ?? meshes[0];
}

function buildAsset(url: string, gltf: { scene: THREE.Group }): CarAsset {
  const root = gltf.scene;
  root.updateMatrixWorld(true);

  const bodyNode = findBody(root);
  if (!bodyNode) throw new Error(`${url} has no body`);
  const merged = mergeBody(bodyNode);

  const bodyBox = merged.geometry.boundingBox!;
  const size = new THREE.Vector3();
  bodyBox.getSize(size);

  const wheelNodes: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (isWheel(obj.name)) wheelNodes.push(obj);
  });
  if (!wheelNodes.length) throw new Error(`${url} has no wheels`);

  const wheels = wheelNodes.map((node) => measureWheel(node));
  const front = wheels.filter((_, i) => /front/i.test(wheelNodes[i].name));
  const rear = wheels.filter((_, i) => !/front/i.test(wheelNodes[i].name));
  const frontZ = front.length ? front[0].centre.z : 0;
  const rearZ = rear.length ? rear[0].centre.z : 0;
  // the nose of a model points towards negative Z, unless it is built the
  // other way round
  const reversed = frontZ > rearZ;
  const leftX = wheels.find((_, i) => /left/i.test(wheelNodes[i].name))?.centre.x ?? 0;
  const rightX = wheels.find((_, i) => /right/i.test(wheelNodes[i].name))?.centre.x ?? 0;

  // the driver of a kart is a part of the model that does not deform
  let driver: CarAsset['driver'];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !isDriver(mesh.name)) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);
    driver = { geometry: geo, material: mesh.material as THREE.Material };
  });

  return {
    url,
    geometry: merged.geometry,
    driver,
    reversed,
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
      // the folder of the model is the base of the loader, so it can find
      // the colour map that sits next to the model
      const base = url.slice(0, url.lastIndexOf('/') + 1);
      const gltf = await loader.parseAsync(buffer, base);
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
  // a quarter turn about Y: the nose of the model ends up pointing along +X
  const turn = asset.reversed ? Math.PI / 2 : -Math.PI / 2;
  const rotate = new THREE.Matrix4().makeRotationY(turn);
  // the centre of the model ends up on the origin and its floor on the
  // ground clearance of the vehicle
  const sign = asset.reversed ? -1 : 1;
  const translate = new THREE.Matrix4().makeTranslation(
    sign * centre.z * sx,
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

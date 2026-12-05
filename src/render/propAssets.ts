/**
 * The models of the scenery.
 *
 * The trees, the rocks and the bushes of the maps come from the Kenney
 * Nature Kit, the buildings from the Kenney Fantasy Town Kit.  The models
 * are grouped by the kit they belong to, because a kit has its own colour
 * map that sits next to its models.
 *
 * The models are merged into a single geometry, so a forest of a few
 * hundred trees costs one draw call.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import { assetUrl } from '../core/assets';

export interface PropModel {
  /** the geometry of the model, with one group per material */
  geometry: THREE.BufferGeometry;
  /** the material of every group */
  materials: THREE.Material[];
  /** how far the model reaches below its origin */
  sink: number;
  /** the size of the model */
  size: THREE.Vector3;
}

/** The kits of the scenery. */
export type PropKit = 'nature' | 'town';

const loader = new GLTFLoader();
const cache = new Map<string, Promise<PropModel>>();

/**
 * The colours of the scenery.
 *
 * The models of the Nature Kit name their materials after the part of the
 * plant they belong to, but the colour of the material itself is a washed
 * out stand in.  The palette below gives the trees, the rocks and the
 * bushes the colours they are supposed to have.
 */
const PALETTE: Record<string, string> = {
  woodbark: '#6d4a2a',
  woodbarkdark: '#4d3219',
  wood: '#8b5c30',
  wooddark: '#6a4322',
  woodinner: '#a8834f',
  leafsgreen: '#3f8f3a',
  leafsdark: '#2b6a29',
  leafsfall: '#c08a2e',
  grass: '#4f8f3f',
  dirt: '#7c5d3d',
  stone: '#9aa0a5',
  stonedark: '#6d7378',
  colorred: '#bf3b2c',
  colorreddark: '#96271c',
  coloryellow: '#dfb13a',
  water: '#3d7fd0',
  _defaultmat: '#b4b8bd',
};

/** The folder of a kit. */
function kitOf(name: string): PropKit {
  return name.startsWith('town/') ? 'town' : 'nature';
}

/** The file of a model, without the folder of the kit. */
function fileOf(name: string): string {
  const slash = name.indexOf('/');
  return slash >= 0 ? name.slice(slash + 1) : name;
}

/** The URL of a scenery model. */
export function propModelUrl(name: string): string {
  return assetUrl(`models/props/${kitOf(name)}/${fileOf(name)}.glb`);
}

/** Merges the meshes of a model into one geometry. */
function mergeModel(root: THREE.Object3D): PropModel {
  const meshes: THREE.Mesh[] = [];
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  for (const mesh of meshes) {
    const geo = mesh.geometry.clone();
    // the models are built around their own origin, so the transform of the
    // mesh is baked into the geometry
    geo.applyMatrix4(mesh.matrixWorld);
    // every model needs the same attributes, so the missing ones are added
    if (!geo.getAttribute('uv')) {
      const count = geo.getAttribute('position').count;
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    // the tangent is only used by the models that carry a texture
    if (!geo.getAttribute('tangent')) geo.deleteAttribute('tangent');
    geometries.push(geo);
    materials.push(mesh.material as THREE.Material);
  }
  const geometry = mergeGeometries(geometries, true) ?? geometries[0];
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const box = geometry.boundingBox ?? new THREE.Box3();
  return {
    geometry,
    materials,
    sink: box.min.y,
    size: box.getSize(new THREE.Vector3()),
  };
}

/** Loads a scenery model.  The result is cached. */
export function loadPropModel(name: string): Promise<PropModel> {
  let entry = cache.get(name);
  if (!entry) {
    entry = (async () => {
      const url = propModelUrl(name);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`could not load ${name}: ${res.status}`);
      const buffer = await res.arrayBuffer();
      // the loader needs the folder of the model, so it can find the colour
      // map of the kit that the model belongs to
      const base = url.slice(0, url.lastIndexOf('/') + 1);
      const gltf = await loader.parseAsync(buffer, base);
      const model = mergeModel(gltf.scene);
      for (const material of model.materials) {
        const standard = material as THREE.MeshStandardMaterial;
        if (!standard.isMeshStandardMaterial) continue;
        // the models that carry a colour map keep it, the others get their
        // colour from the palette
        if (!standard.map) {
          const colour = PALETTE[standard.name.toLowerCase()];
          if (colour) standard.color.set(colour);
        }
        standard.needsUpdate = true;
      }
      return model;
    })();
    cache.set(name, entry);
    entry.catch(() => cache.delete(name));
  }
  return entry;
}

/** Loads a list of scenery models. */
export async function loadPropModels(names: string[]): Promise<Map<string, PropModel>> {
  const out = new Map<string, PropModel>();
  await Promise.all(
    names.map(async (name) => {
      try {
        out.set(name, await loadPropModel(name));
      } catch {
        // a model that cannot be loaded is simply not drawn
      }
    }),
  );
  return out;
}

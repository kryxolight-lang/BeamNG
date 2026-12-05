/**
 * Splitting a body mesh into the panels it is made of.
 *
 * The simulation tears the car apart panel by panel, so the renderer has to
 * know which piece of the mesh belongs to which panel.  A mesh is split by
 * its triangles: every triangle is given to the panel the classifier picks
 * and the vertices it uses are copied into the geometry of that panel.
 */
import * as THREE from 'three';

import { segmentStations, type Station } from '../vehicles/profile';

/**
 * Splits a geometry into one geometry per panel.
 *
 * The material groups of the source are kept, so the panels of a mesh with
 * several materials still show the right material on every part.
 */
export function splitGeometryByPanel(
  geometry: THREE.BufferGeometry,
  classify: (centre: THREE.Vector3, materialIndex: number) => string,
): Map<string, THREE.BufferGeometry> {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const count = pos.count;
  const index = geometry.getIndex();
  const triCount = index ? index.count / 3 : count / 3;

  // the material of every triangle
  const triMaterial = new Int32Array(triCount);
  for (const group of geometry.groups) {
    const from = Math.floor(group.start / 3);
    const to = Math.floor((group.start + group.count) / 3);
    for (let t = from; t < to && t < triCount; t++) triMaterial[t] = group.materialIndex ?? 0;
  }

  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const centre = new THREE.Vector3();
  const buckets = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    centre.copy(a).add(b).add(c).multiplyScalar(1 / 3);
    const id = classify(centre, triMaterial[t]);
    let list = buckets.get(id);
    if (!list) {
      list = [];
      buckets.set(id, list);
    }
    list.push(t);
  }

  const out = new Map<string, THREE.BufferGeometry>();
  for (const [id, tris] of buckets) {
    out.set(id, buildPanelGeometry(geometry, tris, triMaterial));
  }
  return out;
}

/** Copies the triangles of one panel into a geometry of their own. */
function buildPanelGeometry(
  source: THREE.BufferGeometry,
  tris: number[],
  triMaterial: Int32Array,
): THREE.BufferGeometry {
  const pos = source.getAttribute('position') as THREE.BufferAttribute;
  const nrm = source.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const uv = source.getAttribute('uv') as THREE.BufferAttribute | undefined;
  const index = source.getIndex();

  const remap = new Int32Array(pos.count).fill(-1);
  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];

  const copyVertex = (v: number) => {
    const known = remap[v];
    if (known >= 0) return known;
    const n = outPos.length / 3;
    remap[v] = n;
    outPos.push(pos.getX(v), pos.getY(v), pos.getZ(v));
    if (nrm) outNrm.push(nrm.getX(v), nrm.getY(v), nrm.getZ(v));
    if (uv) outUv.push(uv.getX(v), uv.getY(v));
    return n;
  };

  for (const t of tris) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    outIdx.push(copyVertex(i0), copyVertex(i1), copyVertex(i2));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  if (nrm) geo.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
  if (uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  geo.setIndex(outIdx);

  // the material groups are rebuilt, the triangles of a panel keep the
  // material they had in the source
  let groupStart = 0;
  let groupMaterial = triMaterial[tris[0]] ?? 0;
  for (let i = 0; i < tris.length; i++) {
    const material = triMaterial[tris[i]];
    if (material === groupMaterial) continue;
    geo.addGroup(groupStart, outIdx.length - groupStart, groupMaterial);
    groupStart = outIdx.length;
    groupMaterial = material;
  }
  geo.addGroup(groupStart, outIdx.length - groupStart, groupMaterial);

  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * The panel a length along the car belongs to.  The stations of the profile
 * know where the panels start and end, so the segment that holds the length
 * gives the name of the panel.
 */
export function partAtX(stations: Station[], x: number): string {
  const segs = segmentStations(stations);
  if (!segs.length) return 'body';
  let part = segs[0].part;
  for (const seg of segs) {
    const from = stations[seg.from].x;
    const to = stations[seg.to].x;
    if (x < from) break;
    part = seg.part;
    if (x <= to) break;
  }
  return part;
}

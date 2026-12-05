/**
 * Procedural car model builder.
 *
 * Builds a detailed, separable car model from a vehicle definition:
 *   - body panels lofted from the body profile (each panel is its own mesh so
 *     it can deform, dent and tear off)
 *   - greenhouse with glass (windshield / side / rear)
 *   - wheels with tread, rim, brake disc and caliper
 *   - lights (head / tail / brake / indicator / fog / reverse / light bar)
 *   - mirrors, spoiler, exhaust, bumpers
 *   - interior with dashboard, steering wheel, seats and a digital cluster
 */
import * as THREE from 'three';
import type { VehicleDef, VehicleSnapshot } from '../physics/types';
import type { WasmKernel } from '../physics/wasm';
import { buildSoftBody, type SoftBodyDef } from '../vehicles/softbody';
import { bodyGroundOffset } from '../vehicles/frame';
import {
  SECTION_POINT_COUNT,
  sectionPoints,
  segmentStations,
  type Station,
} from '../vehicles/profile';
import { applyPaintFinish, type MaterialLibrary, type PaintFinish } from './materials';
import { gaugeFaceTexture } from './textures';

export interface DeformableMesh {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  /** 4 node indices per vertex */
  idx: Int32Array;
  /** 4 weights per vertex */
  w: Float32Array;
  vertexCount: number;
  basePositions: Float32Array;
  /** reusable WASM scratch buffers (allocated once) */
  scratch?: {
    src: number;
    idx: number;
    w: number;
    dst: number;
    nrm: number;
    index: number;
    indexCount: number;
  };
}

export interface CarLights {
  head: THREE.Mesh[];
  tail: THREE.Mesh[];
  brake: THREE.Mesh[];
  indicatorL: THREE.Mesh[];
  indicatorR: THREE.Mesh[];
  reverse: THREE.Mesh[];
  fog: THREE.Mesh[];
  barRed: THREE.Mesh[];
  barBlue: THREE.Mesh[];
  headlightSpots: THREE.SpotLight[];
}

export interface CarWheel {
  /** steering pivot, placed at the suspension mount */
  pivot: THREE.Group;
  /** rolling pivot, spins about the lateral axle */
  spin: THREE.Group;
}

export interface CarModel {
  group: THREE.Group;
  /** ground referenced meshes, offset below the rigid body origin */
  body: THREE.Group;
  wheels: CarWheel[];
  deformables: DeformableMesh[];
  lights: CarLights;
  materials: MaterialLibrary;
  parts: Map<string, THREE.Object3D>;
  def: VehicleDef;
  soft: SoftBodyDef;
  /** WASM block holding the rest positions of the soft body lattice */
  restBlock?: number;
  /** headlight / brake light state */
  lightsOn: boolean;
  highBeam: boolean;
  hazards: boolean;
  indicatorLeft: boolean;
  indicatorRight: boolean;
  brakeOn: boolean;
  reverseOn: boolean;
  fogOn: boolean;
  lightbarOn: boolean;
  dispose(): void;
}

/** Bind mesh vertices to the closest soft body nodes. */
function bindToNodes(geometry: THREE.BufferGeometry, nodes: { x: number; y: number; z: number }[]) {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const count = pos.count;
  const idx = new Int32Array(count * 4);
  const w = new Float32Array(count * 4);
  const nodeArray = new Float32Array(nodes.length * 3);
  for (let i = 0; i < nodes.length; i++) {
    nodeArray[i * 3] = nodes[i].x;
    nodeArray[i * 3 + 1] = nodes[i].y;
    nodeArray[i * 3 + 2] = nodes[i].z;
  }
  const d = new Float32Array(4);
  const best = new Int32Array(4);
  for (let v = 0; v < count; v++) {
    const px = pos.getX(v);
    const py = pos.getY(v);
    const pz = pos.getZ(v);
    d.fill(Infinity);
    for (let n = 0; n < nodes.length; n++) {
      const dx = px - nodeArray[n * 3];
      const dy = py - nodeArray[n * 3 + 1];
      const dz = pz - nodeArray[n * 3 + 2];
      const dist = dx * dx + dy * dy + dz * dz;
      if (dist < d[3]) {
        if (dist < d[0]) {
          d[3] = d[2];
          d[2] = d[1];
          d[1] = d[0];
          d[0] = dist;
          best[3] = best[2];
          best[2] = best[1];
          best[1] = best[0];
          best[0] = n;
        } else if (dist < d[1]) {
          d[3] = d[2];
          d[2] = d[1];
          d[1] = dist;
          best[3] = best[2];
          best[2] = best[1];
          best[1] = n;
        } else if (dist < d[2]) {
          d[3] = dist;
          best[3] = n;
        }
      }
    }
    const w0 = 1 / (Math.sqrt(d[0]) + 0.06);
    const w1 = 1 / (Math.sqrt(d[1]) + 0.06);
    const w2 = 1 / (Math.sqrt(d[2]) + 0.06);
    const w3 = 1 / (Math.sqrt(d[3]) + 0.06);
    const sum = w0 + w1 + w2 + w3;
    idx[v * 4] = best[0];
    idx[v * 4 + 1] = best[1];
    idx[v * 4 + 2] = best[2];
    idx[v * 4 + 3] = best[3];
    w[v * 4] = w0 / sum;
    w[v * 4 + 1] = w1 / sum;
    w[v * 4 + 2] = w2 / sum;
    w[v * 4 + 3] = w3 / sum;
  }
  return { idx, w };
}

/** Build a lofted geometry from a range of stations. */
function loftGeometry(
  stations: Station[],
  sections: number[][],
  from: number,
  to: number,
  capStart: boolean,
  capEnd: boolean,
): THREE.BufferGeometry | null {
  if (to < from) return null;
  const K = SECTION_POINT_COUNT;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const rows = to - from + 1;
  for (let i = from; i <= to; i++) {
    const st = stations[i];
    const sec = sections[i];
    for (let j = 0; j < K; j++) {
      positions.push(st.x, sec[j * 2 + 1], sec[j * 2]);
      uvs.push(i / Math.max(1, stations.length - 1), j / K);
    }
  }
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < K; j++) {
      const j2 = (j + 1) % K;
      const a = i * K + j;
      const b = i * K + j2;
      const c = (i + 1) * K + j2;
      const d = (i + 1) * K + j;
      indices.push(a, d, c, a, c, b);
    }
  }
  // caps
  const addCap = (row: number, reverse: boolean) => {
    const base = row * K;
    for (let j = 1; j < K - 1; j++) {
      if (reverse) indices.push(base, base + j + 1, base + j);
      else indices.push(base, base + j, base + j + 1);
    }
  };
  if (capStart) addCap(0, true);
  if (capEnd) addCap(rows - 1, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Simple rounded box used for bumpers, mirrors, spoilers etc. */
function roundedBox(w: number, h: number, d: number, radius: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const half = new THREE.Vector3(w / 2, h / 2, d / 2);
  const r = Math.min(radius, half.x, half.y, half.z);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const inner = new THREE.Vector3(
      Math.max(-half.x + r, Math.min(half.x - r, v.x)),
      Math.max(-half.y + r, Math.min(half.y - r, v.y)),
      Math.max(-half.z + r, Math.min(half.z - r, v.z)),
    );
    const dir = v.clone().sub(inner);
    if (dir.lengthSq() > 1e-8) {
      dir.normalize().multiplyScalar(r);
      v.copy(inner).add(dir);
    }
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

function makeWheel(def: VehicleDef, materials: MaterialLibrary, index: number): THREE.Group {
  const w = def.wheels[index];
  const group = new THREE.Group();
  const radius = w.radius;
  const width = w.width;

  // tyre (lathe profile so the shoulders are rounded)
  const profile: THREE.Vector2[] = [];
  const rimR = w.rimRadius;
  profile.push(new THREE.Vector2(rimR, -width * 0.5));
  profile.push(new THREE.Vector2(radius * 0.93, -width * 0.52));
  profile.push(new THREE.Vector2(radius * 0.99, -width * 0.42));
  profile.push(new THREE.Vector2(radius, -width * 0.28));
  profile.push(new THREE.Vector2(radius, width * 0.28));
  profile.push(new THREE.Vector2(radius * 0.99, width * 0.42));
  profile.push(new THREE.Vector2(radius * 0.93, width * 0.52));
  profile.push(new THREE.Vector2(rimR, width * 0.5));
  const tyreGeo = new THREE.LatheGeometry(profile, 26);
  tyreGeo.rotateX(Math.PI / 2);
  const tyre = new THREE.Mesh(tyreGeo, materials.rubber);
  tyre.castShadow = true;
  group.add(tyre);

  // rim barrel
  const rimGeo = new THREE.CylinderGeometry(rimR, rimR, width * 0.92, 24, 1, true);
  rimGeo.rotateX(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, materials.rim);
  rim.castShadow = true;
  group.add(rim);

  // spokes.  The wheel rolls about the lateral Z axis, so the spokes lie in
  // the XY plane: the box is long in the radial direction, wide in the
  // tangential one and thin along the axle.
  const spokeCount = 5;
  for (let i = 0; i < spokeCount; i++) {
    const angle = (i / spokeCount) * Math.PI * 2;
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(rimR * 0.92, rimR * 0.26, width * 0.34),
      materials.rim,
    );
    spoke.rotation.z = angle;
    spoke.position.set(
      Math.cos(angle) * rimR * 0.42,
      Math.sin(angle) * rimR * 0.42,
      0,
    );
    group.add(spoke);
  }
  // hub
  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(rimR * 0.22, rimR * 0.22, width * 0.5, 12),
    materials.chrome,
  );
  hub.rotation.x = Math.PI / 2;
  group.add(hub);

  // brake disc + caliper
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.66, radius * 0.66, width * 0.16, 20),
    materials.disc,
  );
  disc.rotation.x = Math.PI / 2;
  group.add(disc);
  const caliper = new THREE.Mesh(
    new THREE.BoxGeometry(radius * 0.3, radius * 0.42, width * 0.3),
    materials.caliper,
  );
  caliper.position.set(0, radius * 0.48, width * 0.12);
  group.add(caliper);

  return group;
}

function makeSeat(materials: MaterialLibrary): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(roundedBox(0.46, 0.12, 0.5, 0.05), materials.seat);
  base.position.y = 0.18;
  g.add(base);
  const back = new THREE.Mesh(roundedBox(0.46, 0.62, 0.14, 0.05), materials.seat);
  back.position.set(0, 0.48, -0.2);
  back.rotation.x = -0.12;
  g.add(back);
  const bolsterL = new THREE.Mesh(roundedBox(0.08, 0.5, 0.16, 0.04), materials.seat);
  bolsterL.position.set(-0.2, 0.45, -0.14);
  g.add(bolsterL);
  const bolsterR = bolsterL.clone();
  bolsterR.position.x = 0.2;
  g.add(bolsterR);
  const head = new THREE.Mesh(roundedBox(0.24, 0.16, 0.1, 0.04), materials.seat);
  head.position.set(0, 0.82, -0.24);
  g.add(head);
  return g;
}

export function buildCarModel(
  def: VehicleDef,
  materials: MaterialLibrary,
  opts: { mobile?: boolean; kerb?: number } = {},
): CarModel {
  // `group` is the rigid body frame: it carries the position and the
  // orientation the simulation reports.  `body` holds the meshes, which are
  // authored against the ground plane, and is offset by the height of the
  // rigid body origin above the ground.
  const group = new THREE.Group();
  const body = new THREE.Group();
  body.position.y = -bodyGroundOffset(def);
  group.add(body);
  const soft = buildSoftBody(def);
  const deformables: DeformableMesh[] = [];
  const parts = new Map<string, THREE.Object3D>();
  const lights: CarLights = {
    head: [],
    tail: [],
    brake: [],
    indicatorL: [],
    indicatorR: [],
    reverse: [],
    fog: [],
    barRed: [],
    barBlue: [],
    headlightSpots: [],
  };

  const stations = soft.stations;
  const sections = stations.map((s) => sectionPoints(s, []));
  // The painted body covers the whole car.  The cabin stations contribute
  // their lower section (floor to belt line) as well - only the part above
  // the belt line belongs to the greenhouse, and leaving it out would leave
  // a hole in the middle of the car.
  const bodyParts = stations;
  const bodySections = sections;

  // ---------------------------------------------------------------- body ----
  const segs = segmentStations(bodyParts);
  for (const seg of segs) {
    const geo = loftGeometry(
      bodyParts,
      bodySections,
      seg.from,
      seg.to,
      seg.from === 0,
      seg.to === bodyParts.length - 1,
    );
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, materials.paint);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `body:${seg.part}`;
    body.add(mesh);
    const binding = bindToNodes(geo, soft.nodes);
    deformables.push({
      mesh,
      geometry: geo,
      idx: binding.idx,
      w: binding.w,
      vertexCount: geo.getAttribute('position').count,
      basePositions: new Float32Array((geo.getAttribute('position') as THREE.BufferAttribute).array),
    });
    // side specific panels get their own object so they can tear off
    const partId = seg.part;
    if (partId !== 'body') {
      if (!parts.has(partId)) {
        const holder = new THREE.Group();
        holder.name = partId;
        body.add(holder);
        parts.set(partId, holder);
      }
      const holder = parts.get(partId)!;
      holder.add(mesh);
    }
  }

  // ----------------------------------------------------------- greenhouse ---
  const cabinIdx: number[] = [];
  for (let i = 0; i < stations.length; i++) if (stations[i].roofY > 0) cabinIdx.push(i);
  if (cabinIdx.length >= 2) {
    const cabinStations: Station[] = cabinIdx.map((i) => {
      const s = { ...stations[i] };
      s.yb = s.yt;
      s.yt = s.roofY;
      s.sillW = s.w * s.cabinW;
      s.topW = s.w * s.cabinW * 0.86;
      s.r = Math.min(0.12, (s.yt - s.yb) * 0.3);
      s.arch = 0;
      s.archW = s.w;
      return s;
    });
    const cabinSections = cabinStations.map((s) => sectionPoints(s, []));
    const geo = loftGeometry(cabinStations, cabinSections, 0, cabinStations.length - 1, true, true);
    if (geo) {
      // split into roof (paint) and glass
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
      const index = geo.getIndex()!;
      const glassGeo = new THREE.BufferGeometry();
      const glassPos: number[] = [];
      const glassUv: number[] = [];
      const glassIdx: number[] = [];
      const glassMap = new Map<number, number>();
      const roofGeo = new THREE.BufferGeometry();
      const roofPos: number[] = [];
      const roofUv: number[] = [];
      const roofIdx: number[] = [];
      const roofMap = new Map<number, number>();
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i);
        const b = index.getX(i + 1);
        const c = index.getX(i + 2);
        const ny = (nrm.getY(a) + nrm.getY(b) + nrm.getY(c)) / 3;
        const isRoof = ny > 0.45;
        const target = isRoof ? { pos: roofPos, uv: roofUv, idx: roofIdx, map: roofMap } : {
          pos: glassPos,
          uv: glassUv,
          idx: glassIdx,
          map: glassMap,
        };
        for (const v of [a, b, c]) {
          let ni = target.map.get(v);
          if (ni === undefined) {
            ni = target.pos.length / 3;
            target.map.set(v, ni);
            target.pos.push(pos.getX(v), pos.getY(v), pos.getZ(v));
            target.uv.push(uv.getX(v), uv.getY(v));
          }
          target.idx.push(ni);
        }
      }
      glassGeo.setAttribute('position', new THREE.Float32BufferAttribute(glassPos, 3));
      glassGeo.setAttribute('uv', new THREE.Float32BufferAttribute(glassUv, 2));
      glassGeo.setIndex(glassIdx);
      glassGeo.computeVertexNormals();
      roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3));
      roofGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roofUv, 2));
      roofGeo.setIndex(roofIdx);
      roofGeo.computeVertexNormals();

      const glassMesh = new THREE.Mesh(glassGeo, materials.glass);
      glassMesh.name = 'glass';
      glassMesh.renderOrder = 3;
      body.add(glassMesh);
      const roofMesh = new THREE.Mesh(roofGeo, materials.paint);
      roofMesh.castShadow = true;
      roofMesh.name = 'roof';
      body.add(roofMesh);
      parts.set('glass', glassMesh);
      parts.set('roof', roofMesh);

      const glassBinding = bindToNodes(glassGeo, soft.nodes);
      deformables.push({
        mesh: glassMesh,
        geometry: glassGeo,
        idx: glassBinding.idx,
        w: glassBinding.w,
        vertexCount: glassGeo.getAttribute('position').count,
        basePositions: new Float32Array((glassGeo.getAttribute('position') as THREE.BufferAttribute).array),
      });
      const roofBinding = bindToNodes(roofGeo, soft.nodes);
      deformables.push({
        mesh: roofMesh,
        geometry: roofGeo,
        idx: roofBinding.idx,
        w: roofBinding.w,
        vertexCount: roofGeo.getAttribute('position').count,
        basePositions: new Float32Array((roofGeo.getAttribute('position') as THREE.BufferAttribute).array),
      });
    }
  }

  // ---------------------------------------------------------------- trim ----
  const halfL = def.length * 0.5;
  const halfW = def.width * 0.5;
  const deckY = def.profile.belt;

  // The bumpers have to line up with the lofted body: the profile narrows
  // towards the nose and the tail, so a bumper sized from `def.width` would
  // stick out past the bodywork like a beam.  Derive the width and the
  // position from the first / last cross section instead.
  const sectionHalfWidth = (sec: number[]) => {
    let m = 0;
    for (let j = 0; j < sec.length; j += 2) m = Math.max(m, Math.abs(sec[j]));
    return m;
  };
  const frontStation = stations[stations.length - 1];
  const rearStation = stations[0];
  const noseHalf = sectionHalfWidth(sections[sections.length - 1]);
  const tailHalf = sectionHalfWidth(sections[0]);

  // bumpers
  // the vehicle frame is +X forward, +Y up, +Z right, so a bumper is deep
  // along X and spans the body width along Z.  They are tucked against the
  // nose / tail so they read as a band of bodywork instead of a beam
  // sticking out of the car.
  const bumperF = new THREE.Mesh(
    roundedBox(0.26, 0.26, noseHalf * 2, 0.08),
    materials.plastic,
  );
  bumperF.position.set(frontStation.x - 0.13, frontStation.yb + 0.13, 0);
  bumperF.castShadow = true;
  body.add(bumperF);
  parts.set('bumperF', bumperF);

  const bumperR = new THREE.Mesh(
    roundedBox(0.26, 0.26, tailHalf * 2, 0.08),
    materials.plastic,
  );
  bumperR.position.set(rearStation.x + 0.13, rearStation.yb + 0.13, 0);
  bumperR.castShadow = true;
  body.add(bumperR);
  parts.set('bumperR', bumperR);

  // side skirts
  const skirt = new THREE.Mesh(
    roundedBox(def.length * 0.42, 0.12, 0.08, 0.03),
    materials.plastic,
  );
  skirt.position.set(0, def.profile.floor + 0.08, halfW * 0.96);
  body.add(skirt);
  const skirt2 = skirt.clone();
  skirt2.position.z = -halfW * 0.96;
  body.add(skirt2);

  // mirrors
  for (const side of [-1, 1]) {
    const stalk = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.05, 0.12),
      materials.plastic,
    );
    stalk.position.set(def.profile.cabinFront - 0.15, deckY + 0.08, side * (halfW * 0.94));
    body.add(stalk);
    const mirror = new THREE.Mesh(roundedBox(0.12, 0.09, 0.16, 0.035), materials.paint);
    mirror.position.set(def.profile.cabinFront - 0.15, deckY + 0.12, side * (halfW * 1.06));
    mirror.castShadow = true;
    body.add(mirror);
    parts.set(side < 0 ? 'mirrorL' : 'mirrorR', mirror);
  }

  // exhaust
  const exhaust = new THREE.Mesh(
    new THREE.CylinderGeometry(0.055, 0.065, 0.22, 12),
    materials.exhaust,
  );
  exhaust.rotation.z = Math.PI / 2;
  exhaust.position.set(-halfL + 0.02, def.profile.floor + 0.04, halfW * 0.42);
  body.add(exhaust);
  parts.set('exhaust', exhaust);

  // spoiler
  const spoiler = new THREE.Group();
  if (def.parts.spoiler) {
    const wide = def.parts.spoiler === 'wingGroupB' ? 1.28 : 1.1;
    const wing = new THREE.Mesh(roundedBox(0.28, 0.035, def.width * wide, 0.02), materials.paintDark);
    wing.position.set(-halfL + 0.42, deckY + 0.3, 0);
    wing.rotation.z = -0.12;
    wing.castShadow = true;
    spoiler.add(wing);
    for (const side of [-1, 1]) {
      const support = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.26, 0.03),
        materials.plastic,
      );
      support.position.set(-halfL + 0.42, deckY + 0.16, side * def.width * 0.32);
      spoiler.add(support);
    }
  }
  body.add(spoiler);
  parts.set('spoiler', spoiler);

  // ---------------------------------------------------------------- lights --
  const headY = deckY - 0.12;
  const headX = halfL - 0.22;
  for (const side of [-1, 1]) {
    const head = new THREE.Mesh(roundedBox(0.16, 0.16, 0.34, 0.06), materials.headlight);
    head.position.set(headX, headY, side * halfW * 0.62);
    body.add(head);
    lights.head.push(head);

    const fog = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, 0.05, 10),
      materials.fog,
    );
    fog.rotation.z = Math.PI / 2;
    fog.position.set(halfL - 0.1, def.profile.floor + 0.2, side * halfW * 0.32);
    body.add(fog);
    lights.fog.push(fog);

    const ind = new THREE.Mesh(roundedBox(0.07, 0.12, 0.16, 0.03), materials.indicator);
    ind.position.set(headX - 0.02, headY - 0.16, side * halfW * 0.82);
    body.add(ind);
    (side < 0 ? lights.indicatorL : lights.indicatorR).push(ind);
  }
  // tail lights
  for (const side of [-1, 1]) {
    const tail = new THREE.Mesh(roundedBox(0.1, 0.18, 0.3, 0.05), materials.tail);
    tail.position.set(-halfL + 0.06, headY, side * halfW * 0.66);
    body.add(tail);
    lights.tail.push(tail);

    const brake = new THREE.Mesh(roundedBox(0.06, 0.1, 0.24, 0.03), materials.brake);
    brake.position.set(-halfL + 0.11, headY, side * halfW * 0.66);
    body.add(brake);
    lights.brake.push(brake);

    const rev = new THREE.Mesh(roundedBox(0.05, 0.08, 0.12, 0.02), materials.reverse);
    rev.position.set(-halfL + 0.1, headY - 0.16, side * halfW * 0.3);
    body.add(rev);
    lights.reverse.push(rev);

    const indR = new THREE.Mesh(roundedBox(0.07, 0.12, 0.16, 0.03), materials.indicatorR);
    indR.position.set(-halfL + 0.08, headY - 0.16, side * halfW * 0.82);
    body.add(indR);
    (side < 0 ? lights.indicatorL : lights.indicatorR).push(indR);
  }

  // head light spots (only on desktop / high quality)
  if (!opts.mobile) {
    for (const side of [-1, 1]) {
      const spot = new THREE.SpotLight(0xfff0d0, 0, 60, 0.42, 0.45, 1.4);
      spot.position.set(headX, headY, side * halfW * 0.6);
      spot.target.position.set(headX + 24, -2.5, side * halfW * 1.4);
      body.add(spot);
      body.add(spot.target);
      lights.headlightSpots.push(spot);
    }
  }

  // light bar (police)
  if (def.parts.lights === 'lightbar') {
    const bar = new THREE.Group();
    const base = new THREE.Mesh(roundedBox(0.2, 0.09, def.width * 0.72, 0.03), materials.plastic);
    bar.add(base);
    for (let i = 0; i < 4; i++) {
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.07, def.width * 0.13),
        i % 2 === 0 ? materials.lightbarRed : materials.lightbarBlue,
      );
      seg.position.z = (i - 1.5) * def.width * 0.17;
      bar.add(seg);
      (i % 2 === 0 ? lights.barRed : lights.barBlue).push(seg);
    }
    bar.position.set(def.profile.cabinFront - 0.5, def.profile.roof + 0.07, 0);
    body.add(bar);
    parts.set('lightbar', bar);
  }

  // ------------------------------------------------------------- interior ---
  const interior = new THREE.Group();
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(def.length * 0.5, 0.05, def.width * 0.78),
    materials.interior,
  );
  floor.position.set(-0.1, def.profile.floor + 0.12, 0);
  interior.add(floor);

  const dash = new THREE.Mesh(
    roundedBox(0.42, 0.26, def.width * 0.8, 0.08),
    materials.interior,
  );
  dash.position.set(def.profile.cabinFront - 0.42, deckY - 0.06, 0);
  dash.rotation.z = 0.12;
  interior.add(dash);

  const cluster = new THREE.Mesh(
    new THREE.PlaneGeometry(0.42, 0.21),
    new THREE.MeshBasicMaterial({ map: gaugeFaceTexture(), toneMapped: false }),
  );
  cluster.position.set(def.profile.cabinFront - 0.62, deckY + 0.02, -0.22);
  cluster.rotation.y = Math.PI;
  cluster.rotation.x = -0.16;
  interior.add(cluster);

  const wheelRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.165, 0.021, 8, 22),
    materials.interior,
  );
  wheelRim.position.set(def.profile.cabinFront - 0.66, deckY - 0.02, -0.28);
  wheelRim.rotation.x = 1.18;
  wheelRim.rotation.y = Math.PI / 2;
  interior.add(wheelRim);
  for (let i = 0; i < 3; i++) {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, 0.02), materials.interior);
    spoke.position.copy(wheelRim.position);
    spoke.rotation.copy(wheelRim.rotation);
    spoke.rotateZ((i / 3) * Math.PI * 2);
    spoke.translateY(0.07);
    interior.add(spoke);
  }
  parts.set('steeringWheel', wheelRim);

  const seatL = makeSeat(materials);
  seatL.position.set(def.profile.cabinFront - 1.15, def.profile.floor + 0.1, -0.34);
  interior.add(seatL);
  const seatR = makeSeat(materials);
  seatR.position.set(def.profile.cabinFront - 1.15, def.profile.floor + 0.1, 0.34);
  interior.add(seatR);
  parts.set('seats', seatL);

  const console3 = new THREE.Mesh(
    roundedBox(0.7, 0.16, 0.24, 0.05),
    materials.interior,
  );
  console3.position.set(def.profile.cabinFront - 1.0, def.profile.floor + 0.2, 0);
  interior.add(console3);
  body.add(interior);
  parts.set('interior', interior);

  // ---------------------------------------------------------------- wheels --
  // The wheel mesh is a lathe around the local Y axis, which is rotated onto
  // the lateral Z axis, so the tyre rolls about Z.  The pivot steers about
  // the vertical axis and the inner group spins about the axle.
  const wheels: CarWheel[] = [];
  for (let i = 0; i < def.wheels.length; i++) {
    const w = def.wheels[i];
    const pivot = new THREE.Group();
    pivot.position.set(w.x, 0, w.z);
    const spin = new THREE.Group();
    spin.add(makeWheel(def, materials, i));
    pivot.add(spin);
    body.add(pivot);
    wheels.push({ pivot, spin });
  }

  // number plate
  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.42, 0.18),
    new THREE.MeshStandardMaterial({ color: 0xe9e9e2, roughness: 0.6 }),
  );
  plate.position.set(-halfL + 0.02, def.profile.floor + 0.2, 0);
  plate.rotation.y = -Math.PI / 2;
  body.add(plate);
  parts.set('plate', plate);

  const model: CarModel = {
    group,
    body,
    wheels,
    deformables,
    lights,
    materials,
    parts,
    def,
    soft,
    lightsOn: false,
    highBeam: false,
    hazards: false,
    indicatorLeft: false,
    indicatorRight: false,
    brakeOn: false,
    reverseOn: false,
    fogOn: false,
    lightbarOn: false,
    dispose() {
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
    },
  };
  return model;
}

/**
 * Puts a car model into the state a vehicle snapshot describes: the body is
 * moved and rotated, the deformed panels are skinned and the wheels are
 * placed on their suspension.
 */
export function applySnapshotToModel(
  model: CarModel,
  snapshot: VehicleSnapshot,
  kernel: WasmKernel,
  nodeBlock: number,
  time = 0,
) {
  model.group.position.set(snapshot.position[0], snapshot.position[1], snapshot.position[2]);
  model.group.quaternion.set(
    snapshot.quaternion[0],
    snapshot.quaternion[1],
    snapshot.quaternion[2],
    snapshot.quaternion[3],
  );
  // the meshes are authored against the ground plane, so they follow the
  // height of the rigid body origin above the ground
  model.body.position.y = -snapshot.groundOffset;

  updateCarModel(model, snapshot, kernel, nodeBlock, model.soft.nodes.length);
  updateCarLights(model, snapshot, time);

  for (let i = 0; i < model.wheels.length && i < snapshot.wheels.length; i++) {
    const w = snapshot.wheels[i];
    const wheel = model.wheels[i];
    // the wheel centre follows the suspension travel
    wheel.pivot.position.y = w.axleY;
    // a positive steer angle turns the wheel towards +Z (right), which is a
    // negative rotation about the vertical axis
    if (i < 2) wheel.pivot.rotation.y = -w.steerAngle;
    // the tyre rolls about the lateral Z axis.  The solver reports the spin
    // with the opposite sign of a right handed rotation, so the visual angle
    // is negated to roll the wheel the right way.
    wheel.spin.rotation.z = -w.rotation;
  }
}

/**
 * Applies the deformed node positions to a car model (CPU skinning through the
 * WASM kernel) and updates the lights.
 */
export function updateCarModel(
  model: CarModel,
  snapshot: VehicleSnapshot,
  kernel: WasmKernel,
  nodeBlock: number,
  nodeCount: number,
) {
  const n = model.soft.nodes.length;

  // The rest positions of the lattice never change, but the memory may have
  // grown and moved, so they are refreshed into their own block each frame.
  const rest = model.restBlock ?? (model.restBlock = kernel.alloc(n * 3 * 4));
  const restBase = rest >> 2;

  // NOTE: allocating can grow the WebAssembly memory, and growing detaches
  // every typed array view on the old buffer.  The views therefore have to be
  // taken *after* the last allocation, otherwise the writes below are
  // silently dropped and the skinning works on stale rest positions.
  const f = kernel.f32;
  const base = nodeBlock >> 2;
  for (let i = 0; i < n; i++) {
    f[base + i] = snapshot.nodes[i * 3];
    f[base + n + i] = snapshot.nodes[i * 3 + 1];
    f[base + 2 * n + i] = snapshot.nodes[i * 3 + 2];
  }
  for (let i = 0; i < n; i++) {
    const node = model.soft.nodes[i];
    f[restBase + i] = node.x;
    f[restBase + n + i] = node.y;
    f[restBase + 2 * n + i] = node.z;
  }

  for (const d of model.deformables) {
    const posAttr = d.geometry.getAttribute('position') as THREE.BufferAttribute;
    const nrmAttr = d.geometry.getAttribute('normal') as THREE.BufferAttribute;
    const count = d.vertexCount;

    // upload skinning attributes once
    if (!d.geometry.getAttribute('aNodeIdx')) {
      d.geometry.setAttribute('aNodeIdx', new THREE.BufferAttribute(d.idx, 4));
      d.geometry.setAttribute('aNodeW', new THREE.BufferAttribute(d.w, 4));
    }

    const index = d.geometry.getIndex();
    const indexCount = index ? index.count : 0;

    // allocate the WASM scratch buffers once and reuse them every frame
    if (!d.scratch) {
      d.scratch = {
        src: kernel.alloc(count * 12),
        idx: kernel.alloc(count * 16),
        w: kernel.alloc(count * 16),
        dst: kernel.alloc(count * 12),
        nrm: kernel.alloc(count * 12),
        index: kernel.alloc(Math.max(4, indexCount * 4)),
        indexCount,
      };
      const s = d.scratch;
      const srcF = kernel.f32;
      const srcBase = s.src >> 2;
      for (let i = 0; i < count; i++) {
        srcF[srcBase + i * 3] = d.basePositions[i * 3];
        srcF[srcBase + i * 3 + 1] = d.basePositions[i * 3 + 1];
        srcF[srcBase + i * 3 + 2] = d.basePositions[i * 3 + 2];
      }
      const srcI = kernel.i32;
      const iBase = s.idx >> 2;
      for (let i = 0; i < count * 4; i++) srcI[iBase + i] = d.idx[i];
      const wBase = s.w >> 2;
      for (let i = 0; i < count * 4; i++) srcF[wBase + i] = d.w[i];
      if (index) {
        const idxArr = index.array;
        const idxBase = s.index >> 2;
        for (let i = 0; i < indexCount; i++) srcI[idxBase + i] = idxArr[i];
      }
    }

    const s = d.scratch;
    const srcPtr = s.src;
    const idxPtr = s.idx;
    const wPtr = s.w;
    const dstPtr = s.dst;
    const nrmPtr = s.nrm;

    kernel.ex.skinMesh(count, srcPtr, idxPtr, wPtr, dstPtr, nodeBlock, rest, nodeCount);
    if (index && indexCount > 0) {
      kernel.ex.computeNormals(dstPtr, s.index, indexCount, nrmPtr, count);
    }

    const dstF = kernel.f32;
    const dstBase = dstPtr >> 2;
    const nrmBase = nrmPtr >> 2;
    const posArr = posAttr.array as Float32Array;
    const nrmArr = nrmAttr.array as Float32Array;
    for (let i = 0; i < count; i++) {
      posArr[i * 3] = dstF[dstBase + i * 3];
      posArr[i * 3 + 1] = dstF[dstBase + i * 3 + 1];
      posArr[i * 3 + 2] = dstF[dstBase + i * 3 + 2];
      nrmArr[i * 3] = dstF[nrmBase + i * 3];
      nrmArr[i * 3 + 1] = dstF[nrmBase + i * 3 + 1];
      nrmArr[i * 3 + 2] = dstF[nrmBase + i * 3 + 2];
    }
    posAttr.needsUpdate = true;
    nrmAttr.needsUpdate = true;
  }
}

/** Update the visual state of the lights from the vehicle state. */
export function updateCarLights(model: CarModel, snapshot: VehicleSnapshot, time: number) {
  const m = model.materials;
  const blink = Math.sin(time * 8) > 0;
  const hazardOn = model.hazards;
  const leftOn = model.indicatorLeft || (hazardOn && blink);
  const rightOn = model.indicatorRight || (hazardOn && blink);

  m.headlight.emissiveIntensity = model.lightsOn ? (model.highBeam ? 2.4 : 1.6) : 0.02;
  m.tail.emissiveIntensity = model.lightsOn ? 0.6 : 0.12;
  m.brake.emissiveIntensity = model.brakeOn ? 2.6 : 0.05;
  m.indicator.emissiveIntensity = leftOn ? 2.2 : 0.05;
  m.indicatorR.emissiveIntensity = rightOn ? 2.2 : 0.05;
  m.reverse.emissiveIntensity = model.reverseOn ? 1.6 : 0.02;
  m.fog.emissiveIntensity = model.fogOn ? 1.8 : 0.02;
  const barOn = model.lightbarOn ? 1 : 0.15;
  m.lightbarRed.emissiveIntensity = barOn * (blink ? 3 : 1.2);
  m.lightbarBlue.emissiveIntensity = barOn * (blink ? 1.2 : 3);
  for (const spot of model.lights.headlightSpots) {
    spot.intensity = model.lightsOn ? (model.highBeam ? 6 : 3.4) : 0;
  }
  void snapshot;
}

/** Apply a paint colour + finish to a car model. */
export function setCarPaint(model: CarModel, color: string, finish: PaintFinish) {
  applyPaintFinish(model.materials.paint, finish, color);
}

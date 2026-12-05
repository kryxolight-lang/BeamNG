/**
 * Soft body lattice builder.
 *
 * Converts a vehicle body profile into a mass-spring network:
 *   - 8 nodes per body station (top / mid / bottom, left / centre / right)
 *   - longitudinal beams tying neighbouring stations together
 *   - lateral beams making each station rigid
 *
 * The exact same lattice is used by the physics solver (to simulate
 * deformation) and by the renderer (to bind mesh vertices to nodes), so the
 * visible body always matches the simulated one.
 */
import type { VehicleDef } from '../physics/types';
import { buildProfile, SECTION_POINT_COUNT, type Station } from './profile';
import { DETACHABLE_PANELS, panelForSide } from './panels';

export interface SoftNode {
  x: number;
  y: number;
  z: number;
  mass: number;
  /** owning body panel */
  part: string;
  /** index of the body station this node belongs to */
  station: number;
}

export interface SoftBeam {
  a: number;
  b: number;
  /** spring stiffness (N/m) */
  k: number;
  /** damping */
  c: number;
  /** strain at which the beam snaps */
  breakStrain: number;
  /** owning part (both endpoints in the same panel) */
  part: string;
  /** true for beams that hold a detachable panel on */
  connector: boolean;
  /** part that detaches when this beam breaks */
  detaches?: string;
}

export interface PartGroup {
  id: string;
  nodes: number[];
  detachable: boolean;
  /** representative local position (centroid) */
  center: [number, number, number];
}

export interface SoftBodyDef {
  nodes: SoftNode[];
  beams: SoftBeam[];
  parts: Record<string, PartGroup>;
  /** collision hull points (node indices) */
  hull: number[];
  /** part owning each hull point */
  hullParts: string[];
  stations: Station[];
  totalMass: number;
}

/** Slots: 0 top-left, 1 top-centre, 2 top-right, 3 mid-left, 4 mid-right, 5 bottom-left, 6 bottom-centre, 7 bottom-right */
const SLOT_COUNT = 8;

/**
 * The panels that span the whole width of the car.  A bonnet or a boot is one
 * piece of bodywork, so it is a single panel and not one per side - the same
 * is true for the bumpers.  The doors, the wings and the rear quarters come
 * in pairs and are named after the side they are on.
 */
const DETACHABLE = DETACHABLE_PANELS;

export function buildSoftBody(def: VehicleDef): SoftBodyDef {
  const stations = buildProfile(def.profile);
  const nodes: SoftNode[] = [];
  const beams: SoftBeam[] = [];
  const partNodes = new Map<string, number[]>();
  const hull: number[] = [];
  const hullParts: string[] = [];

  // ---- nodes ---------------------------------------------------------------
  const nodePart: string[] = [];
  for (let s = 0; s < stations.length; s++) {
    const st = stations[s];
    const isCabin = st.roofY > 0;
    const basePart = st.part;
    const halfH = (st.yt - st.yb) * 0.5;
    const midY = st.yb + halfH;
    const positions: [number, number, number][] = [
      [-st.topW, st.yt, st.x],
      [0, st.yt, st.x],
      [st.topW, st.yt, st.x],
      [-st.w * 0.985, midY, st.x],
      [st.w * 0.985, midY, st.x],
      [-st.sillW, st.yb, st.x],
      [0, st.yb, st.x],
      [st.sillW, st.yb, st.x],
    ];
    for (let k = 0; k < SLOT_COUNT; k++) {
      const [z, y, x] = positions[k];
      let part = panelForSide(basePart, z);
      // the roof panel is the top centre of the cabin
      if (isCabin && k === 1) part = 'roof';
      if (k === 6) part = 'body';
      if (isCabin && k === 0) part = `${basePart}L`;
      if (isCabin && k === 2) part = `${basePart}R`;
      nodePart.push(part);
      nodes.push({ x, y, z, mass: 1, part, station: s });
    }
  }

  // ---- mass distribution ---------------------------------------------------
  // heavier near the floor and at the ends (engines / bumpers)
  let weightSum = 0;
  const weights: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const st = stations[n.station];
    const heightFactor = 0.45 + 0.85 * (1 - (n.y - st.yb) / Math.max(0.001, st.yt - st.yb));
    const edge =
      Math.abs(n.x - (def.length * 0.5)) > def.length * 0.3 ? 1.25 : 1;
    const w = heightFactor * edge;
    weights.push(w);
    weightSum += w;
  }
  const bodyMass = def.mass * 0.82;
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].mass = Math.max(1.2, (weights[i] / weightSum) * bodyMass);
  }

  // ---- beams ---------------------------------------------------------------
  const addBeam = (
    a: number,
    b: number,
    kScale: number,
    cScale: number,
    breakStrain: number,
    connector = false,
    detaches?: string,
  ) => {
    const na = nodes[a];
    const nb = nodes[b];
    const same = na.part === nb.part;
    // reduced mass of the two connected nodes
    const mu = (na.mass * nb.mass) / Math.max(0.001, na.mass + nb.mass);
    beams.push({
      a,
      b,
      k: kScale * mu,
      c: cScale * mu,
      breakStrain,
      part: same ? na.part : 'frame',
      connector,
      detaches,
    });
  };

  const stationCount = stations.length;
  const idx = (s: number, slot: number) => s * SLOT_COUNT + slot;

  /*
   * Spring rates are derived from the reduced mass of the two nodes the beam
   * connects.  That keeps the explicit integration stable for every vehicle in
   * the roster (from the 180 kg kart up to the 9 t tractor unit) because the
   * natural frequency of every beam stays the same:
   *
   *   k = K_MU * mu        ->  omega = sqrt(K_MU)
   *   c = C_MU * mu        ->  damping ratio = C_MU / (2 * sqrt(K_MU))
   */
  const K_MU = 14000;
  const C_MU = 80;
  const K_MU_CONNECTOR = 6000;
  const C_MU_CONNECTOR = 40;

  // longitudinal
  for (let s = 0; s < stationCount - 1; s++) {
    const stA = stations[s];
    const stB = stations[s + 1];
    const boundary = stA.part !== stB.part;
    const dx = stB.x - stA.x;
    const len = Math.max(0.08, Math.abs(dx));
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const a = idx(s, slot);
      const b = idx(s + 1, slot);
      if (boundary && (slot === 1 || slot === 3 || slot === 4)) {
        // connector beam: the newer panel can tear away
        const detachPart = nodePart[b];
        addBeam(a, b, K_MU_CONNECTOR, C_MU_CONNECTOR, 0.09, true, DETACHABLE.has(detachPart) ? detachPart : undefined);
      } else {
        addBeam(a, b, K_MU / Math.max(0.4, len), C_MU, 0.55);
      }
    }
  }

  // lateral / vertical within a station
  const LATERAL: [number, number][] = [
    [0, 1],
    [1, 2],
    [5, 6],
    [6, 7],
    [0, 3],
    [3, 5],
    [2, 4],
    [4, 7],
    [1, 3],
    [1, 4],
    [3, 6],
    [4, 6],
    [3, 7],
    [4, 5],
  ];
  for (let s = 0; s < stationCount; s++) {
    for (const [sa, sb] of LATERAL) {
      addBeam(idx(s, sa), idx(s, sb), K_MU, C_MU, 0.6);
    }
  }

  // ---- part groups ---------------------------------------------------------
  for (let i = 0; i < nodes.length; i++) {
    const p = nodePart[i];
    let arr = partNodes.get(p);
    if (!arr) {
      arr = [];
      partNodes.set(p, arr);
    }
    arr.push(i);
  }

  const parts: Record<string, PartGroup> = {};
  for (const [id, list] of partNodes) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const i of list) {
      cx += nodes[i].x;
      cy += nodes[i].y;
      cz += nodes[i].z;
    }
    const n = Math.max(1, list.length);
    parts[id] = {
      id,
      nodes: list,
      detachable: DETACHABLE.has(id),
      center: [cx / n, cy / n, cz / n],
    };
  }

  // ---- collision hull -------------------------------------------------------
  const hullSlots = [0, 2, 5, 7];
  const stride = Math.max(1, Math.floor(stationCount / 7));
  for (let s = 0; s < stationCount; s += stride) {
    for (const slot of hullSlots) {
      hull.push(idx(s, slot));
      hullParts.push(nodePart[idx(s, slot)]);
    }
  }
  // always include the extreme ends
  for (const slot of hullSlots) {
    hull.push(idx(stationCount - 1, slot));
    hullParts.push(nodePart[idx(stationCount - 1, slot)]);
    hull.push(idx(0, slot));
    hullParts.push(nodePart[idx(0, slot)]);
  }

  return {
    nodes,
    beams,
    parts,
    hull,
    hullParts,
    stations,
    totalMass: bodyMass,
  };
}

/** Number of points in a body cross section (re-exported for the mesh builder). */
export { SECTION_POINT_COUNT };

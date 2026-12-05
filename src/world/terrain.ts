/**
 * Procedural terrain + road network.
 *
 * This module is intentionally DOM free so the physics worker can import it
 * and evaluate exactly the same height/surface functions as the renderer.
 */
import { clamp, fbm, makeNoise2D, smoothstep } from '../core/math';

export type SurfaceType =
  | 'asphalt'
  | 'concrete'
  | 'dirt'
  | 'gravel'
  | 'grass'
  | 'sand'
  | 'wet'
  | 'ice'
  | 'metal';

export interface SurfaceInfo {
  grip: number; // tyre friction multiplier
  rolling: number; // rolling resistance multiplier
  dust: number; // particle amount when sliding
  sound: string; // surface material id for audio
}

export const SURFACES: Record<SurfaceType, SurfaceInfo> = {
  asphalt: { grip: 1.0, rolling: 1.0, dust: 0.05, sound: 'road' },
  concrete: { grip: 0.98, rolling: 1.0, dust: 0.08, sound: 'road' },
  wet: { grip: 0.62, rolling: 1.1, dust: 0.9, sound: 'wet' },
  ice: { grip: 0.22, rolling: 0.9, dust: 0.0, sound: 'ice' },
  dirt: { grip: 0.72, rolling: 1.7, dust: 1.0, sound: 'dirt' },
  gravel: { grip: 0.62, rolling: 2.1, dust: 1.4, sound: 'gravel' },
  grass: { grip: 0.66, rolling: 1.8, dust: 0.5, sound: 'grass' },
  sand: { grip: 0.48, rolling: 3.0, dust: 1.6, sound: 'sand' },
  metal: { grip: 0.85, rolling: 0.9, dust: 0.1, sound: 'metal' },
};

export interface RoadPoint {
  x: number;
  y: number;
  z: number;
}

export interface RoadDef {
  id: string;
  width: number;
  surface: SurfaceType;
  points: RoadPoint[];
  /** shoulders / markings */
  markings?: boolean;
  closed?: boolean;
}

interface RoadSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  dx: number;
  dz: number;
  lenSq: number;
  road: RoadDef;
}

const GRID_CELL = 64;

export class Terrain {
  seed: number;
  size: number;
  half: number;
  roads: RoadDef[] = [];
  private segments: RoadSegment[] = [];
  private segGrid = new Int32Array(0);
  private gridW = 1;
  private noise!: (x: number, y: number) => number;
  private detail!: (x: number, y: number) => number;

  /** Regional shaping parameters (per map). */
  oceanEdge = -1600;
  oceanDepth = 90;
  mountainStart = 500;
  mountainHeight = 260;
  desertStart = 1100;
  townZones: { x: number; z: number; r: number }[] = [];
  /** flat maps (crash arena / industrial) have no noise */
  flat = false;
  /** override the surface type (concrete pads) */
  surfaceOverride: SurfaceType | null = null;
  /**
   * How wide the flat ground around a road is.
   *
   * The terrain mesh is much coarser than a road, so a narrow cut would be
   * swallowed by the mesh and the road would disappear under the ground.
   * The corridor has to be wider than the distance between two vertices of
   * the mesh, so that the ground beside a road stays flat.
   */
  roadCorridor = 7;

  constructor(seed = 1337, size = 4096) {
    this.seed = seed;
    this.size = size;
    this.half = size / 2;
    this.setSeed(seed);
  }

  /** Re-seeds the noise field (the terrain shape changes with the seed). */
  setSeed(seed: number) {
    this.seed = seed;
    this.noise = makeNoise2D(seed);
    this.detail = makeNoise2D(seed + 991);
  }

  addRoad(road: RoadDef) {
    this.roads.push(road);
  }

  /** Build the spatial index over all road segments. */
  build() {
    this.segments = [];
    for (const road of this.roads) {
      const pts = road.points;
      const n = pts.length;
      const last = road.closed ? n : n - 1;
      for (let i = 0; i < last; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const lenSq = dx * dx + dz * dz;
        if (lenSq < 1e-6) continue;
        this.segments.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, dx, dz, lenSq, road });
      }
    }

    // Pre-compute the nearest road segment per grid cell so queries are O(1).
    const gw = Math.ceil(this.size / GRID_CELL) + 1;
    const gh = gw;
    this.segGrid = new Int32Array(gw * gh).fill(-1);
    this.gridW = gw;
    for (let cz = 0; cz < gh; cz++) {
      for (let cx = 0; cx < gw; cx++) {
        const wx = cx * GRID_CELL - this.half;
        const wz = cz * GRID_CELL - this.half;
        let best = -1;
        let bestD = Infinity;
        for (let s = 0; s < this.segments.length; s++) {
          const seg = this.segments[s];
          let t = ((wx - seg.ax) * seg.dx + (wz - seg.az) * seg.dz) / seg.lenSq;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = seg.ax + seg.dx * t;
          const pz = seg.az + seg.dz * t;
          const d = (wx - px) * (wx - px) + (wz - pz) * (wz - pz);
          if (d < bestD) {
            bestD = d;
            best = s;
          }
        }
        this.segGrid[cz * gw + cx] = best;
      }
    }
  }

  /** Nearest road info at a world position (distance + interpolated height). */
  roadInfo(x: number, z: number): { dist: number; y: number; road: RoadDef | null } {
    const gw = this.gridW;
    const cx = Math.max(0, Math.min(gw - 1, Math.floor((x + this.half) / GRID_CELL)));
    const cz = Math.max(0, Math.min(gw - 1, Math.floor((z + this.half) / GRID_CELL)));
    let best = Infinity;
    let bestY = 0;
    let bestRoad: RoadDef | null = null;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const gx = cx + dx;
        const gz = cz + dz;
        if (gx < 0 || gz < 0 || gx >= gw || gz >= gw) continue;
        const idx = this.segGrid[gz * gw + gx];
        if (idx < 0) continue;
        const seg = this.segments[idx];
        if (!seg) continue;
        let t = ((x - seg.ax) * seg.dx + (z - seg.az) * seg.dz) / seg.lenSq;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = seg.ax + seg.dx * t;
        const pz = seg.az + seg.dz * t;
        const d = Math.hypot(x - px, z - pz);
        if (d < best) {
          best = d;
          bestY = seg.ay + (seg.by - seg.ay) * t;
          bestRoad = seg.road;
        }
      }
    }
    return { dist: best, y: bestY, road: bestRoad };
  }

  /** Base (pre road) ground height. */
  baseHeight(x: number, z: number): number {
    const n = this.noise;
    if (this.flat) {
      return fbm(this.detail, x * 0.01, z * 0.01, 2) * 0.25;
    }
    let h = fbm(n, x * 0.0012, z * 0.0012, 5, 2.05, 0.52) * 55;

    // coastal shelf -> cliffs -> ocean to the west
    const coast = smoothstep((x - this.oceanEdge) / 420);
    h = h * (0.25 + 0.75 * coast) - this.oceanDepth * (1 - coast);

    // mountain range to the east
    const m = smoothstep((x - this.mountainStart) / 900);
    const ridge = 1 - Math.abs(fbm(n, x * 0.0007 + 11, z * 0.0007, 3)) * 2;
    h += m * this.mountainHeight * (0.35 + 0.65 * clamp(ridge, 0, 1));

    // desert basin to the south
    const d = smoothstep((z - this.desertStart) / 700);
    h = h * (1 - 0.75 * d) + d * (fbm(this.detail, x * 0.004, z * 0.004, 3) * 8 + 12);

    // flat town plateaus
    for (const t of this.townZones) {
      const dist = Math.hypot(x - t.x, z - t.z);
      const w = 1 - smoothstep(dist / t.r);
      if (w > 0) h = h * (1 - w) + 16 * w;
    }

    // small scale detail
    h += fbm(this.detail, x * 0.012, z * 0.012, 3) * 1.6;
    return h;
  }

  /** Final ground height including road carving. */
  heightAt(x: number, z: number): number {
    const base = this.baseHeight(x, z);
    const info = this.roadInfo(x, z);
    if (!info.road) return base;
    const halfW = info.road.width * 0.5;
    const shoulder = halfW + this.roadCorridor;
    if (info.dist > shoulder) return base;
    if (info.dist <= halfW) {
      // flat road surface (with a tiny crown)
      const crown = (1 - info.dist / halfW) * 0.12;
      return info.y + crown;
    }
    const t = 1 - (info.dist - halfW) / this.roadCorridor;
    const s = t * t * (3 - 2 * t);
    return base * (1 - s) + (info.y + 0.12) * s;
  }

  /** Surface type at a position (roads win over terrain). */
  surfaceAt(x: number, z: number): SurfaceType {
    if (this.surfaceOverride) return this.surfaceOverride;
    const info = this.roadInfo(x, z);
    if (info.road && info.dist <= info.road.width * 0.5 + 1.5) return info.road.surface;
    const h = this.baseHeight(x, z);
    if (h < 1.5) return 'sand';
    if (h > this.mountainStart * 0.5) return 'gravel';
    const slope = this.slopeAt(x, z);
    if (slope > 0.55) return 'gravel';
    if (h < 14) return 'sand';
    if (h > 120) return 'gravel';
    return 'grass';
  }

  slopeAt(x: number, z: number): number {
    const e = 2.5;
    const hL = this.baseHeight(x - e, z);
    const hR = this.baseHeight(x + e, z);
    const hD = this.baseHeight(x, z - e);
    const hU = this.baseHeight(x, z + e);
    const dx = (hR - hL) / (2 * e);
    const dz = (hU - hD) / (2 * e);
    return Math.hypot(dx, dz);
  }

  /** Approximate normal (not normalised - scaled by slope) for raycasts. */
  normalAt(x: number, z: number, out: { x: number; y: number; z: number }) {
    const e = 1.2;
    const hL = this.heightAt(x - e, z);
    const hR = this.heightAt(x + e, z);
    const hD = this.heightAt(x, z - e);
    const hU = this.heightAt(x, z + e);
    const nx = hL - hR;
    const nz = hD - hU;
    const ny = 2 * e;
    const len = Math.hypot(nx, ny, nz) || 1;
    out.x = nx / len;
    out.y = ny / len;
    out.z = nz / len;
    return out;
  }

  /** Is the position below sea level (water)? */
  isWater(x: number, z: number) {
    return this.baseHeight(x, z) < 0;
  }
}

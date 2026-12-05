/**
 * Body profile generation.
 *
 * A vehicle body is described by a list of "stations" running from the rear
 * bumper (x = -length/2) to the front bumper (x = +length/2).  Each station
 * describes a cross section of the body (a rounded box in the z/y plane).
 *
 * The same station list drives three things:
 *   - the rendered body mesh (lofted from the sections)
 *   - the soft body node/beam lattice (so deformation matches the shape)
 *   - the damage zones (front / rear / left / right / roof ...)
 */

export type BodyPartId =
  | 'bumperF'
  | 'hood'
  | 'fender'
  | 'door'
  | 'quarter'
  | 'trunk'
  | 'bumperR'
  | 'body';

export interface Station {
  x: number;
  /** max half width */
  w: number;
  /** half width at the bottom (sill) */
  sillW: number;
  /** half width at the top (deck / belt line) */
  topW: number;
  /** bottom y */
  yb: number;
  /** deck / belt line y */
  yt: number;
  /** roof y for greenhouse stations (0 = no cabin) */
  roofY: number;
  /** greenhouse half width factor */
  cabinW: number;
  /** corner radius */
  r: number;
  /** height (above the floor) up to which the sides are cut away for the wheel arch */
  arch: number;
  /** half width the sides are cut back to inside the arch */
  archW: number;
  /** body panel this station belongs to */
  part: BodyPartId;
}

export interface ProfileSpec {
  length: number;
  width: number;
  /** ground clearance / floor height */
  floor: number;
  /** belt line height */
  belt: number;
  /** roof height */
  roof: number;
  /** x of the rear bumper (negative) and front bumper (positive) */
  rearX: number;
  frontX: number;
  /** cabin extents */
  cabinRear: number;
  cabinFront: number;
  noseDrop?: number;
  tailDrop?: number;
  roofTaperFront?: number;
  roofTaperRear?: number;
  resolution?: number;
  style:
    | 'hatch'
    | 'sedan'
    | 'coupe'
    | 'wedge'
    | 'truck'
    | 'van'
    | 'bus'
    | 'box'
    | 'roadster'
    | 'kart'
    | 'hotrod';
  frontAxleX: number;
  rearAxleX: number;
  /** wheel radius used to size the wheel arches */
  wheelRadius: number;
  /** half track */
  trackHalf: number;
  /** tyre width */
  tyreWidth: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x * x * (3 - 2 * x);
};

/** Body width profile: narrows towards the nose and tail. */
function widthAt(spec: ProfileSpec, x: number): number {
  const half = spec.width * 0.5;
  const t = (x - spec.rearX) / (spec.frontX - spec.rearX);
  let f = 1;
  f *= 1 - smooth((t - 0.82) / 0.18) * 0.26;
  f *= 1 - smooth((0.16 - t) / 0.16) * 0.16;
  const overFront = Math.exp(-Math.pow((x - spec.frontAxleX) / (spec.width * 0.45), 2));
  const overRear = Math.exp(-Math.pow((x - spec.rearAxleX) / (spec.width * 0.45), 2));
  f *= 1 + (overFront + overRear) * 0.035;
  return half * f;
}

function deckAt(spec: ProfileSpec, x: number): number {
  const t = (x - spec.rearX) / (spec.frontX - spec.rearX);
  let y = spec.belt;
  y -= smooth((t - 0.7) / 0.3) * (spec.noseDrop ?? 0.12);
  y -= smooth((0.2 - t) / 0.2) * (spec.tailDrop ?? 0.08);
  return y;
}

function floorAt(spec: ProfileSpec, x: number): number {
  const t = (x - spec.rearX) / (spec.frontX - spec.rearX);
  let y = spec.floor;
  y += smooth((t - 0.86) / 0.14) * 0.16;
  y += smooth((0.12 - t) / 0.12) * 0.1;
  return y;
}

/** Which body panel does this x belong to? */
function partAt(spec: ProfileSpec, x: number): BodyPartId {
  const span = spec.frontX - spec.rearX;
  const t = (x - spec.rearX) / span;
  const S = spec.style;
  // The panels follow the real car layout: the tailgate / boot ends where
  // the cabin starts, the doors sit between the B- and the A-pillar and the
  // bonnet starts at the front axle.  Deriving them from the geometry keeps
  // the bodywork in the right place for every wheelbase.
  const rearAxleT = (spec.rearAxleX - spec.rearX) / span;
  const frontAxleT = (spec.frontAxleX - spec.rearX) / span;
  const cabinRearT = (spec.cabinRear - spec.rearX) / span;
  const cabinFrontT = (spec.cabinFront - spec.rearX) / span;
  // the B-pillar sits a little behind the middle of the cabin
  const bPillarT = cabinRearT + (cabinFrontT - cabinRearT) * 0.46;

  if (t < 0.06) return 'bumperR';
  if (t > 0.965) return 'bumperF';
  if (S === 'truck') {
    // pickup: the bed runs from the tailgate to the cabin
    if (t < cabinRearT) return 'trunk';
    if (t < bPillarT) return 'quarter';
    if (t < cabinFrontT) return 'door';
    if (t < frontAxleT) return 'fender';
    return 'hood';
  }
  if (S === 'van' || S === 'bus' || S === 'box') {
    if (t < bPillarT) return 'quarter';
    if (t < cabinFrontT) return 'door';
    if (t < frontAxleT) return 'fender';
    return 'hood';
  }
  if (S === 'kart') {
    if (t < frontAxleT) return 'door';
    return 'fender';
  }
  // hatch / sedan / coupe / wedge / roadster / hotrod
  if (S === 'hatch' || S === 'roadster' || S === 'hotrod') {
    // the tailgate reaches down to the rear wheel arch
    if (t < rearAxleT) return 'trunk';
  } else {
    // sedan / coupe: a separate boot behind the cabin
    if (t < cabinRearT) return 'trunk';
  }
  if (t < bPillarT) return 'quarter';
  if (t < cabinFrontT) return 'door';
  if (t < frontAxleT) return 'fender';
  return 'hood';
}

export function buildProfile(spec: ProfileSpec): Station[] {
  const res = spec.resolution ?? 24;
  const stations: Station[] = [];

  for (let i = 0; i <= res; i++) {
    const t = i / res;
    const x = lerp(spec.rearX, spec.frontX, t);
    const w = widthAt(spec, x);
    const yb = floorAt(spec, x);
    const yt = deckAt(spec, x);
    const part = partAt(spec, x);

    let sillW = w * 0.93;
    let topW = w * 0.88;
    let r = Math.min(w, (yt - yb) * 0.45) * 0.5;
    let roofY = 0;
    let cabinW = 0;

    const inCabin = x > spec.cabinRear && x < spec.cabinFront;
    if (inCabin) {
      const cabinT = (x - spec.cabinRear) / (spec.cabinFront - spec.cabinRear);
      roofY = spec.roof;
      roofY -= smooth((cabinT - 0.7) / 0.3) * (spec.roofTaperFront ?? 0.12);
      roofY -= smooth((0.24 - cabinT) / 0.24) * (spec.roofTaperRear ?? 0.05);
      if (spec.style === 'roadster') roofY = spec.belt + 0.14;
      if (spec.style === 'wedge') roofY = spec.belt + (spec.roof - spec.belt) * 0.62;
      const taper = 1 - 0.12 * Math.abs(cabinT - 0.45) * 2;
      cabinW = 0.78 * taper;
    }

    switch (spec.style) {
      case 'truck': {
        const bed = x < spec.cabinRear - 0.15;
        if (bed) {
          // pickup bed: tall flat sides
          const deck = spec.belt + 0.52;
          stations.push({
            x,
            w,
            sillW: w * 0.97,
            topW: w * 0.95,
            yb,
            yt: deck,
            roofY: 0,
            cabinW: 0,
            r: 0.05,
            arch: 0,
            archW: w,
            part,
          });
          continue;
        }
        break;
      }
      case 'van':
      case 'bus':
      case 'box':
        sillW = w * 0.98;
        topW = w * 0.95;
        r = 0.08;
        break;
      case 'kart':
        sillW = w * 0.72;
        topW = w * 0.58;
        r = 0.06;
        break;
      case 'hotrod':
        sillW = w * 0.86;
        topW = w * 0.72;
        r = 0.12;
        break;
      default:
        break;
    }

    // wheel arches: cut the sides away around the axles
    const archHalf = spec.wheelRadius * 1.42;
    let arch = 0;
    let archW = w;
    const dFront = Math.abs(x - spec.frontAxleX);
    const dRear = Math.abs(x - spec.rearAxleX);
    const d = Math.min(dFront, dRear);
    if (d < archHalf) {
      const t = 1 - d / archHalf;
      arch = spec.wheelRadius * 1.32 * Math.min(1, t * 2.2);
      archW = Math.min(w, spec.trackHalf - spec.tyreWidth * 0.5 - 0.035);
    }

    stations.push({ x, w, sillW, topW, yb, yt, roofY, cabinW, r, arch, archW, part });
  }

  return stations;
}

/** Segment a station list into contiguous runs of the same panel id. */
export interface Segment {
  part: BodyPartId;
  from: number;
  to: number;
}

export function segmentStations(list: Station[]): Segment[] {
  const segs: Segment[] = [];
  let start = 0;
  for (let i = 1; i <= list.length; i++) {
    if (i === list.length || list[i].part !== list[start].part) {
      segs.push({ part: list[start].part, from: start, to: i - 1 });
      start = i;
    }
  }
  return segs;
}

/** Number of points in a cross section polygon. */
export const SECTION_POINT_COUNT = 27;

/** Cross section polygon for a station (z/y pairs, counter clockwise). */
export function sectionPoints(s: Station, out: number[]): number[] {
  const r = Math.max(0.02, Math.min(s.r, (s.yt - s.yb) * 0.45, s.w * 0.9));
  const pts = out;
  pts.length = 0;
  const push = (z: number, y: number) => {
    pts.push(z, y);
  };
  const sideSteps = 4;
  // bottom edge (left -> right)
  push(-s.sillW, s.yb);
  push(0, s.yb);
  push(s.sillW, s.yb);
  // lower right corner
  for (let i = 1; i <= 3; i++) {
    const a = (i / 4) * Math.PI * 0.5;
    push(s.sillW + (s.w - s.sillW) * Math.sin(a), s.yb + r * (1 - Math.cos(a)));
  }
  // right side
  for (let i = 0; i <= sideSteps; i++) {
    const t = i / sideSteps;
    push(s.w, s.yb + r + (s.yt - r - (s.yb + r)) * t);
  }
  // upper right corner
  for (let i = 1; i <= 3; i++) {
    const a = (i / 4) * Math.PI * 0.5;
    push(s.w - (s.w - s.topW) * Math.sin(a), s.yt - r + r * Math.cos(a));
  }
  // top edge (right -> left)
  push(0, s.yt);
  push(-s.topW, s.yt);
  // upper left corner
  for (let i = 3; i >= 1; i--) {
    const a = (i / 4) * Math.PI * 0.5;
    push(-s.w + (s.w - s.topW) * Math.sin(a), s.yt - r + r * Math.cos(a));
  }
  // left side
  for (let i = sideSteps; i >= 0; i--) {
    const t = i / sideSteps;
    push(-s.w, s.yb + r + (s.yt - r - (s.yb + r)) * t);
  }
  // lower left corner
  for (let i = 3; i >= 1; i--) {
    const a = (i / 4) * Math.PI * 0.5;
    push(-s.sillW - (s.w - s.sillW) * Math.sin(a), s.yb + r * (1 - Math.cos(a)));
  }

  // wheel arch cut: pull the sides in below the arch line
  if (s.arch > 0.02) {
    const top = s.yb + s.arch;
    for (let i = 0; i < pts.length; i += 2) {
      const z = pts[i];
      const y = pts[i + 1];
      if (y < top && Math.abs(z) > s.archW) {
        pts[i] = Math.sign(z) * s.archW;
      }
    }
  }
  return pts;
}

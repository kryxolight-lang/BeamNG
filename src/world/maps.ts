/**
 * Map definitions.
 *
 * Roads are described by 2D control points; the height profile is derived
 * from the terrain so the road always sits on (and carves into) the ground.
 */
import { Terrain } from './terrain';
import type { SurfaceType, WorkerCollider, WorkerProp, WorkerWorld } from '../physics/types';

export interface MapDefinition {
  id: string;
  name: string;
  location: string;
  description: string;
  seed: number;
  size: number;
  flat?: boolean;
  surfaceOverride?: SurfaceType;
  terrain: {
    oceanEdge: number;
    oceanDepth: number;
    mountainStart: number;
    mountainHeight: number;
    desertStart: number;
    townZones: { x: number; z: number; r: number }[];
  };
  roads: {
    id: string;
    width: number;
    surface: SurfaceType;
    points: [number, number][];
    closed?: boolean;
  }[];
  colliders: Omit<WorkerCollider, 'id'>[];
  props: Omit<WorkerProp, 'id'>[];
  spawn: { position: [number, number, number]; heading: number };
  bounds: number;
  /** points of interest shown on the minimap */
  landmarks: { x: number; z: number; label: string }[];
}

/** Catmull-Rom spline sampling of a 2D control polygon. */
export function spline2D(points: [number, number][], samples = 12): [number, number][] {
  if (points.length < 2) return points.slice();
  const out: [number, number][] = [];
  const get = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    for (let s = 0; s < samples; s++) {
      const t = s / samples;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push([x, y]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

const westCoast: MapDefinition = {
  id: 'westcoast',
  name: 'West Coast',
  location: 'West Coast, USA',
  description:
    'Open world coastline with a coastal highway, mountain switchbacks, a desert basin and two towns.',
  seed: 20240,
  size: 4096,
  terrain: {
    oceanEdge: -1500,
    oceanDepth: 120,
    mountainStart: 420,
    mountainHeight: 300,
    desertStart: 1250,
    townZones: [
      { x: -180, z: 260, r: 230 },
      { x: 240, z: -420, r: 180 },
    ],
  },
  roads: [
    {
      id: 'coast-highway',
      width: 16,
      surface: 'asphalt',
      points: [
        [-980, -1500],
        [-760, -1050],
        [-620, -620],
        [-560, -180],
        [-520, 260],
        [-430, 700],
        [-330, 1150],
        [-260, 1560],
      ],
    },
    {
      id: 'coastal-front',
      width: 11,
      surface: 'asphalt',
      points: [
        [-880, -1300],
        [-820, -900],
        [-800, -450],
        [-790, 0],
        [-760, 480],
        [-700, 980],
      ],
    },
    {
      id: 'mountain-pass',
      width: 10,
      surface: 'asphalt',
      points: [
        [-520, 300],
        [-300, 380],
        [-80, 430],
        [140, 470],
        [300, 380],
        [330, 190],
        [180, 120],
        [260, -20],
        [520, -60],
        [720, 10],
        [760, 240],
      ],
    },
    {
      id: 'mountain-hairpin',
      width: 9,
      surface: 'asphalt',
      points: [
        [300, 380],
        [430, 520],
        [640, 590],
        [800, 480],
        [790, 300],
        [660, 240],
        [700, 90],
      ],
    },
    {
      id: 'town-street-a',
      width: 9,
      surface: 'asphalt',
      points: [
        [-320, 120],
        [-40, 140],
        [220, 150],
      ],
    },
    {
      id: 'town-street-b',
      width: 9,
      surface: 'asphalt',
      points: [
        [-180, 40],
        [-170, 260],
        [-160, 480],
      ],
    },
    {
      id: 'town-street-c',
      width: 8,
      surface: 'asphalt',
      points: [
        [-330, 250],
        [-40, 270],
        [230, 280],
      ],
    },
    {
      id: 'desert-track',
      width: 8,
      surface: 'dirt',
      points: [
        [240, -420],
        [420, -520],
        [640, -600],
        [880, -620],
        [1080, -520],
      ],
    },
    {
      id: 'desert-loop',
      width: 7,
      surface: 'gravel',
      points: [
        [880, -620],
        [980, -420],
        [900, -240],
        [700, -180],
        [560, -300],
      ],
    },
    {
      id: 'dirt-shortcut',
      width: 7,
      surface: 'dirt',
      points: [
        [-80, 430],
        [-40, 620],
        [120, 720],
        [300, 660],
        [430, 520],
      ],
    },
  ],
  colliders: [],
  props: [],
  spawn: { position: [-520, 0, 0], heading: 0 },
  bounds: 1900,
  landmarks: [
    { x: -180, z: 260, label: 'Silver Bay' },
    { x: 240, z: -420, label: 'Dune Town' },
    { x: 300, z: 400, label: 'Eagle Pass' },
    { x: -620, z: -620, label: 'Coast Point' },
  ],
};

const crashArena: MapDefinition = {
  id: 'crasharena',
  name: 'Crash Test Arena',
  location: 'Proving Ground, USA',
  description:
    'A flat concrete proving ground with ramps, walls, jumps, loops, barrels and stacked wrecks.',
  seed: 777,
  size: 1024,
  flat: true,
  surfaceOverride: 'concrete',
  terrain: {
    oceanEdge: -99999,
    oceanDepth: 0,
    mountainStart: 99999,
    mountainHeight: 0,
    desertStart: 99999,
    townZones: [],
  },
  roads: [
    {
      id: 'arena-loop',
      width: 15,
      surface: 'concrete',
      closed: true,
      points: [
        [-110, -40],
        [40, -40],
        [40, 40],
        [-110, 40],
      ],
    },
    {
      id: 'arena-crash-run',
      width: 16,
      surface: 'concrete',
      points: [
        [-130, -95],
        [130, -95],
      ],
    },
    {
      id: 'arena-sprint',
      width: 14,
      surface: 'concrete',
      points: [
        [-120, 110],
        [120, 110],
      ],
    },
  ],
  colliders: [],
  props: [],
  spawn: { position: [0, 0.2, -40], heading: -Math.PI / 2 },
  bounds: 220,
  landmarks: [
    { x: 0, z: 0, label: 'Main Pad' },
    { x: 80, z: -80, label: 'Ramp Field' },
    { x: -90, z: 60, label: 'Wall Complex' },
  ],
};

const industrial: MapDefinition = {
  id: 'industrial',
  name: 'Industrial District',
  location: 'Docklands, USA',
  description:
    'Wide asphalt lots, warehouses and long straights built for drifting and speed runs.',
  seed: 4242,
  size: 1536,
  flat: true,
  surfaceOverride: 'asphalt',
  terrain: {
    oceanEdge: -99999,
    oceanDepth: 0,
    mountainStart: 99999,
    mountainHeight: 0,
    desertStart: 99999,
    townZones: [],
  },
  roads: [
    {
      id: 'dock-loop',
      width: 16,
      surface: 'asphalt',
      closed: true,
      points: [
        [-150, -140],
        [140, -140],
        [160, -40],
        [120, 60],
        [120, 140],
        [-30, 150],
        [-150, 120],
        [-160, 20],
      ],
    },
    {
      id: 'speed-strip',
      width: 18,
      surface: 'asphalt',
      points: [
        [-280, -40],
        [280, -40],
      ],
    },
    {
      id: 'dock-road',
      width: 12,
      surface: 'concrete',
      points: [
        [-250, 20],
        [250, 20],
      ],
    },
  ],
  colliders: [],
  props: [],
  spawn: { position: [-160, 0.2, 20], heading: -Math.PI / 2 },
  bounds: 330,
  landmarks: [
    { x: 0, z: 0, label: 'Drift Lot' },
    { x: 160, z: 120, label: 'Warehouse Row' },
    { x: -160, z: -120, label: 'Speed Strip' },
  ],
};

export const MAPS: Record<string, MapDefinition> = {
  westcoast: westCoast,
  crasharena: crashArena,
  industrial,
};

export const MAP_LIST = [westCoast, crashArena, industrial];

function addCollider(
  list: Omit<WorkerCollider, 'id'>[],
  c: Omit<WorkerCollider, 'id'>,
) {
  list.push(c);
}

/** Builds the arena layout: walls, ramps, loops, barrels and stacked cars. */
function buildArenaColliders(): Omit<WorkerCollider, 'id'>[] {
  const out: Omit<WorkerCollider, 'id'>[] = [];
  // perimeter walls
  addCollider(out, {
    kind: 'box',
    x: 0,
    y: 2,
    z: -140,
    hx: 140,
    hy: 2,
    hz: 1.5,
    surface: 'concrete',
    restitution: 0.1,
  });
  addCollider(out, {
    kind: 'box',
    x: 0,
    y: 2,
    z: 140,
    hx: 140,
    hy: 2,
    hz: 1.5,
    surface: 'concrete',
  });
  addCollider(out, {
    kind: 'box',
    x: -140,
    y: 2,
    z: 0,
    hx: 1.5,
    hy: 2,
    hz: 140,
    surface: 'concrete',
  });
  addCollider(out, {
    kind: 'box',
    x: 140,
    y: 2,
    z: 0,
    hx: 1.5,
    hy: 2,
    hz: 140,
    surface: 'concrete',
  });

  // ramps
  const ramps: [number, number, number, number][] = [
    // x, z, length, width
    [60, -70, 18, 12],
    [60, 70, 22, 12],
    [-40, 90, 16, 10],
    [110, 20, 14, 9],
  ];
  for (const [x, z, len, wid] of ramps) {
    addCollider(out, {
      kind: 'ramp',
      x,
      y: 0,
      z,
      hx: len * 0.5,
      hy: 3.2,
      hz: wid * 0.5,
      incline: 1,
      surface: 'concrete',
      restitution: 0.05,
    });
  }
  // jump table
  addCollider(out, {
    kind: 'box',
    x: -80,
    y: 1.2,
    z: -60,
    hx: 6,
    hy: 1.2,
    hz: 6,
    surface: 'concrete',
  });
  // stacked blocks
  for (let i = 0; i < 5; i++) {
    addCollider(out, {
      kind: 'box',
      x: -100 + i * 9,
      y: 0.8,
      z: 70,
      hx: 4,
      hy: 0.8,
      hz: 4,
      surface: 'concrete',
    });
  }
  // concrete blocks to smash
  for (let i = 0; i < 8; i++) {
    addCollider(out, {
      kind: 'box',
      x: 100 + (i % 4) * 10,
      y: 1,
      z: -110 + Math.floor(i / 4) * 10,
      hx: 3,
      hy: 1,
      hz: 3,
      surface: 'concrete',
      breakable: true,
      mass: 900,
    });
  }
  // tyre walls
  for (let i = 0; i < 10; i++) {
    addCollider(out, {
      kind: 'cylinder',
      x: -120 + i * 6,
      y: 0.6,
      z: -110,
      radius: 1.1,
      height: 1.2,
      surface: 'concrete',
    });
  }
  return out;
}

function buildArenaProps(): Omit<WorkerProp, 'id'>[] {
  const out: Omit<WorkerProp, 'id'>[] = [];
  for (let i = 0; i < 40; i++) {
    const angle = (i / 40) * Math.PI * 2;
    const r = 40 + (i % 3) * 8;
    out.push({
      kind: 'cone',
      x: Math.cos(angle) * r,
      y: 0,
      z: Math.sin(angle) * r,
      ry: 0,
      mass: 12,
      breakable: true,
    });
  }
  for (let i = 0; i < 24; i++) {
    out.push({
      kind: 'barrel',
      x: -30 + (i % 6) * 12,
      y: 0,
      z: -20 + Math.floor(i / 6) * 14,
      ry: i * 0.4,
      mass: 45,
      breakable: true,
    });
  }
  for (let i = 0; i < 8; i++) {
    out.push({
      kind: 'sign',
      x: 118,
      y: 0,
      z: -120 + i * 16,
      ry: 0,
      mass: 20,
      breakable: true,
    });
  }
  return out;
}

function buildIndustrialColliders(): Omit<WorkerCollider, 'id'>[] {
  const out: Omit<WorkerCollider, 'id'>[] = [];
  // warehouses
  const warehouses: [number, number, number, number, number][] = [
    [180, 140, 40, 26, 12],
    [-210, 60, 46, 30, 12],
    [210, -150, 36, 24, 12],
    [-40, -190, 60, 22, 10],
  ];
  for (const [x, z, hx, hz, hy] of warehouses) {
    addCollider(out, {
      kind: 'box',
      x,
      y: hy,
      z,
      hx,
      hy,
      hz,
      surface: 'concrete',
      restitution: 0.05,
    });
  }
  // barriers
  for (let i = 0; i < 12; i++) {
    addCollider(out, {
      kind: 'box',
      x: -100 + i * 18,
      y: 0.6,
      z: 90,
      hx: 8,
      hy: 0.6,
      hz: 0.6,
      surface: 'concrete',
    });
  }
  // tyre stacks
  for (let i = 0; i < 16; i++) {
    addCollider(out, {
      kind: 'cylinder',
      x: 20 + i * 4,
      y: 0.5,
      z: -60,
      radius: 1.2,
      height: 1,
      surface: 'concrete',
    });
  }
  return out;
}

function buildIndustrialProps(): Omit<WorkerProp, 'id'>[] {
  const out: Omit<WorkerProp, 'id'>[] = [];
  // drift course cones
  for (let i = 0; i < 60; i++) {
    const t = i / 60;
    const angle = t * Math.PI * 4;
    const r = 30 + t * 55;
    out.push({
      kind: 'cone',
      x: Math.cos(angle) * r,
      y: 0,
      z: Math.sin(angle) * r,
      ry: 0,
      mass: 12,
      breakable: true,
    });
  }
  for (let i = 0; i < 20; i++) {
    out.push({
      kind: 'barrel',
      x: -120 + (i % 5) * 10,
      y: 0,
      z: 130 + Math.floor(i / 5) * 10,
      ry: 0,
      mass: 45,
      breakable: true,
    });
  }
  return out;
}

/** Populates the map with buildings, guardrails, trees and poles. */
function buildScenery(map: MapDefinition, terrain: Terrain): {
  colliders: Omit<WorkerCollider, 'id'>[];
  props: Omit<WorkerProp, 'id'>[];
} {
  const colliders: Omit<WorkerCollider, 'id'>[] = [];
  const props: Omit<WorkerProp, 'id'>[] = [];

  if (map.id === 'westcoast') {
    // guard rails along the coastal highway, one on each shoulder
    for (const road of map.roads) {
      const pts = spline2D(road.points, 8);
      const offset = road.width * 0.5 + 1.4;
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 1) continue;
        const mx = (x0 + x1) / 2;
        const mz = (z0 + z1) / 2;
        // the rail stands on the finished road surface, not on the raw terrain
        const y = terrain.heightAt(mx, mz);
        const ang = Math.atan2(dx, dz);
        // perpendicular to the road, in the XZ plane
        const px = dz / len;
        const pz = -dx / len;
        for (const side of [1, -1]) {
          const rx = mx + px * offset * side;
          const rz = mz + pz * offset * side;
          colliders.push({
            label: 'rail',
            kind: 'box',
            x: rx,
            y: y + 0.55,
            z: rz,
            hx: 0.25,
            hy: 0.55,
            hz: len * 0.5,
            ry: ang,
            surface: 'metal',
            restitution: 0.25,
          });
        }
      }
    }
    // town buildings
    const buildings: [number, number, number, number, number][] = [
      [-180, 190, 14, 10, 12],
      [-120, 230, 12, 9, 9],
      [-230, 300, 16, 12, 16],
      [-90, 320, 10, 8, 7],
      [210, -380, 15, 11, 11],
      [260, -450, 12, 9, 8],
      [170, -470, 18, 12, 14],
    ];
    for (const [x, z, hx, hz, hy] of buildings) {
      const y = terrain.baseHeight(x, z);
      colliders.push({
        kind: 'box',
        x,
        y: y + hy,
        z,
        hx,
        hy,
        hz,
        surface: 'concrete',
        restitution: 0.08,
      });
      props.push({ kind: 'pole', x: x + hx + 2, y, z, ry: 0, mass: 90, breakable: true });
    }
    // trees
    for (let i = 0; i < 240; i++) {
      const a = (i * 2.399) % (Math.PI * 2);
      const r = 120 + ((i * 137) % 1500);
      const x = Math.cos(a) * r - 200;
      const z = Math.sin(a) * r;
      if (Math.abs(x) > map.bounds || Math.abs(z) > map.bounds) continue;
      const y = terrain.baseHeight(x, z);
      if (y < 2 || y > 320) continue;
      props.push({ kind: 'tree', x, y, z, ry: (i % 7) * 0.4, mass: 400, breakable: true });
    }
    // palm trees along the coast
    for (let i = 0; i < 60; i++) {
      const z = -1400 + i * 48;
      const x = -900 + Math.sin(i * 0.7) * 40;
      const y = terrain.baseHeight(x, z);
      if (y < 0) continue;
      props.push({ kind: 'tree', x, y, z, ry: i * 0.2, mass: 260, breakable: true });
    }
    // lamp posts along the highway
    const coast = spline2D(map.roads[0].points, 10);
    for (let i = 0; i < coast.length; i += 2) {
      const [x, z] = coast[i];
      const y = terrain.baseHeight(x, z);
      props.push({ kind: 'pole', x: x + 9, y, z, ry: 0, mass: 140, breakable: true });
    }
  } else if (map.id === 'crasharena') {
    colliders.push(...buildArenaColliders());
    props.push(...buildArenaProps());
  } else {
    colliders.push(...buildIndustrialColliders());
    props.push(...buildIndustrialProps());
  }

  return { colliders, props };
}

/** Turns a map definition into the data the physics worker needs. */
export function buildWorkerWorld(map: MapDefinition): WorkerWorld {
  const terrain = new Terrain(map.seed, map.size);
  terrain.flat = !!map.flat;
  terrain.surfaceOverride = map.surfaceOverride ?? null;
  terrain.oceanEdge = map.terrain.oceanEdge;
  terrain.oceanDepth = map.terrain.oceanDepth;
  terrain.mountainStart = map.terrain.mountainStart;
  terrain.mountainHeight = map.terrain.mountainHeight;
  terrain.desertStart = map.terrain.desertStart;
  terrain.townZones = map.terrain.townZones;

  const roads = map.roads.map((road) => {
    const pts = spline2D(road.points, 10);
    const withHeight = pts.map(([x, z]) => {
      const y = terrain.baseHeight(x, z);
      return [x, y, z] as [number, number, number];
    });
    // smooth the height profile so the road is drivable
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < withHeight.length - 1; i++) {
        withHeight[i][1] = (withHeight[i - 1][1] + withHeight[i][1] * 2 + withHeight[i + 1][1]) / 4;
      }
    }
    return {
      id: road.id,
      width: road.width,
      surface: road.surface,
      points: withHeight,
      closed: road.closed,
    };
  });

  terrain.roads = roads.map((r) => ({
    id: r.id,
    width: r.width,
    surface: r.surface,
    points: r.points.map((p) => ({ x: p[0], y: p[1], z: p[2] })),
    closed: r.closed,
  }));
  terrain.build();

  const scenery = buildScenery(map, terrain);
  const colliders = [...map.colliders, ...scenery.colliders];
  const props = [...map.props, ...scenery.props];

  // Snap the spawn onto the closest road so the car always starts on tarmac
  // and faces along it.
  let spawnX = map.spawn.position[0];
  let spawnZ = map.spawn.position[2];
  let spawnHeading = map.spawn.heading;
  let bestDist = Infinity;
  for (const road of roads) {
    const pts = road.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-6) continue;
      let t = ((spawnX - a[0]) * dx + (spawnZ - a[2]) * dz) / lenSq;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = a[0] + dx * t;
      const pz = a[2] + dz * t;
      const d = Math.hypot(spawnX - px, spawnZ - pz);
      if (d < bestDist) {
        bestDist = d;
        spawnX = px;
        spawnZ = pz;
        const len = Math.sqrt(lenSq);
        // The solver body frame is +X forward / +Y up / +Z right, so a yaw of
        // h points the nose along (cos h, 0, -sin h).  Face along the road.
        spawnHeading = Math.atan2(-dz / len, dx / len);
      }
    }
  }
  const spawnY = terrain.heightAt(spawnX, spawnZ) + 0.6;

  return {
    mapId: map.id,
    terrainSeed: map.seed,
    terrainSize: map.size,
    terrainFeatures: {
      oceanEdge: map.terrain.oceanEdge,
      oceanDepth: map.terrain.oceanDepth,
      mountainStart: map.terrain.mountainStart,
      mountainHeight: map.terrain.mountainHeight,
      desertStart: map.terrain.desertStart,
      townZones: map.terrain.townZones,
    },
    roads,
    colliders: colliders.map((c, i) => ({
      ...c,
      id: `${map.id}-${c.label ?? 'col'}-${i}`,
    })),
    props: props.map((p, i) => ({ ...p, id: `${map.id}-prop-${i}` })),
    spawn: { position: [spawnX, spawnY, spawnZ], heading: spawnHeading },
    wetness: 0,
    snow: 0,
  };
}

export function getMap(id: string): MapDefinition {
  return MAPS[id] ?? MAPS.westcoast;
}

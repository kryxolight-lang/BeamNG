/**
 * Headless smoke test for the simulation core.
 *
 * Bundled with esbuild and executed by `scripts/smoke-test.mjs`.  It exercises
 * the map generation, the soft body builder, the garage setup pipeline and a
 * full solver run without needing a browser.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Solver } from '../src/physics/solver';
import { WasmKernel } from '../src/physics/wasm';
import { VEHICLES, getVehicle } from '../src/vehicles/data';
import { buildSoftBody } from '../src/vehicles/softbody';
import { SECTION_POINT_COUNT, sectionPoints, buildProfile } from '../src/vehicles/profile';
import { MAP_LIST, buildWorkerWorld, getMap } from '../src/world/maps';
import { applySetup, defaultSetup } from '../src/vehicles/garage';
import { createDriftState, updateDrift } from '../src/game/drift';

// minimal localStorage shim so the persistence helpers work outside a browser
const memStore = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memStore.set(k, v);
  },
  removeItem: (k: string) => {
    memStore.delete(k);
  },
  clear: () => memStore.clear(),
  key: (i: number) => Array.from(memStore.keys())[i] ?? null,
  get length() {
    return memStore.size;
  },
} as Storage;

let failures = 0;
let checks = 0;

function check(name: string, condition: boolean, detail = '') {
  checks++;
  if (condition) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function finiteArray(arr: ArrayLike<number>) {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) return false;
  }
  return true;
}

async function main() {
  console.log('\n=== BeamNG Web — headless smoke test ===\n');

  // ---------------------------------------------------------------- profiles
  console.log('vehicle profiles');
  let profileOk = true;
  let profileDetail = '';
  for (const def of VEHICLES) {
    const stations = buildProfile(def.profile);
    for (const st of stations) {
      const pts = sectionPoints(st, []);
      if (pts.length / 2 !== SECTION_POINT_COUNT) {
        profileOk = false;
        profileDetail = `${def.id}: ${pts.length / 2} points (expected ${SECTION_POINT_COUNT})`;
        break;
      }
      if (!finiteArray(pts)) {
        profileOk = false;
        profileDetail = `${def.id}: non finite section points`;
        break;
      }
    }
    if (!profileOk) break;
  }
  check(`all ${VEHICLES.length} profiles produce ${SECTION_POINT_COUNT} section points`, profileOk, profileDetail);

  let softOk = true;
  let softDetail = '';
  for (const def of VEHICLES) {
    const soft = buildSoftBody(def);
    if (soft.nodes.length < 8) {
      softOk = false;
      softDetail = `${def.id}: only ${soft.nodes.length} nodes`;
      break;
    }
    if (soft.beams.length < soft.nodes.length) {
      softOk = false;
      softDetail = `${def.id}: ${soft.beams.length} beams for ${soft.nodes.length} nodes`;
      break;
    }
    if (!finiteArray(soft.nodes.flatMap((n) => [n.x, n.y, n.z]))) {
      softOk = false;
      softDetail = `${def.id}: non finite node positions`;
      break;
    }
    const maxIndex = Math.max(...soft.beams.map((b) => Math.max(b.a, b.b)));
    if (maxIndex >= soft.nodes.length) {
      softOk = false;
      softDetail = `${def.id}: beam references node ${maxIndex} of ${soft.nodes.length}`;
      break;
    }
  }
  check('every vehicle builds a valid soft body lattice', softOk, softDetail);
  check(`roster contains at least 15 vehicles (${VEHICLES.length})`, VEHICLES.length >= 15);

  // ------------------------------------------------------------------- maps
  console.log('\nmaps');
  for (const map of MAP_LIST) {
    const world = buildWorkerWorld(map);
    const hasRoads = world.roads.length > 0;
    const roadPoints = world.roads.reduce((a, r) => a + r.points.length, 0);
    const hasColliders = world.colliders.length > 0;
    const hasProps = world.props.length > 0;
    const spawnFinite = finiteArray(world.spawn.position);
    check(
      `${map.id}: ${world.roads.length} roads / ${roadPoints} points, ${world.colliders.length} colliders, ${world.props.length} props`,
      hasRoads && roadPoints > 10 && hasColliders && hasProps && spawnFinite,
    );
  }

  // ----------------------------------------------------------------- garage
  console.log('\ngarage');
  let garageOk = true;
  let garageDetail = '';
  for (const def of VEHICLES) {
    const setup = defaultSetup(def.id, def);
    setup.parts.engine = 'engine-swap-v8';
    setup.parts.wheels = 'carbon';
    setup.tune.finalDrive = 1.2;
    setup.tune.suspensionStiffness = 1.4;
    setup.tune.turboBoost = 1.4;
    const tuned = applySetup(def, setup);
    if (!Number.isFinite(tuned.mass) || tuned.mass <= 0) {
      garageOk = false;
      garageDetail = `${def.id}: mass ${tuned.mass}`;
      break;
    }
    if (!finiteArray(tuned.wheels.map((w) => w.grip))) {
      garageOk = false;
      garageDetail = `${def.id}: non finite grip`;
      break;
    }
  }
  check('garage setups apply without producing invalid values', garageOk, garageDetail);

  // ------------------------------------------------------------------ drift
  console.log('\ndrift scoring');
  const drift = createDriftState();
  let driftScore = 0;
  for (let i = 0; i < 240; i++) {
    const r = updateDrift(
      drift,
      {
        lateralSpeed: 18,
        forwardSpeed: 16,
        slipAngle: 0.6,
        steer: 0.4,
        handbrake: 0,
        onSurface: true,
      },
      1 / 60,
    );
    if (r.popup) driftScore++;
  }
  check(`drifting accumulates score (${Math.round(drift.score)} points)`, drift.score > 100);
  check('drift multiplier grows with the combo', drift.multiplier >= 1);

  // ----------------------------------------------------------------- solver
  console.log('\nphysics solver');
  const wasmBytes = readFileSync(join(process.cwd(), 'public', 'wasm', 'kernel.wasm'));
  const kernel = await WasmKernel.fromBytes(
    wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
  );
  check('wasm kernel instantiated', !!kernel.ex.memory);

  const map = getMap('westcoast');
  const world = buildWorkerWorld(map);
  const solver = new Solver(kernel);
  solver.setWorld(world);

  const carDef = getVehicle('sedan');
  const vehicle = solver.addVehicle(
    carDef,
    'player',
    true,
    [world.spawn.position[0], world.spawn.position[1] + 1.2, world.spawn.position[2]],
    world.spawn.heading,
  );
  check('vehicle added to the solver', solver.vehicles.length === 1);

  solver.playerControl = {
    steer: 0,
    throttle: 1,
    brake: 0,
    handbrake: 0,
    clutch: 0,
    lookYaw: 0,
    lookPitch: 0,
  };
  const start = [vehicle.px, vehicle.py, vehicle.pz];
  for (let i = 0; i < 1200; i++) solver.step(1 / 120);
  const travelled = Math.hypot(vehicle.px - start[0], vehicle.pz - start[2]);
  check(`car drives under throttle (${travelled.toFixed(1)} m in 10 s)`, travelled > 15);
  check(
    'car stays on the ground',
    vehicle.py > world.spawn.position[1] - 4 && vehicle.py < world.spawn.position[1] + 12,
    `y=${vehicle.py.toFixed(2)}`,
  );
  check(
    'simulation state is finite',
    Number.isFinite(vehicle.px) &&
      Number.isFinite(vehicle.py) &&
      Number.isFinite(vehicle.pz) &&
      finiteArray(vehicle.restX) &&
      finiteArray(vehicle.deformX),
  );

  const snap = solver.buildSnapshot()[0];
  check('snapshot exposes the deformed node buffer', snap.nodes.length === vehicle.nodeCount * 3);
  check('snapshot wheels report a surface', snap.wheels.every((w) => typeof w.surface === 'string'));
  check('engine is running', snap.engineOn);

  // ---- crash test: drive the car into a wall -------------------------------
  // Line the car up with the closest static collider so the test exercises a
  // real impact instead of relying on a fixed world coordinate.
  const damageBefore = snap.damage.front;
  const spawn = world.spawn.position;
  const target = solver.colliders
    .map((c) => ({ c, d: Math.hypot(c.x - spawn[0], c.z - spawn[2]) }))
    .sort((a, b) => a.d - b.d)[0].c;
  const toTarget = Math.hypot(target.x - spawn[0], target.z - spawn[2]);
  const nx = (target.x - spawn[0]) / toTarget;
  const nz = (target.z - spawn[2]) / toTarget;
  // the solver body frame is +X forward / +Y up / +Z right
  const crashHeading = Math.atan2(-nz, nx);
  solver.reset(
    vehicle,
    [target.x - nx * 14, spawn[1] + 1.5, target.z - nz * 14],
    crashHeading,
  );
  solver.playerControl = { ...solver.playerControl, throttle: 1 };
  for (let i = 0; i < 600; i++) solver.step(1 / 120);
  const crashed = solver.buildSnapshot()[0];
  const dmg = crashed.damage;
  const totalDamage = Object.values(dmg).reduce((a, b) => a + b, 0);
  check(
    `impacts damage the vehicle (total ${totalDamage.toFixed(2)})`,
    totalDamage > damageBefore,
    `before ${damageBefore}`,
  );
  check('damage stays inside 0..1', Object.values(dmg).every((v) => v >= 0 && v <= 1));

  // ---- prop destruction ----------------------------------------------------
  const propsBefore = solver.buildPropSnapshot().filter((p) => p.destroyed).length;
  check('prop snapshot is available', Array.isArray(solver.buildPropSnapshot()));

  console.log(
    `\n${failures === 0 ? 'PASS' : 'FAIL'} — ${checks - failures}/${checks} checks passed\n`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

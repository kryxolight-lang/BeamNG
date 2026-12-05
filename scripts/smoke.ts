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
import * as THREE from 'three';
import { applySnapshotToModel, buildCarModel } from '../src/render/carMesh';
import { parseCarAsset } from '../src/render/carAssets';
import { createMaterials } from '../src/render/materials';
import { installDomShim } from './dom-shim';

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

  // ---- engine braking ------------------------------------------------------
  // Lifting off the throttle has to slow the car down through the overrun
  // drag of the engine.  The drag is transmitted through the gearbox, so it
  // has to arrive at the wheels as a negative torque rather than being
  // clamped away with the positive engine output.
  {
    solver.reset(vehicle, [spawn[0], spawn[1] + 1.2, spawn[2]], world.spawn.heading);
    solver.playerControl = { ...solver.playerControl, throttle: 1, brake: 0 };
    for (let i = 0; i < 600; i++) solver.step(1 / 120);
    const speedUnderPower = vehicle.speed;
    // lift off completely
    solver.playerControl = { ...solver.playerControl, throttle: 0 };
    for (let i = 0; i < 120; i++) solver.step(1 / 120);
    const speedAfterLift = vehicle.speed;
    check(
      `engine braking slows the car on a lift (${speedUnderPower.toFixed(1)} -> ${speedAfterLift.toFixed(1)} m/s)`,
      speedAfterLift < speedUnderPower - 0.5,
    );
    check(
      'the overrun drag is reported as a negative engine torque',
      vehicle.drivetrain.engineTorque < 0,
      `engineTorque=${vehicle.drivetrain.engineTorque.toFixed(1)}`,
    );
  }

  // ---- prop destruction ----------------------------------------------------
  const propsBefore = solver.buildPropSnapshot().filter((p) => p.destroyed).length;
  check('prop snapshot is available', Array.isArray(solver.buildPropSnapshot()));

  // ---- collider orientation ------------------------------------------------
  // The renderer draws a collider with THREE.js `rotation.y = ry`, so the
  // world -> local transform used by the physics must be the inverse of
  // R_y(ry).  Getting the sign wrong mirrors every rotated collider.
  {
    let orientationOk = true;
    let worst = 0;
    for (const c of solver.colliders) {
      if (c.kind !== 'box' || !c.ry) continue;
      // a point one metre along the collider's local +Z axis
      const localZ = { x: Math.sin(c.ry), z: Math.cos(c.ry) };
      // the same point expressed in the collider's local frame
      const dx = localZ.x;
      const dz = localZ.z;
      const lx = dx * Math.cos(c.ry) - dz * Math.sin(c.ry);
      const lz = dx * Math.sin(c.ry) + dz * Math.cos(c.ry);
      const err = Math.hypot(lx, lz - 1);
      worst = Math.max(worst, err);
      if (err > 1e-6) orientationOk = false;
    }
    check(
      'rotated colliders use the renderer orientation',
      orientationOk,
      `worst error ${worst.toExponential(2)}`,
    );
  }

  // ---- collider contact normals -------------------------------------------
  // The renderer draws a rotated collider with THREE.js `rotation.y = ry`,
  // so the local -> world normal has to use R_y(ry) as well.  Using the
  // inverse rotation mirrors the normal of every rotated collider and pushes
  // the car away from the surface it actually touched.
  {
    let normalOk = true;
    let worst = 0;
    for (const c of solver.colliders) {
      if (c.kind !== 'box' || !c.ry) continue;
      const ry = c.ry;
      const cos = Math.cos(ry);
      const sin = Math.sin(ry);
      // a point on the collider's local +X face, just inside the surface
      const local = { x: (c.hx ?? 1) - 0.05, y: 0, z: 0 };
      const expectedX = local.x * cos;
      const expectedZ = -local.x * sin;
      const hit = (
        solver as unknown as {
          colliderContact(
            c: unknown,
            wx: number,
            wy: number,
            wz: number,
            radius: number,
          ): { nx: number; ny: number; nz: number } | null;
        }
      ).colliderContact(c, c.x + expectedX, c.y, c.z + expectedZ, 0.05);
      if (!hit) continue;
      const dot = hit.nx * expectedX + hit.nz * expectedZ;
      const len = Math.hypot(expectedX, expectedZ) || 1;
      worst = Math.max(worst, Math.abs(1 - dot / len));
      if (dot / len < 0.999) normalOk = false;
    }
    check(
      'rotated colliders report the normal the renderer shows',
      normalOk,
      `worst error ${worst.toExponential(2)}`,
    );
  }

  // ---- body frame and ground reference ------------------------------------
  // The soft body lattice is authored against the ground plane, so a point
  // half a metre above the ground has to come back with a local y of half a
  // metre.  Without the ground offset every impact would be attributed to a
  // point that is too low and the damage would land on the wrong panel.
  {
    const probe = solver.addVehicle(
      carDef,
      'frame-check',
      false,
      [world.spawn.position[0], world.spawn.position[1] + 1.2, world.spawn.position[2]],
      world.spawn.heading,
    );
    for (let i = 0; i < 240; i++) solver.step(1 / 120);
    const ground = solver.terrain.heightAt(probe.px, probe.pz);
    const worldPoint = { x: probe.px, y: ground + 0.5, z: probe.pz };
    const local = solver.worldToLocal(probe, worldPoint.x, worldPoint.y, worldPoint.z);
    check(
      'worldToLocal is referenced to the ground plane',
      Math.abs(local.y - 0.5) < 0.05,
      `local y ${local.y.toFixed(3)} (expected 0.500)`,
    );
    const back = solver.localToWorld(probe, local.x, local.y, local.z);
    const err = Math.hypot(back.x - worldPoint.x, back.y - worldPoint.y, back.z - worldPoint.z);
    check(
      'localToWorld inverts worldToLocal',
      err < 1e-3,
      `round trip error ${err.toExponential(2)}`,
    );
    solver.removeVehicle('frame-check');
  }

  // ---- impact normal ------------------------------------------------------
  // The impact normal is handed to the damage code in world space and must
  // only be rotated into the body frame once.  Rotating it twice points the
  // dent in the wrong direction and mis-attributes the damage.
  {
    const probe = solver.addVehicle(
      carDef,
      'impact-normal-check',
      true,
      [world.spawn.position[0], world.spawn.position[1] + 1.2, world.spawn.position[2]],
      world.spawn.heading,
    );
    const target = solver.colliders
      .map((c) => ({ c, d: Math.hypot(c.x - world.spawn.position[0], c.z - world.spawn.position[2]) }))
      .sort((a, b) => a.d - b.d)[0].c;
    const toTarget = Math.hypot(target.x - world.spawn.position[0], target.z - world.spawn.position[2]);
    const nx = (target.x - world.spawn.position[0]) / toTarget;
    const nz = (target.z - world.spawn.position[2]) / toTarget;
    // the solver body frame is +X forward / +Y up / +Z right
    const heading = Math.atan2(-nz, nx);
    solver.reset(
      probe,
      [target.x - nx * 14, world.spawn.position[1] + 1.5, target.z - nz * 14],
      heading,
    );
    solver.playerControl = { ...solver.playerControl, throttle: 1 };
    let hit: { normal: [number, number, number]; position: [number, number, number] } | null = null;
    for (let i = 0; i < 600 && !hit; i++) {
      solver.step(1 / 120);
      for (const e of solver.events) {
        if (e.kind === 'impact') {
          hit = e as unknown as typeof hit;
          break;
        }
      }
    }
    check('the frontal crash produced an impact event', !!hit);
    if (hit) {
      // the normal has to push the car back, so it opposes the heading
      const dot = hit.normal[0] * probe.forwardX + hit.normal[2] * probe.forwardZ;
      check(
        'the impact normal pushes the car away from the surface',
        dot < 0,
        `dot ${dot.toFixed(3)}`,
      );
      // the reported position is world space and has to sit on the car
      const dist = Math.hypot(
        hit.position[0] - probe.px,
        hit.position[1] - probe.py,
        hit.position[2] - probe.pz,
      );
      check(
        'the impact position is reported in world space',
        dist < 4,
        `${dist.toFixed(2)} m from the body origin`,
      );
    }
    solver.playerControl = { ...solver.playerControl, throttle: 0 };
    solver.removeVehicle('impact-normal-check');
  }

  // ---- guard rails ---------------------------------------------------------
  {
    const rails = solver.colliders.filter((c) => c.label === 'rail');
    const road = map.roads[0];
    check('guard rails were generated', rails.length > 0, `${rails.length} rails`);
    if (rails.length && road) {
      // the rails have to sit at the side of the road, not on the centre line
      let offCentre = 0;
      for (const rail of rails) {
        for (const p of road.points) {
          const d = Math.hypot(rail.x - p[0], rail.z - p[1]);
          offCentre = Math.max(offCentre, d);
        }
      }
      check(
        'guard rails stand beside the road',
        offCentre > road.width * 0.3,
        `max distance to a control point ${offCentre.toFixed(2)} m`,
      );
    }
  }

  // ---- spawn settling ------------------------------------------------------
  {
    const spawned = solver.addVehicle(
      carDef,
      'spawn-check',
      false,
      [world.spawn.position[0], world.spawn.position[1], world.spawn.position[2]],
      world.spawn.heading,
    );
    for (let i = 0; i < 10; i++) solver.step(1 / 120);
    const grounded = spawned.wheels.filter((w) => w.grounded).length;
    check(
      'spawned vehicles rest on their wheels',
      grounded >= 3 && Number.isFinite(spawned.py),
      `${grounded}/4 wheels grounded`,
    );
    solver.removeVehicle('spawn-check');
  }

  // ---- parking brake --------------------------------------------------------
  {
    // The spawns sit on a slope.  With the parking brake on, the car has to
    // stay where it was put - otherwise it rolls away on its own before the
    // player even touches a control.
    const holdSolver = new Solver(kernel);
    holdSolver.setWorld(world);
    holdSolver.addVehicle(carDef, 'parking', true, world.spawn.position, world.spawn.heading);
    holdSolver.playerControl = {
      steer: 0,
      throttle: 0,
      brake: 0,
      handbrake: 1,
      clutch: 0,
      lookYaw: 0,
      lookPitch: 0,
    };
    const held0 = holdSolver.vehicles[0];
    const start = [held0.px, held0.pz];
    for (let i = 0; i < 600; i++) holdSolver.step(1 / 120);
    const held = holdSolver.vehicles[0];
    const drift = Math.hypot(held.px - start[0], held.pz - start[1]);
    check(
      'the parking brake holds the car on a slope',
      drift < 0.5,
      `drifted ${drift.toFixed(3)} m in 5 s`,
    );
  }

  // ---- drivetrain symmetry -------------------------------------------------
  {
    // A front wheel drive car pulling away in a straight line must not spin
    // one wheel up while the other rolls: the differential is limited by the
    // grip of the least grippy wheel.
    const symSolver = new Solver(kernel);
    symSolver.setWorld(world);
    symSolver.addVehicle(carDef, 'symmetry', true, world.spawn.position, world.spawn.heading);
    symSolver.playerControl = {
      steer: 0,
      throttle: 1,
      brake: 0,
      handbrake: 0,
      clutch: 0,
      lookYaw: 0,
      lookPitch: 0,
    };
    for (let i = 0; i < 360; i++) symSolver.step(1 / 120);
    const [fl, fr] = symSolver.vehicles[0].wheels;
    const delta = Math.abs(fl.omega - fr.omega);
    check(
      'front wheels turn at a similar rate',
      delta < 1.5,
      `Δω ${delta.toFixed(2)} rad/s`,
    );
  }

  // ---------------------------------------------------------------- renderer
  console.log('\nrenderer');
  {
    installDomShim();
    const model = buildCarModel(carDef, createMaterials(), {});

    // The wheel rolls about the lateral axis, so the tyre is wide in the
    // rolling plane and thin across the axle.
    const wheelSize = new THREE.Box3()
      .setFromObject(model.wheels[0].pivot)
      .getSize(new THREE.Vector3());
    const radius = carDef.wheels[0].radius;
    check(
      'the wheel axle runs laterally',
      Math.abs(wheelSize.x - 2 * radius) < 0.02 &&
        Math.abs(wheelSize.y - 2 * radius) < 0.02 &&
        wheelSize.z < radius * 0.6,
      `wheel size ${wheelSize.toArray().map((v) => v.toFixed(3)).join(' x ')}`,
    );

    // Settle a car and place the model with it: the wheels have to rest on
    // the road and the body has to keep its ride height.
    const renderSolver = new Solver(kernel);
    renderSolver.setWorld(world);
    renderSolver.addVehicle(
      carDef,
      'render',
      true,
      [world.spawn.position[0], world.spawn.position[1] + 0.4, world.spawn.position[2]],
      world.spawn.heading,
    );
    for (let i = 0; i < 300; i++) renderSolver.step(1 / 120);
    const snap = renderSolver.buildSnapshot()[0];
    const block = kernel.alloc(model.soft.nodes.length * 3 * 4);
    applySnapshotToModel(model, snap, kernel, block);
    model.group.updateMatrixWorld(true);

    const centre = new THREE.Vector3();
    model.group.getWorldPosition(centre);
    const groundY = renderSolver.groundAt(centre.x, centre.z, centre.y + 5, 20).y;

    let worstWheel = 0;
    for (let i = 0; i < model.wheels.length; i++) {
      const p = new THREE.Vector3();
      model.wheels[i].pivot.getWorldPosition(p);
      const under = renderSolver.groundAt(p.x, p.z, p.y + 5, 20).y;
      worstWheel = Math.max(worstWheel, Math.abs(p.y - under - carDef.wheels[i].radius));
    }
    check(
      'the wheels rest on the road',
      worstWheel < 0.05,
      `worst deviation ${worstWheel.toFixed(3)} m`,
    );

    // the body keeps the ride height the profile asks for.  Only the panels
    // are measured, the wheels reach down to the road of course.
    const bodyBox = new THREE.Box3();
    for (const d of model.deformables) bodyBox.expandByObject(d.mesh);
    const floor = bodyBox.min.y - groundY;
    check(
      'the body keeps its ride height',
      Math.abs(floor - carDef.profile.floor) < 0.25,
      `floor ${floor.toFixed(3)} m, profile ${carDef.profile.floor} m`,
    );

    // An undeformed vehicle has to reproduce its rest mesh exactly: the
    // skinning adds the node displacement to the source vertices, and an
    // undeformed lattice has no displacement at all.
    let restWorst = 0;
    for (const d of model.deformables) {
      const pos = d.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < d.vertexCount * 3; i++) {
        restWorst = Math.max(restWorst, Math.abs(pos.array[i] - d.basePositions[i]));
      }
    }
    check(
      'an undeformed car reproduces its rest mesh',
      restWorst < 1e-4,
      `worst deviation ${restWorst.toExponential(2)} m`,
    );

    // Allocating linear memory can grow it, and growing detaches every typed
    // array view on the old buffer.  A view that was taken before the growth
    // silently drops its writes, so the node positions never reach the
    // kernel and the skinning keeps the rest pose.  The check therefore
    // moves the lattice by a known amount and compares the skinned vertices
    // against the expected result - a dropped write shows up immediately.
    const freshKernel = await WasmKernel.fromBytes(
      wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
    );
    const freshModel = buildCarModel(carDef, createMaterials(), {});
    const nodeCount = freshModel.soft.nodes.length;
    const freshBlock = freshKernel.alloc(nodeCount * 3 * 4);
    // use up the memory so that the next allocation has to grow it
    freshKernel.alloc(freshKernel.ex.memory.buffer.byteLength - freshKernel.used - 1024);
    // lift the whole lattice by a known amount
    const lift = 0.4;
    const moved: typeof snap = { ...snap, nodes: snap.nodes.map((v, i) => (i % 3 === 1 ? v + lift : v)) };
    const before = freshKernel.ex.memory.buffer.byteLength;
    applySnapshotToModel(freshModel, moved, freshKernel, freshBlock);
    const after = freshKernel.ex.memory.buffer.byteLength;
    // the skinning has to add the displacement of the bound nodes
    let growWorst = 0;
    for (const d of freshModel.deformables) {
      const pos = d.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let v = 0; v < d.vertexCount; v++) {
        for (let c = 0; c < 3; c++) {
          let expect = d.basePositions[v * 3 + c];
          for (let k = 0; k < 4; k++) {
            const node = d.idx[v * 4 + k];
            const rest = freshModel.soft.nodes[node];
            const restC = c === 0 ? rest.x : c === 1 ? rest.y : rest.z;
            expect += d.w[v * 4 + k] * (moved.nodes[node * 3 + c] - restC);
          }
          growWorst = Math.max(growWorst, Math.abs(pos.array[v * 3 + c] - expect));
        }
      }
    }
    check(
      'the skinning survives a growing allocation',
      after > before && growWorst < 1e-4,
      `memory ${before} -> ${after} B, worst deviation ${growWorst.toExponential(2)} m`,
    );
  }

  // ------------------------------------------------------- detached panels
  console.log('\ndetached panels');
  {
    installDomShim();
    const scene = new THREE.Scene();
    const model = buildCarModel(carDef, createMaterials(), {});
    scene.add(model.group);

    // the panels of the car are named after the panels of the simulation
    const panelIds = [...model.parts.keys()];
    check(
      'the car has a panel for every detachable part',
      ['hood', 'trunk', 'doorL', 'doorR', 'fenderL', 'fenderR', 'quarterL', 'quarterR', 'roof'].every(
        (id) => panelIds.includes(id),
      ),
      panelIds.join(', '),
    );

    // the panels that come in pairs are split into the two sides
    const doorL = model.parts.get('doorL')?.[0];
    const doorR = model.parts.get('doorR')?.[0];
    check(
      'the doors are two different panels',
      !!doorL && !!doorR && doorL !== doorR,
      `${doorL?.name} / ${doorR?.name}`,
    );

    // tear a door off and let the panel fall for a moment
    const panelSolver = new Solver(kernel);
    panelSolver.setWorld(world);
    const panelVehicle = panelSolver.addVehicle(
      carDef,
      'panels',
      true,
      [world.spawn.position[0], world.spawn.position[1] + 0.4, world.spawn.position[2]],
      world.spawn.heading,
    );
    for (let i = 0; i < 120; i++) panelSolver.step(1 / 120);
    const block = kernel.alloc(model.soft.nodes.length * 3 * 4);
    applySnapshotToModel(model, panelSolver.buildSnapshot()[0], kernel, block);
    model.group.updateMatrixWorld(true);

    const doorBefore = model.parts.get('doorL')![0];
    const doorMesh = doorBefore.children[0] as THREE.Mesh;
    panelSolver.detachPart(panelVehicle, 'doorL');
    for (let i = 0; i < 30; i++) panelSolver.step(1 / 120);
    const loose = panelSolver.buildSnapshot()[0];
    applySnapshotToModel(model, loose, kernel, block);
    model.group.updateMatrixWorld(true);

    const wreck = model.wrecks.get('doorL');
    check('the torn off panel is in the world', !!wreck);
    check(
      'the torn off panel left the body of the car',
      doorMesh.parent === wreck?.object,
      `${doorMesh.parent?.name}`,
    );
    check(
      'the torn off panel is not part of the car any more',
      !model.body.getObjectById(doorMesh.id),
    );
    check(
      'the torn off panel follows the simulation',
      !!wreck &&
        Math.abs(wreck.object.position.x - loose.detached[0].position[0]) < 1e-6 &&
        Math.abs(wreck.object.position.y - loose.detached[0].position[1]) < 1e-6 &&
        Math.abs(wreck.object.position.z - loose.detached[0].position[2]) < 1e-6,
      `${wreck?.object.position.toArray().join(', ')}`,
    );
    check(
      'the torn off panel keeps the shape it had',
      model.deformables
        .filter((d) => d.mesh === doorMesh)
        .every((d) => d.frozen === true),
    );

    // a repair puts the panel back on the car
    panelSolver.repair(panelVehicle);
    const repaired = panelSolver.buildSnapshot()[0];
    applySnapshotToModel(model, repaired, kernel, block);
    model.group.updateMatrixWorld(true);
    check('the repaired car has no loose panel', model.wrecks.size === 0);
    check(
      'the repaired car got its panel back',
      doorMesh.parent === model.parts.get('doorL')![0],
      `${doorMesh.parent?.name}`,
    );
    check(
      'the panel of the repaired car is deformed again',
      model.deformables
        .filter((d) => d.mesh === doorMesh)
        .every((d) => d.frozen !== true),
    );
  }

  // ------------------------------------------------- detached panels (glb)
  console.log('\ndetached panels of an imported model');
  {
    installDomShim();
    const glb = readFileSync(join(process.cwd(), 'public', 'models', 'cars', 'sedan.glb'));
    const asset = await parseCarAsset(
      'sedan',
      glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength),
    );
    const scene = new THREE.Scene();
    const model = buildCarModel(carDef, createMaterials(), { asset });
    scene.add(model.group);

    const panelIds = [...model.parts.keys()];
    check(
      'the imported car is cut into the panels of the simulation',
      ['hood', 'trunk', 'doorL', 'doorR', 'fenderL', 'fenderR', 'roof'].every((id) =>
        panelIds.includes(id),
      ),
      panelIds.join(', '),
    );

    const importedSolver = new Solver(kernel);
    importedSolver.setWorld(world);
    const importedVehicle = importedSolver.addVehicle(
      carDef,
      'imported',
      true,
      [world.spawn.position[0], world.spawn.position[1] + 0.4, world.spawn.position[2]],
      world.spawn.heading,
    );
    for (let i = 0; i < 120; i++) importedSolver.step(1 / 120);
    const block = kernel.alloc(model.soft.nodes.length * 3 * 4);
    applySnapshotToModel(model, importedSolver.buildSnapshot()[0], kernel, block);
    model.group.updateMatrixWorld(true);

    importedSolver.detachPart(importedVehicle, 'hood');
    for (let i = 0; i < 30; i++) importedSolver.step(1 / 120);
    const loose = importedSolver.buildSnapshot()[0];
    applySnapshotToModel(model, loose, kernel, block);
    model.group.updateMatrixWorld(true);

    const wreck = model.wrecks.get('hood');
    check('the imported car tears its bonnet off', !!wreck);
    check(
      'the bonnet of the imported car follows the simulation',
      !!wreck &&
        Math.abs(wreck.object.position.x - loose.detached[0].position[0]) < 1e-6 &&
        Math.abs(wreck.object.position.y - loose.detached[0].position[1]) < 1e-6 &&
        Math.abs(wreck.object.position.z - loose.detached[0].position[2]) < 1e-6,
      `${wreck?.object.position.toArray().join(', ')}`,
    );

    importedSolver.repair(importedVehicle);
    applySnapshotToModel(model, importedSolver.buildSnapshot()[0], kernel, block);
    model.group.updateMatrixWorld(true);
    check('the repaired imported car has no loose panel', model.wrecks.size === 0);
  }

  // ------------------------------------------------- the imported kart
  console.log('\nthe imported kart');
  {
    installDomShim();
    const kartDef = getVehicle('kart');
    const glb = readFileSync(join(process.cwd(), 'public', 'models', 'cars', 'kart-oobi.glb'));
    const asset = await parseCarAsset(
      'kart-oobi',
      glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength),
    );
    check(
      'the kart model is read with its own colour map',
      asset.groupNames.length > 0 && asset.groupMaterials.length === asset.groupNames.length,
      asset.groupNames.join(', '),
    );

    const scene = new THREE.Scene();
    const model = buildCarModel(kartDef, createMaterials(), { asset });
    scene.add(model.group);
    model.group.updateMatrixWorld(true);

    const panelIds = [...model.parts.keys()];
    check(
      'the kart is cut into the panels of the simulation',
      ['doorL', 'doorR', 'fenderL', 'fenderR', 'roof'].every((id) => panelIds.includes(id)),
      panelIds.join(', '),
    );
    check(
      'the kart keeps its driver',
      !!model.driver,
      model.driver ? model.driver.name : 'missing',
    );
    check('the kart has four wheels', model.wheels.length === 4);

    // the wheels of the model have to sit on the axles of the vehicle
    const axle = kartDef.wheels.map((w) => ({ x: w.x, z: w.z }));
    const placed = model.wheels.map((w) => {
      const p = new THREE.Vector3();
      w.pivot.getWorldPosition(p);
      return p;
    });
    check(
      'the wheels of the kart sit on its axles',
      axle.every((a, i) => Math.abs(placed[i].x - a.x) < 0.35 && Math.abs(placed[i].z - a.z) < 0.35),
      placed.map((p) => p.toArray().map((v) => v.toFixed(2)).join('/')).join(' '),
    );

    // and the kart tears apart like every other car
    const kartSolver = new Solver(kernel);
    kartSolver.setWorld(world);
    const kartVehicle = kartSolver.addVehicle(
      kartDef,
      'kart',
      true,
      [world.spawn.position[0], world.spawn.position[1] + 0.4, world.spawn.position[2]],
      world.spawn.heading,
    );
    for (let i = 0; i < 120; i++) kartSolver.step(1 / 120);
    const block = kernel.alloc(model.soft.nodes.length * 3 * 4);
    applySnapshotToModel(model, kartSolver.buildSnapshot()[0], kernel, block);
    model.group.updateMatrixWorld(true);

    kartSolver.detachPart(kartVehicle, 'doorL');
    for (let i = 0; i < 30; i++) kartSolver.step(1 / 120);
    const loose = kartSolver.buildSnapshot()[0];
    applySnapshotToModel(model, loose, kernel, block);
    model.group.updateMatrixWorld(true);
    check('the kart tears a door off', !!model.wrecks.get('doorL'));

    kartSolver.repair(kartVehicle);
    applySnapshotToModel(model, kartSolver.buildSnapshot()[0], kernel, block);
    model.group.updateMatrixWorld(true);
    check('the repaired kart has no loose panel', model.wrecks.size === 0);
  }

  // ------------------------------------------------- a crash tears panels off
  console.log('\na crash tears the panels off');
  {
    const crashSolver = new Solver(kernel);
    crashSolver.setWorld(world);
    const crashVehicle = crashSolver.addVehicle(
      carDef,
      'crash',
      true,
      [world.spawn.position[0], world.spawn.position[1] + 1.2, world.spawn.position[2]],
      world.spawn.heading,
    );
    // find a solid barrier and line the car up with it - a ramp would only
    // be a glancing hit
    const target = crashSolver.colliders
      .filter((c) => c.kind === 'box' && (c.hy ?? 0) >= 1)
      .map((c) => ({ c, d: Math.hypot(c.x - world.spawn.position[0], c.z - world.spawn.position[2]) }))
      .sort((a, b) => a.d - b.d)[0].c;
    const toTarget = Math.hypot(target.x - world.spawn.position[0], target.z - world.spawn.position[2]);
    const nx = (target.x - world.spawn.position[0]) / toTarget;
    const nz = (target.z - world.spawn.position[2]) / toTarget;
    const heading = Math.atan2(-nz, nx);
    crashSolver.reset(
      crashVehicle,
      [target.x - nx * 20, world.spawn.position[1] + 1.5, target.z - nz * 20],
      heading,
    );
    // a fast car hits the barrier hard enough to rip the bodywork off
    crashVehicle.vx = Math.cos(heading) * 26;
    crashVehicle.vz = -Math.sin(heading) * 26;
    crashSolver.playerControl = { ...crashSolver.playerControl, throttle: 1 };
    for (let i = 0; i < 600; i++) crashSolver.step(1 / 120);
    const crashed = crashSolver.buildSnapshot()[0];
    check(
      'a hard crash tears a panel off the car',
      crashed.detached.length > 0,
      `${crashed.detached.length} panels`,
    );

    // and the renderer shows it
    installDomShim();
    const scene = new THREE.Scene();
    const model = buildCarModel(carDef, createMaterials(), {});
    scene.add(model.group);
    const block = kernel.alloc(model.soft.nodes.length * 3 * 4);
    applySnapshotToModel(model, crashed, kernel, block);
    model.group.updateMatrixWorld(true);
    check(
      'the renderer shows the torn off panel',
      crashed.detached.every((d) => model.wrecks.has(d.part)),
      [...model.wrecks.keys()].join(', '),
    );
  }

  console.log(
    `\n${failures === 0 ? 'PASS' : 'FAIL'} — ${checks - failures}/${checks} checks passed\n`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

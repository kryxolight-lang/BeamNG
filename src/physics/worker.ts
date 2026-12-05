/// <reference lib="webworker" />
/**
 * Physics worker.
 *
 * Runs the whole simulation on a fixed timestep so the result is stable and
 * independent of the render frame rate.  The renderer receives a snapshot
 * every frame.
 */
import { Solver } from './solver';
import { WasmKernel } from './wasm';
import type { MainToWorker, WorkerFrame } from './types';

const FIXED_DT = 1 / 120;
const MAX_STEPS = 6;

let solver: Solver | null = null;
let kernel: WasmKernel | null = null;
let paused = false;
let lastTime = 0;
let accumulator = 0;
let running = false;
let frameCounter = 0;

async function init(wasmUrl: string) {
  kernel = await WasmKernel.load(wasmUrl);
  solver = new Solver(kernel);
  running = true;
  lastTime = performance.now();
  (self as unknown as Worker).postMessage({
    type: 'ready',
    wasmBytes: kernel.ex.memory.buffer.byteLength,
  });
  loop();
}

function loop() {
  if (!running || !solver) return;
  const now = performance.now();
  let dt = (now - lastTime) / 1000;
  lastTime = now;
  if (dt > 0.25) dt = 0.25;

  const t0 = performance.now();
  if (!paused) {
    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_STEPS) {
      solver.step(FIXED_DT);
      accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_STEPS) accumulator = 0;
  }
  const physicsMs = performance.now() - t0;

  const frame: WorkerFrame = {
    type: 'frame',
    time: solver.time,
    vehicles: solver.buildSnapshot(),
    props: solver.buildPropSnapshot(),
    events: solver.events.slice(),
    physicsMs,
  };
  (self as unknown as Worker).postMessage(frame);

  frameCounter++;
  const budget = 1000 / 60;
  const spent = performance.now() - now;
  setTimeout(loop, Math.max(0, budget - spent - 1));
}

self.onmessage = async (ev: MessageEvent<MainToWorker>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    await init(msg.wasmUrl);
    return;
  }
  if (!solver) return;
  switch (msg.type) {
    case 'addVehicle':
      solver.addVehicle(msg.def, msg.id, msg.player, msg.position, msg.heading, msg.aiRoad);
      break;
    case 'removeVehicle':
      solver.removeVehicle(msg.id);
      break;
    case 'control':
      solver.playerControl = msg.control;
      break;
    case 'setWorld':
      solver.setWorld(msg.world);
      break;
    case 'resetVehicle': {
      const v = solver.findVehicle(msg.id);
      if (v && solver.world) {
        solver.reset(v, solver.world.spawn.position, solver.world.spawn.heading);
      }
      break;
    }
    case 'repairVehicle': {
      const v = solver.findVehicle(msg.id);
      if (v) solver.repair(v);
      break;
    }
    case 'action':
      solver.action(msg.id, msg.action);
      break;
    case 'setPaused':
      paused = msg.paused;
      break;
    case 'tune':
      solver.tuneVehicle(msg.id, msg.tune);
      break;
    case 'setQuality':
      solver.quality = msg.level;
      break;
    case 'teleport': {
      const v = solver.findVehicle(msg.id);
      if (v) {
        v.px = msg.position[0];
        v.py = msg.position[1];
        v.pz = msg.position[2];
        const h = msg.heading * 0.5;
        v.qx = 0;
        v.qy = Math.sin(h);
        v.qz = 0;
        v.qw = Math.cos(h);
        v.vx = v.vy = v.vz = 0;
        v.wx = v.wy = v.wz = 0;
      }
      break;
    }
    default:
      break;
  }
};

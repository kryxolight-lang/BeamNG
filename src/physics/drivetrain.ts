/**
 * Drivetrain: engine torque curve, turbo, clutch, gearbox and differentials.
 */
import type { DiffType, DriveType, EngineDef, GearboxDef } from './types';

export interface DrivetrainState {
  rpm: number;
  gear: number;
  shiftTimer: number;
  clutch: number;
  boost: number;
  /** torque delivered to the driven wheels (Nm) */
  outputTorque: number;
  engineTorque: number;
  /** engine is running */
  running: boolean;
  /** seconds since the engine died (for restart logic) */
  stalled: boolean;
}

export function sampleTorqueCurve(engine: EngineDef, rpm: number): number {
  const c = engine.curve;
  const t = Math.max(0, Math.min(1, (rpm - engine.idle) / (engine.redline - engine.idle)));
  const idx = t * (c.length - 1);
  const i0 = Math.floor(idx);
  const i1 = Math.min(c.length - 1, i0 + 1);
  const f = idx - i0;
  return c[i0] * (1 - f) + c[i1] * f;
}

export function createDrivetrainState(): DrivetrainState {
  return {
    rpm: 800,
    gear: 1,
    shiftTimer: 0,
    clutch: 0,
    boost: 0,
    outputTorque: 0,
    engineTorque: 0,
    running: true,
    stalled: false,
  };
}

export interface GearboxResult {
  ratio: number;
  gearIndex: number;
}

/** Picks the gear for automatic mode. */
export function autoShift(
  state: DrivetrainState,
  gearbox: GearboxDef,
  engine: EngineDef,
  throttle: number,
  speed: number,
  dt: number,
): number {
  state.shiftTimer = Math.max(0, state.shiftTimer - dt);
  if (state.shiftTimer > 0) return state.gear;
  const ratios = gearbox.ratios;
  const upAt = engine.redline * 0.9;
  const downAt = engine.redline * 0.42;
  if (state.gear < 1) return state.gear;
  if (state.gear < ratios.length && state.rpm > upAt && throttle > 0.1 && state.shiftTimer <= 0) {
    state.gear++;
    state.shiftTimer = gearbox.shiftTime;
  } else if (state.gear > 1 && state.rpm < downAt && state.shiftTimer <= 0) {
    state.gear--;
    state.shiftTimer = gearbox.shiftTime * 0.7;
  }
  void speed;
  return state.gear;
}

/** Total gear ratio for the current gear. */
export function gearRatio(gearbox: GearboxDef, gear: number): number {
  if (gear < 0) return gearbox.reverse;
  if (gear === 0) return 0;
  const idx = Math.min(gearbox.ratios.length - 1, gear - 1);
  return gearbox.ratios[idx] * gearbox.final;
}

/**
 * Distributes torque between the wheels of an axle according to the
 * differential type.
 */
export function differentialSplit(
  type: DiffType,
  omegaLeft: number,
  omegaRight: number,
  torque: number,
  lockStrength: number,
  inertia: number,
): [number, number] {
  // The torque can be negative - engine braking drags the driven wheels back
  // through the differential - so the limits are taken from the magnitude of
  // the torque.  Using the signed value would flip the limits and let the
  // coupling term drive one wheel forwards while the car is being slowed.
  const mag = Math.abs(torque);
  if (type === 'locked') {
    // equalise the speeds strongly
    const delta = omegaLeft - omegaRight;
    const raw = (delta * inertia) / 0.02;
    const coupling = Math.max(-mag * 1.6, Math.min(mag * 1.6, raw));
    return [torque * 0.5 - coupling, torque * 0.5 + coupling];
  }
  if (type === 'lsd') {
    const delta = omegaLeft - omegaRight;
    const lock = Math.min(mag * lockStrength, Math.abs(delta) * inertia * 6);
    const coupling = Math.sign(delta) * lock;
    return [torque * 0.5 - coupling, torque * 0.5 + coupling];
  }
  return [torque * 0.5, torque * 0.5];
}

/** Torque split between the axles. */
export function axleSplit(drive: DriveType, torque: number): { front: number; rear: number } {
  if (drive === 'fwd') return { front: torque, rear: 0 };
  if (drive === 'rwd') return { front: 0, rear: torque };
  return { front: torque * 0.38, rear: torque * 0.62 };
}

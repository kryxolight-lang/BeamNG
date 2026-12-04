/**
 * Drift scoring: angle, speed, combo multiplier and the goal ladder.
 */
import { clamp, clamp01 } from '../core/math';

export interface DriftPopups {
  text: string;
  sub?: string;
  time: number;
}

export interface DriftState {
  score: number;
  combo: number;
  multiplier: number;
  currentAngle: number;
  isDrifting: boolean;
  driftTime: number;
  comboTimer: number;
  best: number;
  goals: number[];
  goalIndex: number;
  popups: DriftPopups[];
  banked: number;
  lastAngle: number;
}

export const DRIFT_GOALS = [6500, 9500, 12750];

export function createDriftState(): DriftState {
  return {
    score: 0,
    combo: 0,
    multiplier: 1,
    currentAngle: 0,
    isDrifting: false,
    driftTime: 0,
    comboTimer: 0,
    best: Number(localStorage.getItem('beamng.drift.best') ?? 0),
    goals: [...DRIFT_GOALS],
    goalIndex: 0,
    popups: [],
    banked: 0,
    lastAngle: 0,
  };
}

export interface DriftInput {
  /** lateral velocity in m/s */
  lateralSpeed: number;
  /** forward speed in m/s */
  forwardSpeed: number;
  /** slip angle in radians */
  slipAngle: number;
  /** steering input */
  steer: number;
  /** handbrake */
  handbrake: number;
  onSurface: boolean;
}

/** Updates the drift scoring, returns events for the HUD. */
export function updateDrift(state: DriftState, input: DriftInput, dt: number): {
  popup?: string;
  goalReached?: number;
} {
  const speed = Math.hypot(input.lateralSpeed, input.forwardSpeed);
  const angle = Math.abs(input.slipAngle);
  const minAngle = 0.22; // ~12 degrees
  const maxAngle = 1.4;
  const drifting =
    input.onSurface && speed > 6.5 && angle > minAngle && angle < maxAngle + 0.4 && input.handbrake >= 0;

  state.currentAngle = angle;

  if (drifting) {
    state.isDrifting = true;
    state.driftTime += dt;
    state.comboTimer = 1.35;
    // score grows with angle and speed
    const angleFactor = clamp01((angle - minAngle) / 0.9);
    const speedFactor = clamp01(speed / 45);
    const gain = (18 + angleFactor * 120) * speedFactor * state.multiplier * dt;
    state.score += gain;
    state.combo += gain;
    if (state.combo > 400) {
      state.multiplier = Math.min(5, 1 + Math.floor(state.combo / 400));
    }
  } else {
    if (state.isDrifting && state.driftTime > 0.5) {
      state.banked += state.combo;
      state.popups.push({
        text: `+${Math.round(state.combo)}`,
        sub: state.combo > 1500 ? 'GREAT DRIFT!' : undefined,
        time: 1.6,
      });
    }
    state.isDrifting = false;
    state.driftTime = 0;
    state.combo = 0;
    state.multiplier = 1;
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) state.combo = 0;
  }

  for (const p of state.popups) p.time -= dt;
  state.popups = state.popups.filter((p) => p.time > 0);

  let goalReached: number | undefined;
  while (state.goalIndex < state.goals.length && state.score >= state.goals[state.goalIndex]) {
    goalReached = state.goals[state.goalIndex];
    state.goalIndex++;
  }
  if (state.score > state.best) {
    state.best = state.score;
    localStorage.setItem('beamng.drift.best', String(Math.round(state.best)));
  }

  void input.steer;
  void clamp;
  return { goalReached };
}

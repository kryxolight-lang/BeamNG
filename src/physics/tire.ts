/**
 * Tyre model: slip ratio, slip angle, combined slip (friction circle),
 * load sensitivity, temperature and surface dependent grip.
 */

export interface TireInput {
  /** longitudinal speed at the contact patch (m/s) */
  vLong: number;
  /** lateral speed at the contact patch (m/s) */
  vLat: number;
  /** wheel angular speed (rad/s) */
  omega: number;
  /** wheel radius (m) */
  radius: number;
  /** vertical load (N) */
  load: number;
  /** tyre grip coefficient from the vehicle definition */
  grip: number;
  /** surface friction multiplier */
  surfaceGrip: number;
  /** 0..1 tyre temperature */
  temp: number;
  /** 0..1 damage */
  damage: number;
  flat: boolean;
  /** brake torque (Nm) */
  brakeTorque: number;
  /** engine torque applied to this wheel (Nm) */
  driveTorque: number;
  /** wheel rotational inertia */
  inertia: number;
  dt: number;
}

export interface TireOutput {
  /** longitudinal force (N) */
  fx: number;
  /** lateral force (N) */
  fy: number;
  slipRatio: number;
  slipAngle: number;
  /** 0..1 how much the tyre is sliding */
  slip: number;
  /** updated wheel angular velocity */
  omega: number;
  /** updated tyre temperature */
  temp: number;
  /** brake torque actually applied (ABS may reduce it) */
  appliedBrake: number;
  /** largest longitudinal force the tyre can transmit (friction limit) */
  maxForce: number;
}

const magicFormula = (slip: number, B: number, C: number, D: number, E: number) =>
  D * Math.sin(C * Math.atan(B * slip - E * (B * slip - Math.atan(B * slip))));

export function computeTire(input: TireInput, out: TireOutput): TireOutput {
  const {
    vLong,
    vLat,
    omega,
    radius,
    load,
    grip,
    surfaceGrip,
    damage,
    flat,
    dt,
  } = input;

  const safeLong = Math.max(Math.abs(vLong), 1.2);

  const slipRatio = (omega * radius - vLong) / safeLong;
  const slipAngle = Math.atan2(-vLat, safeLong);

  // load sensitivity: grip falls as the tyre is loaded up, but the
  // coefficient can never reach zero (or the tyre would lose all friction)
  const loadFactor = Math.max(0.45, 1 - 0.00006 * Math.max(0, load - 3200));
  // temperature: peak grip in a warm window, but a hot tyre only loses a
  // modest amount of grip so that a spinning wheel can still be caught
  const tempFactor = Math.max(0.72, 1 - 0.42 * Math.abs(input.temp - 0.62));
  // damage reduces grip
  const damageFactor = 1 - damage * 0.45;
  const flatFactor = flat ? 0.52 : 1;

  const mu = grip * surfaceGrip * loadFactor * tempFactor * damageFactor * flatFactor;
  const D = mu * load;

  // longitudinal
  const fx0 = magicFormula(slipRatio, 11.5, 1.62, D, 0.35);
  // lateral
  const fy0 = magicFormula(Math.tan(slipAngle), 9.2, 1.35, D, 0.42);

  // friction ellipse
  const maxForce = Math.max(0, D) * 1.02;
  const combined = Math.hypot(fx0, fy0);
  const scale = combined > maxForce && combined > 1e-6 ? maxForce / combined : 1;
  const fx = fx0 * scale;
  const fy = fy0 * scale;

  // wheel spin dynamics
  const drive = input.driveTorque;
  const reaction = fx * radius;
  let newOmega = omega + ((drive - reaction) / Math.max(0.05, input.inertia)) * dt;

  // brakes (ABS cuts torque when the wheel is locked)
  let appliedBrake = input.brakeTorque;
  const locking = Math.abs(newOmega) < 0.6 && Math.abs(vLong) > 2.2;
  if (locking) appliedBrake *= 0.22;
  if (appliedBrake > 0) {
    const dOmega = (appliedBrake / Math.max(0.05, input.inertia)) * dt;
    if (Math.abs(newOmega) <= dOmega) newOmega = 0;
    else newOmega -= Math.sign(newOmega) * dOmega;
  }

  // Tyre temperature model.  The tyre settles at an operating temperature
  // that depends on how hard it is working, and approaches it with a time
  // constant of roughly a second.  Sliding heats the tyre up, but only up to
  // a point - a locked or spinning wheel must not lose so much grip that it
  // can never recover.
  const slipHeat = Math.min(
    0.42,
    Math.abs(slipRatio) * 0.5 + Math.abs(slipAngle) * 0.6,
  );
  const targetTemp = 0.58 + slipHeat;
  const temp = Math.max(
    0,
    Math.min(1, input.temp + (targetTemp - input.temp) * Math.min(1, dt * 1.2)),
  );

  out.fx = fx;
  out.fy = fy;
  out.slipRatio = slipRatio;
  out.slipAngle = slipAngle;
  out.slip = Math.min(1, Math.hypot(slipRatio * 0.65, slipAngle * 1.15));
  out.omega = newOmega;
  out.temp = temp;
  out.appliedBrake = appliedBrake;
  out.maxForce = maxForce;
  return out;
}

/** Rolling resistance coefficient for a surface. */
export const rollingResistance = (surfaceRolling: number, load: number) =>
  0.0115 * surfaceRolling * load;

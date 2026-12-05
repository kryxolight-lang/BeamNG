/**
 * Frame helpers that connect the ground referenced mesh layout to the rigid
 * body frame used by the simulation.
 *
 * The vehicle meshes and the soft body lattice are authored against the road
 * surface: a floor height of 0.26 means "0.26 m above the ground".  The rigid
 * body on the other hand is simulated with its origin at the centre of mass,
 * and the wheels hang below that origin on the suspension.  The vertical
 * distance between the two frames is what `bodyGroundOffset` returns:
 *
 *   mount height above ground = restLength + radius - compression
 *   centre of mass height     = mount height - mountHeight(local)
 *
 * The renderer offsets the ground referenced meshes by that amount and the
 * solver uses it to place the collision hull, so the painted body, the soft
 * body and the wheels all stay lined up with the physics.
 */
import type { VehicleDef } from '../physics/types';

/** Standard gravity, used for the static suspension balance. */
export const GRAVITY = 9.81;

/**
 * How far the suspension sags under the vehicle's own weight.  Every corner
 * carries an equal share of the mass, so the compression follows directly
 * from the spring rate of the suspension.
 */
export function staticCompression(def: VehicleDef): number {
  const n = def.wheels.length;
  if (!n) return 0;
  let stiffness = 0;
  for (const w of def.wheels) stiffness += w.stiffness;
  stiffness /= n;
  if (stiffness <= 0) return 0;
  return (def.mass * GRAVITY) / n / stiffness;
}

/**
 * Height of the rigid body origin above the ground when the vehicle rests on
 * its suspension.  Positive values mean the centre of mass sits above the
 * road, which is the case for every road car.
 */
export function bodyGroundOffset(def: VehicleDef): number {
  const n = def.wheels.length;
  if (!n) return 0;
  const sag = staticCompression(def);
  let sum = 0;
  for (const w of def.wheels) sum += w.restLength + w.radius - w.y;
  return sum / n - sag;
}

/**
 * Height of a wheel centre above the ground, expressed in the ground
 * referenced frame the meshes are built in.  `compression` is the current
 * suspension travel, so the wheel rises and falls with the body.
 *
 * The rigid body puts the wheel centre `restLength - compression` below the
 * suspension mount, and the mount itself sits `groundOffset` above the ground
 * reference of the mesh frame.
 */
export function axleHeight(
  def: VehicleDef,
  index: number,
  compression: number,
  groundOffset: number,
): number {
  const w = def.wheels[index];
  if (!w) return 0;
  return w.y - w.restLength + compression + groundOffset;
}

/**
 * Crash severity.
 *
 * The impact energy is the kinetic energy of the collision along the
 * contact normal: `E = ½ m v²`.  It is the single number that decides how
 * hard a hit was, and every part of the game - the damage model, the
 * camera shake, the particles and the sound - has to agree on what a "light
 * bump" and a "heavy crash" are.  The thresholds therefore live here
 * instead of being spread over the individual systems.
 *
 * The reference energy is the energy of a 1300 kg car hitting a wall at
 * 25 m/s (90 km/h), which is a crash that should destroy the car.
 */
import { clamp01 } from '../core/math';

/** The energy of a crash that is about to write the car off. */
export const SEVERE_IMPACT_ENERGY = 42000;

/** The energy above which the glass breaks. */
export const GLASS_IMPACT_ENERGY = 16000;

/** The energy above which the car catches fire. */
export const FIRE_IMPACT_ENERGY = 34000;

/**
 * The damage a panel has to take before it tears off the car.
 *
 * The damage of a panel is the sum of the severities of the hits that
 * landed on it, so a single heavy hit is enough while a series of light
 * bumps is not.
 */
export const PANEL_DETACH_DAMAGE = 0.7;

/**
 * How hard the hit was, 0..1.
 *
 * @param energy kinetic energy of the impact in joule
 */
export function impactSeverity(energy: number): number {
  return clamp01(energy / SEVERE_IMPACT_ENERGY);
}

/**
 * The severity of a hit relative to the energy that shatters the glass.
 *
 * A few light scrapes should still be visible, so the scale starts well
 * below the glass threshold.
 */
export function impactStrength(energy: number): number {
  return clamp01(energy / 26000);
}

/**
 * The vocabulary of the body panels.
 *
 * The simulation, the renderer and the damage model all talk about the same
 * panels, so their names live in one place.  A panel that spans the whole
 * width of the car - the bonnet, the boot and the bumpers - is one piece of
 * bodywork and has a single name.  The panels that come in pairs carry the
 * side they are on, the right hand side of the car is the positive lateral
 * axis.
 */

/** the panels that are one piece of bodywork across the whole car */
export const FULL_WIDTH_PANELS = new Set(['bumperF', 'bumperR', 'hood', 'trunk']);

/** the panels that come in pairs, one per side of the car */
export const SIDE_PANELS = new Set(['fender', 'door', 'quarter']);

/** the panels that can tear off the car */
export const DETACHABLE_PANELS = new Set([
  'bumperF',
  'bumperR',
  'hood',
  'trunk',
  'doorL',
  'doorR',
  'fenderL',
  'fenderR',
  'quarterL',
  'quarterR',
  'roof',
]);

/**
 * The name of the panel a node of the lattice belongs to.  `z` is the
 * lateral coordinate of the node, the panels that come in pairs are named
 * after the side they are on.
 */
export function panelForSide(base: string, z: number): string {
  if (FULL_WIDTH_PANELS.has(base)) return base;
  if (z > 0.02) return `${base}R`;
  if (z < -0.02) return `${base}L`;
  return 'body';
}

/** true when the panel can tear off the car */
export function isDetachablePanel(id: string): boolean {
  return DETACHABLE_PANELS.has(id);
}

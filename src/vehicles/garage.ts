/**
 * Garage: per vehicle setup, the parts catalogue, paint layers, decals and
 * tuning.  Setups are stored in localStorage.
 */
import type { TuneSettings, VehicleDef } from '../physics/types';

export type PartCategory =
  | 'engine'
  | 'transmission'
  | 'wheels'
  | 'tires'
  | 'spoiler'
  | 'bumperF'
  | 'bumperR'
  | 'bodyKit'
  | 'skirt'
  | 'seats'
  | 'steeringWheel'
  | 'lights'
  | 'exhaust'
  | 'brakes';

export interface PartDef {
  id: string;
  name: string;
  category: PartCategory;
  description: string;
  /** multiplicative effects applied to the vehicle definition */
  effects: {
    torque?: number;
    power?: number;
    mass?: number;
    grip?: number;
    brake?: number;
    downforce?: number;
    drag?: number;
    turbo?: number;
    steering?: number;
  };
}

export const PARTS: PartDef[] = [
  // engines
  { id: 'engine-stock', name: 'Stock Engine', category: 'engine', description: 'Factory engine. Reliable, modest.', effects: {} },
  { id: 'engine-swap-v8', name: 'Swapped V8', category: 'engine', description: 'Big bore V8 swap. Huge torque, heavy nose.', effects: { torque: 1.35, power: 1.4, mass: 90 } },
  { id: 'engine-swap-turbo', name: 'Turbocharged Four', category: 'engine', description: 'Small block turbo. Revvy and strong.', effects: { torque: 1.2, power: 1.22, turbo: 0.4, mass: 35 } },
  { id: 'engine-diesel', name: 'Diesel Six', category: 'engine', description: 'Torquey diesel. Slow but relentless.', effects: { torque: 1.25, mass: 70, power: 0.95 } },
  { id: 'engine-supercharger', name: 'Supercharger', category: 'engine', description: 'Roots blower. Instant boost.', effects: { torque: 1.25, power: 1.3, turbo: 0.6, mass: 60 } },
  { id: 'engine-electric', name: 'Hybrid Unit', category: 'engine', description: 'Electric assist. Silent and instant.', effects: { power: 1.15, torque: 1.3, mass: 110 } },
  // transmissions
  { id: 'trans-stock', name: 'Stock Gearbox', category: 'transmission', description: 'Factory ratios.', effects: {} },
  { id: 'trans-close', name: 'Close Ratio Box', category: 'transmission', description: 'Short ratios for fast shifts.', effects: { power: 1.04, mass: -12 } },
  { id: 'trans-long', name: 'Long Ratio Box', category: 'transmission', description: 'Tall gearing, better top speed.', effects: { drag: -0.04 } },
  { id: 'trans-s sequential', name: 'Sequential Race', category: 'transmission', description: 'No torque interruption.', effects: { power: 1.06, mass: -20 } },
  // wheels
  { id: 'steelie', name: 'Steel Wheels', category: 'wheels', description: 'Heavy steel rims.', effects: { mass: 24, grip: -0.02 } },
  { id: 'sport18', name: 'Sport 18"', category: 'wheels', description: 'Lightweight alloys.', effects: { mass: -12, grip: 0.03 } },
  { id: 'deepDish', name: 'Deep Dish', category: 'wheels', description: 'Wide lip rims for stance.', effects: { mass: -4, grip: 0.05 } },
  { id: 'gold15', name: 'Gold 15"', category: 'wheels', description: 'Classic rally wheels.', effects: { mass: -6, grip: 0.04 } },
  { id: 'carbon', name: 'Carbon Rims', category: 'wheels', description: 'Featherweight carbon.', effects: { mass: -22, grip: 0.06 } },
  // tires
  { id: 'street', name: 'Street Radial', category: 'tires', description: 'All round road tyre.', effects: {} },
  { id: 'sport', name: 'Performance Sport', category: 'tires', description: 'Sticky semi slicks.', effects: { grip: 0.12 } },
  { id: 'rally', name: 'Rally Gravel', category: 'tires', description: 'Chunky blocks for loose surfaces.', effects: { grip: 0.06, mass: 4 } },
  { id: 'drift', name: 'Drift Special', category: 'tires', description: 'Hard rear compound.', effects: { grip: 0.04 } },
  { id: 'offroad', name: 'All Terrain', category: 'tires', description: 'Huge sidewalls for rocks.', effects: { grip: 0.02, mass: 16 } },
  // spoilers
  { id: 'spoiler-none', name: 'No Wing', category: 'spoiler', description: 'Clean look.', effects: {} },
  { id: 'spoiler-lip', name: 'Deck Lip', category: 'spoiler', description: 'Subtle lip spoiler.', effects: { downforce: 0.04, drag: 0.02 } },
  { id: 'wingGroupB', name: 'Group B Wing', category: 'spoiler', description: 'Huge rally wing.', effects: { downforce: 0.32, drag: 0.1 } },
  { id: 'wingLarge', name: 'Large GT Wing', category: 'spoiler', description: 'Serious downforce.', effects: { downforce: 0.42, drag: 0.08 } },
  // bumpers
  { id: 'bumper-stock', name: 'Stock Bumper', category: 'bumperF', description: 'Factory bumper.', effects: {} },
  { id: 'bumper-chrome', name: 'Chrome Bumper', category: 'bumperF', description: 'Vintage chrome.', effects: { mass: 6 } },
  { id: 'bumper-carbon', name: 'Carbon Splitter', category: 'bumperF', description: 'Lightweight carbon lip.', effects: { downforce: 0.06, mass: -6 } },
  { id: 'bumper-offroad', name: 'Offroad Bumper', category: 'bumperF', description: 'Tow hooks and tube.', effects: { mass: 24 } },
  // body kits
  { id: 'kit-none', name: 'Stock Body', category: 'bodyKit', description: 'Factory bodywork.', effects: {} },
  { id: 'kit-wide', name: 'Wide Body Kit', category: 'bodyKit', description: 'Flared arches, wider stance.', effects: { mass: 18, grip: 0.05 } },
  { id: 'kit-gt', name: 'GT Aero Pack', category: 'bodyKit', description: 'Splitter, diffuser, vents.', effects: { downforce: 0.24, drag: -0.03, mass: 12 } },
  { id: 'kit-rugged', name: 'Rugged Kit', category: 'bodyKit', description: 'Reinforced offroad body.', effects: { mass: 40, grip: 0.02 } },
  // skirts
  { id: 'skirt-none', name: 'No Skirts', category: 'skirt', description: 'Clean sides.', effects: {} },
  { id: 'skirt-side', name: 'Side Skirts', category: 'skirt', description: 'Lower looking sides.', effects: { downforce: 0.05, mass: 5 } },
  // seats
  { id: 'seats-stock', name: 'Cloth Seats', category: 'seats', description: 'Comfy originals.', effects: {} },
  { id: 'seats-bucket', name: 'Bucket Seats', category: 'seats', description: 'Deep support buckets.', effects: { mass: -8 } },
  { id: 'seats-carbon', name: 'Carbon Shell Seats', category: 'seats', description: 'Race shells.', effects: { mass: -12 } },
  // steering wheel
  { id: 'steering-stock', name: 'Stock Wheel', category: 'steeringWheel', description: 'Factory wheel.', effects: {} },
  { id: 'steering-sport', name: 'Sport Wheel', category: 'steeringWheel', description: 'Flat bottom rim.', effects: { steering: 0.04 } },
  { id: 'steering-wood', name: 'Wooden Wheel', category: 'steeringWheel', description: 'Classic rim.', effects: { steering: 0.02 } },
  // lights
  { id: 'lights-stock', name: 'Stock Lights', category: 'lights', description: 'Factory lamps.', effects: {} },
  { id: 'lights-led', name: 'LED Projectors', category: 'lights', description: 'Bright white projectors.', effects: {} },
  { id: 'lights-hid', name: 'HID Xenon', category: 'lights', description: 'Huge reach at night.', effects: {} },
  { id: 'lightbar', name: 'Roof Light Bar', category: 'lights', description: 'Police style bar.', effects: { mass: 8, drag: 0.02 } },
  // exhaust
  { id: 'exhaust-stock', name: 'Stock Exhaust', category: 'exhaust', description: 'Quiet and tidy.', effects: {} },
  { id: 'exhaust-sport', name: 'Sport Exhaust', category: 'exhaust', description: 'Louder, freer flow.', effects: { power: 1.05 } },
  { id: 'exhaust-side', name: 'Side Exit', category: 'exhaust', description: 'Side pipes for style.', effects: { power: 1.03, mass: -2 } },
  // brakes
  { id: 'brakes-stock', name: 'Stock Brakes', category: 'brakes', description: 'Factory discs.', effects: {} },
  { id: 'brakes-drilled', name: 'Drilled & Slotted', category: 'brakes', description: 'Better heat dissipation.', effects: { brake: 0.18, mass: 4 } },
  { id: 'brakes-carbon', name: 'Carbon Ceramic', category: 'brakes', description: 'Track spec stopping.', effects: { brake: 0.32, mass: -6 } },
];

export const PARTS_BY_CATEGORY = PARTS.reduce<Record<string, PartDef[]>>((acc, p) => {
  (acc[p.category] ||= []).push(p);
  return acc;
}, {});

export const CATEGORY_LABELS: Record<PartCategory, string> = {
  engine: 'Engine',
  transmission: 'Transmission',
  wheels: 'Wheels',
  tires: 'Tyres',
  spoiler: 'Spoiler',
  bumperF: 'Front Bumper',
  bumperR: 'Rear Bumper',
  bodyKit: 'Body Kit',
  skirt: 'Side Skirts',
  seats: 'Seats',
  steeringWheel: 'Steering Wheel',
  lights: 'Lights',
  exhaust: 'Exhaust',
  brakes: 'Brakes',
};

export const PAINT_COLORS = [
  '#c8342a', '#e8503a', '#f2c400', '#f0f2f4', '#2f6fd0', '#1b1d21',
  '#46d16a', '#d94f7a', '#39d0ff', '#8b5cf6', '#e07a1f', '#6b5238',
  '#9aa0a6', '#111318', '#00e676', '#ff6f00',
];

export const PAINT_FINISHES = ['gloss', 'metallic', 'matte', 'pearl'] as const;

export interface DecalDef {
  id: string;
  name: string;
  texture: number;
}

export const DECALS: DecalDef[] = [
  { id: 'apex', name: 'APEX Racing', texture: 0 },
  { id: 'volt', name: 'Volt Energy', texture: 1 },
  { id: 'nova', name: 'Nova Motorsport', texture: 2 },
  { id: 'turbo', name: 'Turbo Division', texture: 3 },
  { id: 'forge', name: 'Forge Works', texture: 4 },
  { id: 'rally', name: 'Rally Team', texture: 5 },
];

export interface PaintLayer {
  color: string;
  finish: (typeof PAINT_FINISHES)[number];
}

export interface GarageSetup {
  vehicleId: string;
  parts: Record<string, string>;
  paint: PaintLayer[];
  decals: { id: string; side: 'left' | 'right' | 'door' | 'hood' | 'roof'; scale: number }[];
  plate: string;
  tune: TuneSettings;
  hiddenParts: string[];
}

export const DEFAULT_TUNE: TuneSettings = {
  tirePressure: 2.2,
  suspensionStiffness: 1,
  rideHeight: 0,
  camber: -1.5,
  toe: 0.1,
  gearRatios: [],
  finalDrive: 1,
  brakeBias: 0.62,
  diffLock: 0.5,
  turboBoost: 1,
  turboSize: 1,
  downforce: 1,
  gearSpacing: 1,
};

const STORAGE_KEY = 'beamng.garage.v1';

export function defaultSetup(vehicleId: string, def: VehicleDef): GarageSetup {
  const parts: Record<string, string> = {};
  for (const [cat, list] of Object.entries(PARTS_BY_CATEGORY)) {
    const preferred = def.parts[cat as PartCategory];
    const found = list.find((p) => p.id === preferred || p.id === `${cat}-stock`);
    parts[cat] = (found ?? list[0]).id;
  }
  return {
    vehicleId,
    parts,
    paint: [{ color: def.color, finish: 'gloss' }],
    decals: [],
    plate: 'BCR 1000',
    tune: { ...DEFAULT_TUNE },
    hiddenParts: [],
  };
}

export class GarageStore {
  setups: Record<string, GarageSetup> = {};

  constructor() {
    this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) this.setups = JSON.parse(raw);
    } catch (err) {
      console.warn('[garage] could not load setups', err);
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.setups));
    } catch (err) {
      console.warn('[garage] could not save setups', err);
    }
  }

  get(vehicleId: string, def: VehicleDef): GarageSetup {
    if (!this.setups[vehicleId]) this.setups[vehicleId] = defaultSetup(vehicleId, def);
    return this.setups[vehicleId];
  }

  reset(vehicleId: string, def: VehicleDef) {
    this.setups[vehicleId] = defaultSetup(vehicleId, def);
    this.save();
  }
}

/** Applies the garage setup to a vehicle definition (returns a clone). */
export function applySetup(def: VehicleDef, setup: GarageSetup): VehicleDef {
  const clone: VehicleDef = JSON.parse(JSON.stringify(def));
  for (const [category, partId] of Object.entries(setup.parts)) {
    const part = PARTS.find((p) => p.id === partId);
    if (!part) continue;
    const e = part.effects;
    if (e.torque) clone.engine.torque *= e.torque;
    if (e.power) clone.engine.torque *= e.power;
    if (e.mass) clone.mass = Math.max(120, clone.mass + e.mass);
    if (e.grip) {
      for (const w of clone.wheels) w.grip = Math.max(0.3, w.grip * (1 + e.grip));
    }
    if (e.brake) clone.brakeTorque *= 1 + e.brake;
    if (e.downforce) clone.downforce += e.downforce;
    if (e.drag) clone.drag = Math.max(0.15, clone.drag * (1 + e.drag));
    if (e.turbo) {
      clone.engine.turbo = clone.engine.turbo ?? {
        boost: 0.6,
        spool: 0.4,
        threshold: 3000,
      };
      clone.engine.turbo.boost += e.turbo;
    }
    if (e.steering) clone.steeringMax *= 1 + e.steering;
    if (category === 'spoiler' && part.id !== 'spoiler-none') clone.parts.spoiler = part.id;
    if (category === 'lights') clone.parts.lights = part.id === 'lightbar' ? 'lightbar' : undefined;
    if (category === 'wheels') clone.parts.wheels = part.id;
    if (category === 'tires') clone.parts.tires = part.id;
    if (category === 'engine') clone.parts.engine = part.id;
    if (category === 'transmission') clone.parts.transmission = part.id;
  }

  // tuning
  const t = setup.tune;
  for (const w of clone.wheels) {
    w.stiffness *= t.suspensionStiffness;
    w.damping *= Math.sqrt(t.suspensionStiffness);
    w.grip *= 0.85 + t.tirePressure * 0.09;
  }
  clone.gearbox.final *= t.finalDrive;
  clone.gearbox.ratios = clone.gearbox.ratios.map((r) => 1 / (1 + (1 - r) * (t.gearSpacing - 1)));
  clone.brakeTorque *= 1;
  clone.downforce *= t.downforce;
  if (clone.engine.turbo) clone.engine.turbo.boost *= t.turboBoost;
  for (const w of clone.wheels) {
    w.z += w.z > 0 ? t.rideHeight * 0.05 : -t.rideHeight * 0.05;
  }
  return clone;
}

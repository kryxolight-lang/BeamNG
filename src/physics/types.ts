/**
 * Shared types between the main thread and the physics worker.
 */
import type { ProfileSpec } from '../vehicles/profile';

export type SurfaceType =
  | 'asphalt'
  | 'concrete'
  | 'dirt'
  | 'gravel'
  | 'grass'
  | 'sand'
  | 'wet'
  | 'ice'
  | 'metal';

export type DriveType = 'rwd' | 'fwd' | 'awd';
export type DiffType = 'open' | 'lsd' | 'locked';

export interface WheelDef {
  /** local mount position */
  x: number;
  y: number;
  z: number;
  radius: number;
  width: number;
  steer: boolean;
  drive: boolean;
  brakeTorque: number;
  /** suspension */
  restLength: number;
  stiffness: number;
  damping: number;
  antiRoll: number;
  /** tyre */
  grip: number;
  /** visual rim size */
  rimRadius: number;
  /** component id used by the damage system */
  id: string;
}

export interface EngineDef {
  idle: number;
  redline: number;
  limit: number;
  /** peak torque in Nm */
  torque: number;
  /** torque curve multiplier sampled across the rpm range */
  curve: number[];
  inertia: number;
  cylinders: number;
  turbo?: { boost: number; spool: number; threshold: number };
  fuelCapacity: number;
  oilCapacity: number;
  coolantCapacity: number;
}

export interface GearboxDef {
  ratios: number[];
  reverse: number;
  final: number;
  automatic: boolean;
  shiftTime: number;
}

export interface VehicleDef {
  id: string;
  name: string;
  brand: string;
  className: string;
  description: string;
  mass: number;
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  profile: ProfileSpec;
  wheels: WheelDef[];
  engine: EngineDef;
  gearbox: GearboxDef;
  drive: DriveType;
  diff: DiffType;
  /** aerodynamic drag coefficient * frontal area */
  drag: number;
  downforce: number;
  frontalArea: number;
  brakeTorque: number;
  steeringMax: number;
  color: string;
  rimColor: string;
  interiorColor: string;
  /** engine sound character */
  sound: { base: number; cylinders: number; growl: number; turbo: boolean; diesel: boolean };
  /** name of the imported model in public/models/cars, if there is one */
  model?: string;
  stats: {
    power: number;
    torque: number;
    mass: number;
    topSpeed: number;
    accel: number;
    handling: number;
    braking: number;
  };
  /** default part choices */
  parts: {
    engine?: string;
    transmission?: string;
    wheels?: string;
    tires?: string;
    spoiler?: string;
    bumperF?: string;
    bumperR?: string;
    bodyKit?: string;
    skirt?: string;
    seats?: string;
    steeringWheel?: string;
    lights?: string;
    exhaust?: string;
    brakes?: string;
  };
  tags: string[];
}

export interface ControlInput {
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
  clutch: number;
  lookYaw: number;
  lookPitch: number;
}

export interface WheelState {
  /** suspension compression 0..1 */
  compression: number;
  /** spin angle for rendering */
  rotation: number;
  /** steering angle in radians */
  steerAngle: number;
  /** contact patch velocity magnitude */
  slip: number;
  grounded: boolean;
  /** 0..1 - how much this wheel is slipping */
  slipRatio: number;
  slipAngle: number;
  /** tyre temperature 0..1 */
  temp: number;
  damage: number;
  flat: boolean;
  surface: SurfaceType;
  /**
   * Height of the wheel centre in the ground referenced frame the vehicle
   * meshes are built in.  The renderer places the wheel at this height, so
   * the wheel always sits on the road and moves with the suspension.
   */
  axleY: number;
  /** world height of the contact patch (the road under the tyre) */
  contactY: number;
}

export interface DamageState {
  engine: number;
  radiator: number;
  transmission: number;
  suspension: number;
  brakes: number;
  steering: number;
  exhaust: number;
  fuelTank: number;
  lights: number;
  windows: number;
  roof: number;
  front: number;
  rear: number;
  left: number;
  right: number;
  chassis: number;
}

export interface DetachedPartState {
  part: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  velocity: [number, number, number];
  angular: [number, number, number];
}

export interface VehicleSnapshot {
  id: string;
  position: [number, number, number];
  /**
   * Height of the rigid body origin above the ground.  The meshes are built
   * against the ground plane, so the renderer offsets them by this amount.
   */
  groundOffset: number;
  quaternion: [number, number, number, number];
  velocity: [number, number, number];
  angular: [number, number, number];
  speed: number;
  rpm: number;
  gear: number;
  throttle: number;
  brake: number;
  handbrake: number;
  engineOn: boolean;
  wheels: WheelState[];
  damage: DamageState;
  parts: Record<string, number>;
  detached: DetachedPartState[];
  /** deformed node positions (local space), xyz per node */
  nodes: Float32Array;
  /** per-node broken flag */
  brokenNodes: Uint8Array;
  fuel: number;
  coolant: number;
  oil: number;
  temperature: number;
  boost: number;
  slipstream: number;
}

export interface ImpactEvent {
  kind: 'impact' | 'break' | 'detach' | 'skid' | 'splash' | 'engine';
  vehicleId: string;
  position: [number, number, number];
  normal: [number, number, number];
  energy: number;
  speed: number;
  part?: string;
  otherId?: string;
}

export interface PropState {
  id: string;
  kind: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
  destroyed: boolean;
  scale: number;
}

export type WorkerToMain =
  | { type: 'ready'; wasmBytes: number }
  | WorkerFrame;

export interface WorkerFrame {
  type: 'frame';
  time: number;
  vehicles: VehicleSnapshot[];
  props: PropState[];
  events: ImpactEvent[];
  physicsMs: number;
}

export type MainToWorker =
  | { type: 'init'; wasmUrl: string }
  | {
      type: 'addVehicle';
      def: VehicleDef;
      id: string;
      player: boolean;
      position: [number, number, number];
      heading: number;
      /** for traffic: the index of the road the car should follow */
      aiRoad?: number;
    }
  | { type: 'removeVehicle'; id: string }
  | { type: 'control'; control: ControlInput }
  | { type: 'setWorld'; world: WorkerWorld }
  | { type: 'resetVehicle'; id: string }
  | { type: 'repairVehicle'; id: string }
  | { type: 'action'; id: string; action: string }
  | { type: 'tune'; id: string; tune: Partial<TuneSettings> }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'setQuality'; level: number }
  | { type: 'teleport'; id: string; position: [number, number, number]; heading: number };

export interface TuneSettings {
  tirePressure: number;
  suspensionStiffness: number;
  rideHeight: number;
  camber: number;
  toe: number;
  gearRatios: number[];
  finalDrive: number;
  brakeBias: number;
  diffLock: number;
  turboBoost: number;
  turboSize: number;
  downforce: number;
  gearSpacing: number;
}

export interface WorkerWorld {
  mapId: string;
  terrainSeed: number;
  terrainSize: number;
  terrainFeatures: {
    oceanEdge: number;
    oceanDepth: number;
    mountainStart: number;
    mountainHeight: number;
    desertStart: number;
    townZones: { x: number; z: number; r: number }[];
    /** how wide the flat ground around a road is */
    roadCorridor: number;
  };
  roads: {
    id: string;
    width: number;
    surface: SurfaceType;
    points: [number, number, number][];
    closed?: boolean;
  }[];
  colliders: WorkerCollider[];
  props: WorkerProp[];
  spawn: { position: [number, number, number]; heading: number };
  wetness: number;
  snow: number;
}

export interface WorkerCollider {
  id: string;
  /** what the collider represents, used to build a readable id */
  label?: string;
  kind: 'box' | 'cylinder' | 'ramp';
  x: number;
  y: number;
  z: number;
  /** half extents for boxes */
  hx?: number;
  hy?: number;
  hz?: number;
  /** rotation around Y */
  ry?: number;
  /** cylinder radius / height */
  radius?: number;
  height?: number;
  /** ramp: incline along local X */
  incline?: number;
  /** surface type */
  surface?: SurfaceType;
  restitution?: number;
  /** static (immovable) or destructible */
  breakable?: boolean;
  mass?: number;
}

export interface WorkerProp {
  id: string;
  kind: 'cone' | 'barrel' | 'sign' | 'fence' | 'box' | 'tree' | 'pole' | 'tyreStack';
  x: number;
  y: number;
  z: number;
  ry: number;
  mass: number;
  breakable: boolean;
  /** the model of the prop, relative to the models of the scenery */
  model?: string;
  /** the size of the model, one is the size it was built in */
  scale?: number;
}

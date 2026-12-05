/**
 * The physics solver.
 *
 * Runs inside the physics worker on a fixed timestep.  Every vehicle is a
 * rigid body (chassis) plus a soft body lattice (deformation) plus four
 * raycast wheels.  Impacts push nodes around permanently (plastic), which
 * is what makes panels crumple, hoods fold and parts tear away.
 */
import { clamp, clamp01, lerp } from '../core/math';
import { PANEL_DETACH_DAMAGE, impactSeverity } from '../game/crash';
import { SURFACES, Terrain, type SurfaceType } from '../world/terrain';
import { buildSoftBody, type SoftBodyDef } from '../vehicles/softbody';
import { axleHeight, bodyGroundOffset } from '../vehicles/frame';
import { computeTire, rollingResistance, type TireOutput } from './tire';
import {
  autoShift,
  axleSplit,
  createDrivetrainState,
  differentialSplit,
  gearRatio,
  sampleTorqueCurve,
  type DrivetrainState,
} from './drivetrain';
import type {
  TuneSettings,
  ControlInput,
  DamageState,
  DetachedPartState,
  ImpactEvent,
  PropState,
  VehicleDef,
  VehicleSnapshot,
  WheelState,
  WorkerCollider,
  WorkerWorld,
} from './types';
import type { WasmKernel } from './wasm';

const GRAVITY = -9.81;
const AIR_RHO = 1.225;

export interface WheelRuntime {
  def: VehicleDef['wheels'][number];
  /** local mount */
  lx: number;
  ly: number;
  lz: number;
  omega: number;
  rotation: number;
  steerAngle: number;
  compression: number;
  lastCompression: number;
  grounded: boolean;
  slipRatio: number;
  slipAngle: number;
  slip: number;
  temp: number;
  damage: number;
  flat: boolean;
  surface: SurfaceType;
  /** wheel centre height in the ground referenced mesh frame */
  axleY: number;
  /** largest longitudinal force the tyre can transmit (friction limit, N) */
  tractionLimit: number;
  /** world contact point */
  cx: number;
  cy: number;
  cz: number;
  /** last computed forces */
  fx: number;
  fy: number;
  fz: number;
  /** torque delivered to this wheel by the drivetrain (Nm) */
  driveTorque: number;
}

export interface DetachedBody {
  part: string;
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  mass: number;
  radius: number;
  rest: boolean;
}

export interface PropBody {
  id: string;
  kind: string;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  ry: number;
  mass: number;
  radius: number;
  height: number;
  breakable: boolean;
  destroyed: boolean;
  tilt: number;
}

export class Vehicle {
  readonly def: VehicleDef;
  readonly soft: SoftBodyDef;
  readonly id: string;
  player: boolean;

  // rigid body
  px = 0;
  py = 0;
  pz = 0;
  qx = 0;
  qy = 0;
  qz = 0;
  qw = 1;
  vx = 0;
  vy = 0;
  vz = 0;
  wx = 0;
  wy = 0;
  wz = 0;

  mass: number;
  invMass: number;
  ixx = 1;
  iyy = 1;
  izz = 1;
  invIxx = 1;
  invIyy = 1;
  invIzz = 1;

  // soft body (SoA, padded to a multiple of 4)
  readonly nodeCount: number;
  readonly padded: number;
  readonly restX: Float32Array;
  readonly restY: Float32Array;
  readonly restZ: Float32Array;
  readonly plasticX: Float32Array;
  readonly plasticY: Float32Array;
  readonly plasticZ: Float32Array;
  readonly deformX: Float32Array;
  readonly deformY: Float32Array;
  readonly deformZ: Float32Array;
  readonly defVelX: Float32Array;
  readonly defVelY: Float32Array;
  readonly defVelZ: Float32Array;
  readonly invMassNode: Float32Array;
  readonly beamRest: Float32Array;
  readonly beamK: Float32Array;
  readonly beamC: Float32Array;
  readonly beamBreak: Float32Array;
  readonly beamBroken: Uint8Array;
  readonly beamCount: number;
  readonly paddedBeams: number;

  // wasm scratch
  pRest = 0;
  pPlastic = 0;
  pDeform = 0;
  pWorld = 0;
  pVel = 0;
  pForce = 0;
  pInvMass = 0;
  pBeams = 0;
  pBeamForce = 0;
  pI1 = 0;
  pI2 = 0;
  pNodeForce = 0;

  // scratch (JS side)
  localX: Float32Array;
  localY: Float32Array;
  localZ: Float32Array;

  wheels: WheelRuntime[] = [];
  drivetrain: DrivetrainState = createDrivetrainState();
  damage: DamageState = {
    engine: 0,
    radiator: 0,
    transmission: 0,
    suspension: 0,
    brakes: 0,
    steering: 0,
    exhaust: 0,
    fuelTank: 0,
    lights: 0,
    windows: 0,
    roof: 0,
    front: 0,
    rear: 0,
    left: 0,
    right: 0,
    chassis: 0,
  };
  partDamage: Record<string, number> = {};
  /**
   * the damage of the individual panels.  A panel that is wrecked comes off
   * the car, so the damage has to be remembered from hit to hit.
   */
  panelDamage: Record<string, number> = {};
  detached: DetachedBody[] = [];

  fuel = 1;
  coolant = 1;
  oil = 1;
  temperature = 0.2;
  engineOn = true;
  starterEngaged = false;
  /** front/rear brake bias */
  brakeBias = 0.62;
  camber = -1.5;
  toe = 0.1;
  baseGrip: number[] = [];
  baseStiffness: number[] = [];
  baseDamping: number[] = [];
  baseY: number[] = [];
  baseBrake: number[] = [];
  baseMass = 0;
  baseFinal = 1;
  baseRatios: number[] = [];
  baseBoost = 0;
  baseSpool = 0;
  baseDownforce = 0;
  /** steering pull caused by asymmetric damage */
  steerPull = 0;
  /**
   * Height of the rigid body origin above the ground.  The meshes are built
   * against the ground plane, so the renderer and the collision hull have to
   * be offset by this amount to line up with the physics.
   */
  groundOffset = 0;
  /** last control input (for HUD / snapshot) */
  lastControl: ControlInput = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    clutch: 0,
    lookYaw: 0,
    lookPitch: 0,
  };
  shiftRequest = 0;
  lastImpactTime = -10;

  // AI
  aiTarget: [number, number, number] = [0, 0, 0];
  aiRoad = -1;
  aiTimer = 0;
  /** distance from the centre line of the road the AI is following */
  aiOffset = 0;
  aiSpeed = 12;

  constructor(def: VehicleDef, soft: SoftBodyDef, id: string, player: boolean) {
    this.def = def;
    this.soft = soft;
    this.id = id;
    this.player = player;
    this.groundOffset = bodyGroundOffset(def);

    const n = soft.nodes.length;
    this.nodeCount = n;
    this.padded = Math.ceil(n / 4) * 4;
    this.restX = new Float32Array(this.padded);
    this.restY = new Float32Array(this.padded);
    this.restZ = new Float32Array(this.padded);
    this.plasticX = new Float32Array(this.padded);
    this.plasticY = new Float32Array(this.padded);
    this.plasticZ = new Float32Array(this.padded);
    this.deformX = new Float32Array(this.padded);
    this.deformY = new Float32Array(this.padded);
    this.deformZ = new Float32Array(this.padded);
    this.defVelX = new Float32Array(this.padded);
    this.defVelY = new Float32Array(this.padded);
    this.defVelZ = new Float32Array(this.padded);
    this.invMassNode = new Float32Array(this.padded);
    this.localX = new Float32Array(this.padded);
    this.localY = new Float32Array(this.padded);
    this.localZ = new Float32Array(this.padded);

    for (let i = 0; i < n; i++) {
      const node = soft.nodes[i];
      this.restX[i] = node.x;
      this.restY[i] = node.y;
      this.restZ[i] = node.z;
      this.invMassNode[i] = 1 / node.mass;
    }
    // pad nodes far away with zero mass so they never move
    for (let i = n; i < this.padded; i++) {
      this.restX[i] = 10000;
      this.restY[i] = 10000;
      this.restZ[i] = 10000;
      this.invMassNode[i] = 0;
    }

    const nb = soft.beams.length;
    this.beamCount = nb;
    this.paddedBeams = Math.ceil(nb / 4) * 4;
    this.beamRest = new Float32Array(this.paddedBeams);
    this.beamK = new Float32Array(this.paddedBeams);
    this.beamC = new Float32Array(this.paddedBeams);
    this.beamBreak = new Float32Array(this.paddedBeams);
    this.beamBroken = new Uint8Array(this.paddedBeams);
    for (let i = 0; i < nb; i++) {
      const beam = soft.beams[i];
      const a = soft.nodes[beam.a];
      const b = soft.nodes[beam.b];
      this.beamRest[i] = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 0.05;
      this.beamK[i] = beam.k;
      this.beamC[i] = beam.c;
      this.beamBreak[i] = beam.breakStrain;
    }

    // rigid body mass & inertia (box approximation)
    this.mass = def.mass;
    this.invMass = 1 / def.mass;
    const w = def.width;
    const h = def.height;
    const l = def.length;
    this.ixx = (def.mass * (h * h + w * w)) / 12;
    this.iyy = (def.mass * (l * l + w * w)) / 12;
    this.izz = (def.mass * (l * l + h * h)) / 12;
    this.invIxx = 1 / this.ixx;
    this.invIyy = 1 / this.iyy;
    this.invIzz = 1 / this.izz;

    for (const wd of def.wheels) {
      this.wheels.push({
        def: wd,
        lx: wd.x,
        ly: wd.y,
        lz: wd.z,
        omega: 0,
        rotation: 0,
        steerAngle: 0,
        compression: 0,
        lastCompression: 0,
        tractionLimit: 0,
        grounded: false,
        slipRatio: 0,
        slipAngle: 0,
        slip: 0,
        temp: 0.35,
        damage: 0,
        flat: false,
        surface: 'asphalt',
        axleY: 0,
        cx: 0,
        cy: 0,
        cz: 0,
        fx: 0,
        fy: 0,
        fz: 0,
        driveTorque: 0,
      });
    }

    for (const w of this.wheels) {
      this.baseGrip.push(w.def.grip);
      this.baseStiffness.push(w.def.stiffness);
      this.baseDamping.push(w.def.damping);
      this.baseY.push(w.def.y);
      this.baseBrake.push(w.def.brakeTorque);
    }
    this.baseMass = def.mass;
    this.baseFinal = def.gearbox.final;
    this.baseRatios = def.gearbox.ratios.slice();
    this.baseBoost = def.engine.turbo?.boost ?? 0;
    this.baseSpool = def.engine.turbo?.spool ?? 0;
    this.baseDownforce = def.downforce;

    this.fuel = 1;
    this.coolant = 1;
    this.oil = 1;
  }

  get speed() {
    return Math.hypot(this.vx, this.vy, this.vz);
  }

  /*
   * Body frame convention (shared with the renderer and the mesh builder):
   *   +X = forward (nose)   +Y = up   +Z = the right hand side
   * The quaternion rotates the body frame into the world frame.
   */
  /** Forward is the body +X axis expressed in world space. */
  get forwardX() {
    return 1 - 2 * (this.qy * this.qy + this.qz * this.qz);
  }
  get forwardY() {
    return 2 * (this.qx * this.qy + this.qw * this.qz);
  }
  get forwardZ() {
    return 2 * (this.qx * this.qz - this.qw * this.qy);
  }
  /** Right is the body +Z axis expressed in world space. */
  get rightX() {
    return 2 * (this.qx * this.qz + this.qw * this.qy);
  }
  get rightY() {
    return 2 * (this.qy * this.qz - this.qw * this.qx);
  }
  get rightZ() {
    return 1 - 2 * (this.qx * this.qx + this.qy * this.qy);
  }
  get upX() {
    return 2 * (this.qx * this.qy - this.qw * this.qz);
  }
  get upY() {
    return 1 - 2 * (this.qx * this.qx + this.qz * this.qz);
  }
  get upZ() {
    return 2 * (this.qy * this.qz + this.qw * this.qx);
  }
}

export interface SolverOptions {
  wetness?: number;
}

export class Solver {
  readonly kernel: WasmKernel;
  vehicles: Vehicle[] = [];
  props: PropBody[] = [];
  terrain: Terrain;
  world: WorkerWorld | null = null;
  colliders: WorkerCollider[] = [];
  colliderGrid = new Map<number, number[]>();
  events: ImpactEvent[] = [];
  time = 0;
  playerControl: ControlInput = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    clutch: 0,
    lookYaw: 0,
    lookPitch: 0,
  };
  quality = 2;
  private tireOut: TireOutput = {
    fx: 0,
    fy: 0,
    slipRatio: 0,
    slipAngle: 0,
    slip: 0,
    omega: 0,
    temp: 0,
    appliedBrake: 0,
    maxForce: 0,
  };

  constructor(kernel: WasmKernel) {
    this.kernel = kernel;
    this.terrain = new Terrain(1337, 4096);
  }

  setWorld(world: WorkerWorld) {
    this.world = world;
    const t = this.terrain;
    t.setSeed(world.terrainSeed);
    t.size = world.terrainSize;
    t.half = world.terrainSize / 2;
    t.oceanEdge = world.terrainFeatures.oceanEdge;
    t.oceanDepth = world.terrainFeatures.oceanDepth;
    t.mountainStart = world.terrainFeatures.mountainStart;
    t.mountainHeight = world.terrainFeatures.mountainHeight;
    t.desertStart = world.terrainFeatures.desertStart;
    t.townZones = world.terrainFeatures.townZones;
    t.roadCorridor = world.terrainFeatures.roadCorridor;
    t.roads = world.roads.map((r) => ({
      id: r.id,
      width: r.width,
      surface: r.surface,
      points: r.points.map((p) => ({ x: p[0], y: p[1], z: p[2] })),
      closed: r.closed,
    }));
    t.build();

    this.colliders = world.colliders;
    this.colliderGrid.clear();
    this.colliders.forEach((c, idx) => {
      const r = c.kind === 'cylinder' ? (c.radius ?? 1) : Math.max(c.hx ?? 1, c.hz ?? 1);
      const x0 = Math.floor((c.x - r) / 32);
      const x1 = Math.floor((c.x + r) / 32);
      const z0 = Math.floor((c.z - r) / 32);
      const z1 = Math.floor((c.z + r) / 32);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const key = x * 100003 + z;
          const arr = this.colliderGrid.get(key);
          if (arr) arr.push(idx);
          else this.colliderGrid.set(key, [idx]);
        }
      }
    });

    this.props = world.props.map((p) => ({
      id: p.id,
      kind: p.kind,
      x: p.x,
      y: p.y,
      z: p.z,
      qx: 0,
      qy: Math.sin(p.ry * 0.5),
      qz: 0,
      qw: Math.cos(p.ry * 0.5),
      vx: 0,
      vy: 0,
      vz: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      ry: p.ry,
      mass: p.mass,
      radius: p.kind === 'tree' ? 0.4 : 0.22,
      height: p.kind === 'tree' ? 6 : p.kind === 'pole' ? 5 : 0.9,
      breakable: p.breakable,
      destroyed: false,
      tilt: 0,
    }));
  }

  addVehicle(
    def: VehicleDef,
    id: string,
    player: boolean,
    position: [number, number, number],
    heading: number,
    aiRoad = -1,
  ) {
    const soft = buildSoftBody(def);
    const v = new Vehicle(def, soft, id, player);
    v.px = position[0];
    v.py = position[1];
    v.pz = position[2];
    const h = heading * 0.5;
    v.qw = Math.cos(h);
    v.qy = Math.sin(h);
    this.allocateWasm(v);
    this.settleVehicle(v);
    v.aiRoad = aiRoad;
    this.vehicles.push(v);
    return v;
  }

  /**
   * Puts a freshly spawned vehicle on the ground at its static ride height so
   * that it never starts off the ground or buried inside it.  Different
   * vehicles have very different wheel sizes, so a fixed spawn offset would
   * leave some of them hovering or sinking.
   */
  private settleVehicle(v: Vehicle) {
    if (!this.world) return;
    const w0 = v.def.wheels[0];
    if (!w0) return;
    const reach = w0.restLength + w0.radius;
    // the compression the suspension settles at under a quarter of the
    // weight of the car
    const staticComp = Math.min(
      reach * 0.5,
      (v.mass * 9.81 * 0.25) / Math.max(1, w0.stiffness),
    );
    let sum = 0;
    let count = 0;
    for (const w of v.def.wheels) {
      const mx = v.px + v.rightX * w.z + v.forwardX * w.x;
      const mz = v.pz + v.rightZ * w.z + v.forwardZ * w.x;
      const g = this.groundAt(mx, mz, v.py + reach, reach * 2 + 6);
      if (g.hit) {
        sum += g.y;
        count++;
      }
    }
    if (!count) return;
    v.py = sum / count + reach - staticComp;
  }

  removeVehicle(id: string) {
    const idx = this.vehicles.findIndex((v) => v.id === id);
    if (idx >= 0) this.vehicles.splice(idx, 1);
  }

  findVehicle(id: string) {
    return this.vehicles.find((v) => v.id === id);
  }

  private allocateWasm(v: Vehicle) {
    const k = this.kernel;
    const n = v.padded;
    const nb = v.paddedBeams;
    v.pRest = k.alloc(n * 3 * 4);
    v.pPlastic = k.alloc(n * 3 * 4);
    v.pDeform = k.alloc(n * 3 * 4);
    v.pWorld = k.alloc(n * 3 * 4);
    v.pVel = k.alloc(n * 3 * 4);
    v.pForce = k.alloc(n * 3 * 4);
    v.pInvMass = k.alloc(n * 3 * 4);
    v.pNodeForce = k.alloc(n * 3 * 4);
    v.pBeams = k.alloc(nb * 15 * 4);
    v.pBeamForce = k.alloc(nb * 4 * 4);
    v.pI1 = k.alloc(nb * 4);
    v.pI2 = k.alloc(nb * 4);

    const f = k.f32;
    const base = v.pRest >> 2;
    for (let i = 0; i < n; i++) {
      f[base + i] = v.restX[i];
      f[base + n + i] = v.restY[i];
      f[base + 2 * n + i] = v.restZ[i];
    }
    const invBase = v.pInvMass >> 2;
    for (let i = 0; i < n; i++) f[invBase + i] = v.invMassNode[i];
    const i1 = k.i32;
    const b1 = v.pI1 >> 2;
    const b2 = v.pI2 >> 2;
    for (let i = 0; i < v.soft.beams.length; i++) {
      i1[b1 + i] = v.soft.beams[i].a;
      i1[b2 + i] = v.soft.beams[i].b;
    }
    // the beam block is padded up to a multiple of four so that the SIMD
    // kernel can process it in groups of four.  The padding slots must point
    // at a valid node and carry zero stiffness, otherwise the kernel would
    // read uninitialised memory and produce enormous phantom forces.
    for (let i = v.soft.beams.length; i < nb; i++) {
      i1[b1 + i] = 0;
      i1[b2 + i] = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // main step
  // ---------------------------------------------------------------------------
  step(dt: number) {
    this.time += dt;
    this.events.length = 0;
    for (const v of this.vehicles) {
      const control = v.player ? this.playerControl : this.aiControl(v, dt);
      this.stepVehicle(v, control, dt);
    }
    this.resolveVehicleCollisions(dt);
    this.updateDetached(dt);
    this.updateProps(dt);
  }

  // ---------------------------------------------------------------------------
  // vehicle update
  // ---------------------------------------------------------------------------
  private stepVehicle(v: Vehicle, control: ControlInput, dt: number) {
    this.updateLocalPositions(v);
    this.transformNodes(v);

    // ---- steering ----------------------------------------------------------
    const steerInput = control.steer;
    const damageSteer = 1 - v.damage.steering * 0.45;
    const maxSteer = v.def.steeringMax * damageSteer;
    const speedFactor = 1 / (1 + (v.speed * v.speed) / (52 * 52));
    const targetSteer =
      (steerInput + v.steerPull) * maxSteer * (0.35 + 0.65 * speedFactor);
    for (const w of v.wheels) {
      if (w.def.steer) {
        w.steerAngle = lerp(w.steerAngle, targetSteer, clamp01(dt * 12));
      }
    }

    // ---- drivetrain --------------------------------------------------------
    this.updateDrivetrain(v, control, dt);

    // ---- suspension + tyres -------------------------------------------------
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;

    const comps = new Float32Array(4);
    for (let i = 0; i < v.wheels.length; i++) {
      const w = v.wheels[i];
      // mount point in world space
      const mountX = v.px + v.rightX * w.lz + v.upX * w.ly + v.forwardX * w.lx;
      const mountY = v.py + v.rightY * w.lz + v.upY * w.ly + v.forwardY * w.lx;
      const mountZ = v.pz + v.rightZ * w.lz + v.upZ * w.ly + v.forwardZ * w.lx;

      const rest = w.def.restLength;
      const rayLen = rest + w.def.radius + 0.05;
      const ground = this.groundAt(mountX, mountZ, mountY, rayLen);

      let compression = 0;
      let grounded = false;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      let contactY = mountY;
      const wasGrounded = w.grounded;
      if (ground.hit) {
        grounded = true;
        nx = ground.nx;
        ny = ground.ny;
        nz = ground.nz;
        contactY = ground.y;
        compression = clamp(rest + w.def.radius - (mountY - ground.y), 0, rest + 0.12);
      }
      w.grounded = grounded;
      w.surface = ground.surface;
      comps[i] = compression;

      // suspension force
      let susForce = 0;
      if (grounded) {
        // the damper only reacts to motion that is already established, so a
        // wheel that has just touched down does not get a damping spike
        const vel = wasGrounded ? (compression - w.lastCompression) / Math.max(dt, 1e-5) : 0;
        // a damper is stiffer when the wheel stretches back than when it
        // is pushed up, so the car settles instead of bouncing
        const dampCoef = vel > 0 ? w.def.damping * 0.76 : w.def.damping * 1.34;
        susForce = w.def.stiffness * compression + dampCoef * vel;
        // the spring gets stiffer towards the end of its travel and the
        // bump stop takes the rest
        const travel = rest;
        if (compression > travel * 0.68) {
          const over = (compression - travel * 0.68) / (travel * 0.32);
          susForce += w.def.stiffness * travel * 0.5 * over * over;
        }
        if (compression > travel) {
          const over = compression - travel;
          susForce += w.def.stiffness * travel * 7 * over;
        }
        susForce = clamp(susForce, 0, v.mass * 26);
        // apply along the contact normal
        fx += nx * susForce;
        fy += ny * susForce;
        fz += nz * susForce;
        const rx = mountX - v.px;
        const ry = mountY - v.py;
        const rz = mountZ - v.pz;
        tx += ry * (nz * susForce) - rz * (ny * susForce);
        ty += rz * (nx * susForce) - rx * (nz * susForce);
        tz += rx * (ny * susForce) - ry * (nx * susForce);
      }
      w.lastCompression = compression;
      w.compression = compression;
      // the renderer draws the wheel in the ground referenced mesh frame
      w.axleY = axleHeight(v.def, i, compression, v.groundOffset);

      // ---- tyre forces -----------------------------------------------------
      const cxp = mountX - nx * w.def.radius;
      const cyp = contactY;
      const czp = mountZ - nz * w.def.radius;
      w.cx = cxp;
      w.cy = cyp;
      w.cz = czp;

      const steer = w.steerAngle;
      const cosS = Math.cos(steer);
      const sinS = Math.sin(steer);
      // forward direction of the wheel
      const fwdX = v.forwardX * cosS + v.rightX * sinS;
      const fwdY = v.forwardY * cosS + v.rightY * sinS;
      const fwdZ = v.forwardZ * cosS + v.rightZ * sinS;
      const latX = -v.forwardX * sinS + v.rightX * cosS;
      const latY = -v.forwardY * sinS + v.rightY * cosS;
      const latZ = -v.forwardZ * sinS + v.rightZ * cosS;

      // contact patch velocity
      const rx2 = cxp - v.px;
      const ry2 = cyp - v.py;
      const rz2 = czp - v.pz;
      const cvx = v.vx + (v.wy * rz2 - v.wz * ry2);
      const cvy = v.vy + (v.wz * rx2 - v.wx * rz2);
      const cvz = v.vz + (v.wx * ry2 - v.wy * rx2);
      const vLong = cvx * fwdX + cvy * fwdY + cvz * fwdZ;
      const vLat = cvx * latX + cvy * latY + cvz * latZ;

      const surface = SURFACES[ground.surface] ?? SURFACES.asphalt;
      const driveTorque = w.def.drive ? w.driveTorque : 0;
      // the handbrake locks the rear wheels, so it brakes them as well
      const handbrake = control.handbrake > 0.5 && i >= 2 ? 0.9 : 0;

      const tireIn = {
        vLong,
        vLat,
        omega: w.omega,
        radius: w.def.radius * (w.flat ? 0.92 : 1),
        load: grounded ? susForce : 0,
        grip: w.def.grip,
        surfaceGrip: surface.grip,
        temp: w.temp,
        damage: w.damage,
        flat: w.flat,
        brakeTorque: w.def.brakeTorque * (control.brake * v.brakeBias + handbrake),
        driveTorque,
        inertia: Math.max(0.4, w.def.radius * w.def.radius * w.def.width * 620),
        dt,
      };
      const out = computeTire(tireIn, this.tireOut);
      w.omega = out.omega;
      w.tractionLimit = grounded ? out.maxForce : 0;
      w.rotation += w.omega * dt;
      w.slipRatio = out.slipRatio;
      w.slipAngle = out.slipAngle;
      w.slip = out.slip;
      w.temp = out.temp;

      if (grounded) {
        const tForceX = fwdX * out.fx + latX * out.fy;
        const tForceY = fwdY * out.fx + latY * out.fy;
        const tForceZ = fwdZ * out.fx + latZ * out.fy;
        fx += tForceX;
        fy += tForceY;
        fz += tForceZ;
        tx += ry2 * tForceZ - rz2 * tForceY;
        ty += rz2 * tForceX - rx2 * tForceZ;
        tz += rx2 * tForceY - ry2 * tForceX;
        // rolling resistance
        const rr = rollingResistance(surface.rolling, susForce);
        fx -= fwdX * rr;
        fz -= fwdZ * rr;
      }
    }

    // Anti-roll bars.  The bar twists with the difference in compression
    // between the two wheels of an axle and transfers load from the extended
    // wheel to the compressed one, which resists body roll.  That is a pair
    // of equal and opposite *vertical* forces, so it adds a roll moment but
    // no net force on the car.
    for (let i = 0; i < v.wheels.length; i++) {
      const w = v.wheels[i];
      // handle every axle exactly once, from its right hand wheel
      if (w.lz <= 0) continue;
      const partnerIndex = i - 1;
      if (partnerIndex < 0 || partnerIndex >= v.wheels.length) continue;
      const partner = v.wheels[partnerIndex];
      if (Math.sign(partner.lz) === Math.sign(w.lz)) continue;
      const diff = w.compression - partner.compression;
      const arb = diff * w.def.antiRoll * v.mass * 26;
      // the compressed wheel is pushed up (relative to the body), the
      // extended one is pulled down
      for (const [wheel, force] of [
        [w, arb],
        [partner, -arb],
      ] as const) {
        const rx = v.rightX * wheel.lz + v.upX * wheel.ly + v.forwardX * wheel.lx;
        const rz = v.rightZ * wheel.lz + v.upZ * wheel.ly + v.forwardZ * wheel.lx;
        fy += force;
        tx += -rz * force;
        tz += rx * force;
      }
    }

    // ---- aerodynamic forces -------------------------------------------------
    const speed = v.speed;
    if (speed > 0.5) {
      const drag = 0.5 * AIR_RHO * v.def.drag * v.def.frontalArea * speed * speed;
      const inv = 1 / speed;
      fx -= v.vx * inv * drag;
      fy -= v.vy * inv * drag;
      fz -= v.vz * inv * drag;
      const df = v.def.downforce * speed * speed;
      fx -= v.upX * df;
      fy -= v.upY * df;
      fz -= v.upZ * df;
    }

    // ---- gravity ------------------------------------------------------------
    fy += GRAVITY * v.mass;

    // ---- integrate ----------------------------------------------------------
    v.vx += fx * v.invMass * dt;
    v.vy += fy * v.invMass * dt;
    v.vz += fz * v.invMass * dt;

    // angular dynamics (body space): I*w' = T - w x (I*w)
    const tauLocal = this.rotateToLocal(v, tx, ty, tz);
    const omegaLocal = this.rotateToLocal(v, v.wx, v.wy, v.wz);
    const Iw = {
      x: omegaLocal.x * v.ixx,
      y: omegaLocal.y * v.iyy,
      z: omegaLocal.z * v.izz,
    };
    const gyroX = omegaLocal.y * Iw.z - omegaLocal.z * Iw.y;
    const gyroY = omegaLocal.z * Iw.x - omegaLocal.x * Iw.z;
    const gyroZ = omegaLocal.x * Iw.y - omegaLocal.y * Iw.x;
    const alphaLocal = {
      x: (tauLocal.x - gyroX) * v.invIxx,
      y: (tauLocal.y - gyroY) * v.invIyy,
      z: (tauLocal.z - gyroZ) * v.invIzz,
    };
    omegaLocal.x += alphaLocal.x * dt;
    omegaLocal.y += alphaLocal.y * dt;
    omegaLocal.z += alphaLocal.z * dt;
    const omegaWorld = this.rotateToWorld(v, omegaLocal.x, omegaLocal.y, omegaLocal.z);
    v.wx = omegaWorld.x;
    v.wy = omegaWorld.y;
    v.wz = omegaWorld.z;

    // damping (keeps the sim stable at low speeds)
    const linDamp = Math.exp(-0.22 * dt);
    v.vx *= linDamp;
    v.vy *= linDamp;
    v.vz *= linDamp;
    const angDamp = Math.exp(-0.5 * dt);
    v.wx *= angDamp;
    v.wy *= angDamp;
    v.wz *= angDamp;

    v.px += v.vx * dt;
    v.py += v.vy * dt;
    v.pz += v.vz * dt;

    this.integrateQuaternion(v, dt);

    // ---- world collisions ---------------------------------------------------
    this.collideWithWorld(v, dt);
    // ---- soft body ----------------------------------------------------------
    this.updateSoftBody(v, dt);
    // ---- consumables --------------------------------------------------------
    v.lastControl = control;
    this.updateSystems(v, control, dt);
  }

  // ---------------------------------------------------------------------------
  private updateLocalPositions(v: Vehicle) {
    const n = v.padded;
    for (let i = 0; i < n; i++) {
      v.localX[i] = v.restX[i] + v.plasticX[i] + v.deformX[i];
      v.localY[i] = v.restY[i] + v.plasticY[i] + v.deformY[i];
      v.localZ[i] = v.restZ[i] + v.plasticZ[i] + v.deformZ[i];
    }
    const f = this.kernel.f32;
    const pRest = v.pRest >> 2;
    const pPlastic = v.pPlastic >> 2;
    const pDeform = v.pDeform >> 2;
    const pVel = v.pVel >> 2;
    for (let i = 0; i < n; i++) {
      f[pPlastic + i] = v.plasticX[i];
      f[pPlastic + n + i] = v.plasticY[i];
      f[pPlastic + 2 * n + i] = v.plasticZ[i];
      f[pDeform + i] = v.deformX[i];
      f[pDeform + n + i] = v.deformY[i];
      f[pDeform + 2 * n + i] = v.deformZ[i];
      f[pVel + i] = v.defVelX[i];
      f[pVel + n + i] = v.defVelY[i];
      f[pVel + 2 * n + i] = v.defVelZ[i];
    }
    void pRest;
  }

  private transformNodes(v: Vehicle) {
    const n = v.padded;
    const f = this.kernel.f32;
    const pRest = v.pRest >> 2;
    // make sure rest positions are in wasm memory (they never change, but the
    // memory may have grown and moved - refresh cheaply every step)
    for (let i = 0; i < n; i++) {
      f[pRest + i] = v.restX[i];
      f[pRest + n + i] = v.restY[i];
      f[pRest + 2 * n + i] = v.restZ[i];
    }
    // the lattice is authored against the ground plane, while the rigid body
    // origin sits `groundOffset` above it, so the world transform is offset
    // along the body up axis
    const off = v.groundOffset;
    this.kernel.ex.transformNodes(
      n,
      v.pRest,
      v.pPlastic,
      v.pDeform,
      v.pWorld,
      v.qx,
      v.qy,
      v.qz,
      v.qw,
      v.px - off * v.upX,
      v.py - off * v.upY,
      v.pz - off * v.upZ,
    );
  }

  // ---------------------------------------------------------------------------
  private updateDrivetrain(v: Vehicle, control: ControlInput, dt: number) {
    const dtState = v.drivetrain;
    const def = v.def;

    // engine state
    if (!v.engineOn) {
      dtState.rpm = Math.max(0, dtState.rpm - 900 * dt);
      dtState.outputTorque = 0;
      dtState.boost = Math.max(0, dtState.boost - dt * 1.5);
      for (const w of v.wheels) w.driveTorque = 0;
      return;
    }

    // rpm from the driven wheels
    let avgOmega = 0;
    let count = 0;
    for (const w of v.wheels) {
      if (w.def.drive) {
        avgOmega += w.omega;
        count++;
      }
    }
    avgOmega = count ? avgOmega / count : 0;

    let gear = dtState.gear;
    if (def.gearbox.automatic) {
      gear = autoShift(dtState, def.gearbox, def.engine, control.throttle, v.speed, dt);
    }
    dtState.gear = gear;

    const ratio = gearRatio(def.gearbox, gear);
    let rpm = Math.abs(avgOmega * ratio * 60) / (Math.PI * 2);
    const stallRpm = def.engine.idle;
    rpm = Math.max(stallRpm, rpm);
    if (control.clutch > 0.5) rpm = Math.max(stallRpm * 0.9, rpm * (1 - control.clutch * 0.85));
    rpm = Math.min(rpm, def.engine.limit);
    dtState.rpm = lerp(dtState.rpm, rpm, clamp01(dt * 12));

    // turbo
    let boost = dtState.boost;
    if (def.engine.turbo) {
      const t = def.engine.turbo;
      const spool = clamp01((dtState.rpm - t.threshold * 0.45) / (t.threshold * 0.55));
      const target = t.boost * spool * clamp01(control.throttle * 1.2) * (1 - v.damage.engine * 0.7);
      boost = lerp(boost, target, clamp01(dt * 3.2));
    } else {
      boost = 0;
    }
    dtState.boost = boost;

    // engine torque
    const damageFactor = clamp(1 - v.damage.engine * 0.72, 0.05, 1);
    const heatFactor = clamp(1 - Math.max(0, v.temperature - 0.72) * 1.6, 0.25, 1);
    const curve = sampleTorqueCurve(def.engine, dtState.rpm);
    let torque = curve * def.engine.torque * damageFactor * heatFactor;
    torque *= 1 + boost * 0.85;
    // misfire: rough running when the engine is badly damaged
    if (v.damage.engine > 0.45 && Math.random() < v.damage.engine * 0.08) {
      torque *= 0.25 + Math.random() * 0.5;
    }

    // traction control
    let throttle = control.throttle;
    if (this.tractionControl) {
      let maxSlip = 0;
      for (const w of v.wheels) if (w.def.drive) maxSlip = Math.max(maxSlip, Math.abs(w.slipRatio));
      if (maxSlip > 0.18) throttle *= clamp(1 - (maxSlip - 0.18) * 2.4, 0.15, 1);
    }

    // Engine braking (overrun drag): a closed throttle lets the engine drag
    // the drivetrain back, which is what slows the car down on a lift.  The
    // drag is a torque at the crankshaft, so it has to be transmitted through
    // the gearbox like any other engine torque - otherwise lifting off would
    // do nothing at all.
    const overrun =
      (1 - throttle) * clamp01((dtState.rpm - def.engine.idle) / 1400) * damageFactor;
    const dragMagnitude = overrun * def.engine.torque * 0.17;
    // The drag always opposes the rotation of the engine, so its sign is
    // taken from the direction the crank is turning.
    const crankDir = Math.sign(avgOmega * ratio) || 1;
    const engineDrag = -crankDir * dragMagnitude;

    // Net crank torque: the combustion torque of the throttle minus the
    // overrun drag of a closed throttle.
    const crankTorque = torque * throttle + engineDrag;
    dtState.engineTorque = crankTorque;
    dtState.outputTorque = crankTorque * ratio * 0.92;

    // split torque between the axles
    const driveTorque = crankTorque * ratio * 0.92;
    const split = axleSplit(def.drive, driveTorque);

    const front = v.wheels[0];
    const front2 = v.wheels[1];
    const rear = v.wheels[2];
    const rear2 = v.wheels[3];

    const frontDrive = def.drive === 'fwd' ? split.front : 0;
    const rearDrive = def.drive === 'rwd' ? split.rear : 0;
    const awdFront = def.drive === 'awd' ? split.front : 0;
    const awdRear = def.drive === 'awd' ? split.rear : 0;

    const lock = this.diffLock;

    // A differential cannot transmit more torque than the tyres can take.
    // An open differential passes the same torque to both wheels, so it is
    // limited by the wheel with the least grip; a limited slip or locked
    // differential ties the wheels together and can use the grip of both.
    const axleTorqueCap = (a: WheelRuntime, b: WheelRuntime, radius: number) => {
      const tractionA = a.tractionLimit;
      const tractionB = b.tractionLimit;
      const groundedA = tractionA > 0;
      const groundedB = tractionB > 0;
      // nothing on the ground: the wheels are free to spin up
      if (!groundedA && !groundedB) return Infinity;
      let cap: number;
      if (groundedA && groundedB) {
        cap =
          def.diff === 'open'
            ? // an open differential sends the same torque to both wheels, so
              // it can only use the grip of the least grippy one - twice,
              // because both wheels end up driving
              2 * radius * Math.min(tractionA, tractionB)
            : // a locked differential ties the wheels together and can use
              // the grip of both
              radius * (tractionA + tractionB);
      } else if (def.diff === 'open') {
        // one wheel in the air: the open differential lets the other spin
        cap = radius * (groundedA ? tractionA : tractionB);
      } else {
        // a locked differential cannot spin one wheel up, so there is no
        // drive at all
        cap = 0;
      }
      // leave a little headroom so the tyres work just below their peak
      return cap * 0.85;
    };

    const frontTorque = Math.min(
      awdFront + frontDrive,
      axleTorqueCap(front, front2, front.def.radius),
    );
    const rearTorque = Math.min(
      awdRear + rearDrive,
      axleTorqueCap(rear, rear2, rear.def.radius),
    );

    const [fl, fr] = differentialSplit(
      def.diff,
      front.omega,
      front2.omega,
      frontTorque,
      lock,
      1.4,
    );
    const [rl, rr] = differentialSplit(
      def.diff,
      rear.omega,
      rear2.omega,
      rearTorque,
      lock,
      1.6,
    );
    front.driveTorque = fl;
    front2.driveTorque = fr;
    rear.driveTorque = rl;
    rear2.driveTorque = rr;

    // handbrake locks the rear wheels
    if (control.handbrake > 0.5) {
      rear.driveTorque = 0;
      rear2.driveTorque = 0;
    }
  }

  tractionControl = true;
  stabilityControl = true;
  absEnabled = true;
  diffLock = 0.5;
  brakeBias = 0.62;

  // ---------------------------------------------------------------------------
  private updateSystems(v: Vehicle, control: ControlInput, dt: number) {
    // fuel
    const burn = (0.0009 + control.throttle * 0.0026 + Math.abs(v.drivetrain.rpm / 6000) * 0.0012) * dt;
    const leak = v.damage.fuelTank * 0.004 * dt;
    v.fuel = Math.max(0, v.fuel - burn - leak);
    if (v.fuel <= 0 && v.engineOn) {
      v.engineOn = false;
      this.events.push({
        kind: 'engine',
        vehicleId: v.id,
        position: [v.px, v.py, v.pz],
        normal: [0, 1, 0],
        energy: 0,
        speed: 0,
      });
    }

    // coolant / temperature
    const cooling = (1 - v.damage.radiator * 0.85) * (0.02 + Math.abs(v.drivetrain.rpm) / 9000);
    const heatIn = 0.006 + control.throttle * 0.02;
    v.temperature = clamp(v.temperature + (heatIn - cooling * (v.temperature + 0.2)) * dt, 0, 1.3);
    v.coolant = clamp(v.coolant - v.damage.radiator * 0.0012 * dt, 0, 1);

    // oil
    const oilBurn = v.damage.engine * 0.0035 * dt;
    v.oil = Math.max(0, v.oil - oilBurn);
    if (v.oil < 0.12) {
      v.damage.engine = Math.min(1, v.damage.engine + dt * 0.012);
    }

    // progressive wear from a damaged engine / gearbox
    if (v.damage.engine > 0.7) {
      v.damage.transmission = Math.min(1, v.damage.transmission + dt * 0.004 * v.damage.engine);
    }

    // wheels wear and can go flat
    for (const w of v.wheels) {
      const wear = w.slip * dt * 0.004;
      w.damage = Math.min(1, w.damage + wear);
      if (w.damage > 0.82) w.flat = true;
      if (v.damage.suspension > 0.5 && Math.random() < dt * 0.05) {
        w.steerAngle += (Math.random() - 0.5) * 0.06 * v.damage.suspension;
      }
    }

    // steering pull from asymmetric damage (a bent wheel or a crushed side)
    const pull = (v.damage.right - v.damage.left) * 0.06 + (v.damage.suspension - 0.5) * 0.02;
    v.steerPull = lerp(v.steerPull, pull, clamp01(dt * 4));
  }

  // ---------------------------------------------------------------------------
  // soft body simulation
  // ---------------------------------------------------------------------------
  /**
   * Fills the 15 plane SoA beam block used by the WASM kernel.
   *
   * The node positions and velocities are read straight out of the WASM
   * memory rather than from the JavaScript mirror: inside the sub step loop
   * the kernel has already advanced the velocities, and a one frame stale
   * velocity in the damping term pumps energy into the lattice.
   */
  private fillBeamBlock(
    v: Vehicle,
    f: Float32Array,
    pBeam: number,
    nb4: number,
    pVel: number,
    n: number,
  ) {
    const beams = v.soft.beams;
    for (let i = 0; i < nb4; i++) {
      if (i >= beams.length) {
        // padding beam: zero stiffness and zero length so it contributes
        // nothing but still keeps the SIMD lanes well defined
        f[pBeam + i] = 0;
        f[pBeam + nb4 + i] = 0;
        f[pBeam + 2 * nb4 + i] = 0;
        f[pBeam + 3 * nb4 + i] = 0;
        f[pBeam + 4 * nb4 + i] = 0;
        f[pBeam + 5 * nb4 + i] = 0;
        f[pBeam + 6 * nb4 + i] = 0;
        f[pBeam + 7 * nb4 + i] = 0;
        f[pBeam + 8 * nb4 + i] = 0;
        f[pBeam + 9 * nb4 + i] = 0;
        f[pBeam + 10 * nb4 + i] = 0;
        f[pBeam + 11 * nb4 + i] = 0;
        f[pBeam + 12 * nb4 + i] = 0;
        f[pBeam + 13 * nb4 + i] = 0;
        f[pBeam + 14 * nb4 + i] = 0;
        continue;
      }
      const beam = beams[i];
      const a = beam.a;
      const b = beam.b;
      f[pBeam + i] = v.localX[a];
      f[pBeam + nb4 + i] = v.localY[a];
      f[pBeam + 2 * nb4 + i] = v.localZ[a];
      f[pBeam + 3 * nb4 + i] = v.localX[b];
      f[pBeam + 4 * nb4 + i] = v.localY[b];
      f[pBeam + 5 * nb4 + i] = v.localZ[b];
      f[pBeam + 6 * nb4 + i] = f[pVel + a];
      f[pBeam + 7 * nb4 + i] = f[pVel + n + a];
      f[pBeam + 8 * nb4 + i] = f[pVel + 2 * n + a];
      f[pBeam + 9 * nb4 + i] = f[pVel + b];
      f[pBeam + 10 * nb4 + i] = f[pVel + n + b];
      f[pBeam + 11 * nb4 + i] = f[pVel + 2 * n + b];
      f[pBeam + 12 * nb4 + i] = v.beamRest[i];
      f[pBeam + 13 * nb4 + i] = v.beamK[i];
      f[pBeam + 14 * nb4 + i] = v.beamC[i];
    }
  }

  private updateSoftBody(v: Vehicle, dt: number) {
    const n = v.padded;
    const nb = v.paddedBeams;
    const f = this.kernel.f32;
    const pBeam = v.pBeams >> 2;
    const nb4 = nb;

    // The spring/damper lattice is integrated with sub steps: the explicit
    // scheme needs a much smaller time step than the rigid body to stay
    // stable with the stiff body beams.
    const SUB_STEPS = 2;
    const subDt = dt / SUB_STEPS;
    const pForce = v.pForce >> 2;
    const pDeform = v.pDeform >> 2;
    const pVel = v.pVel >> 2;

    for (let sub = 0; sub < SUB_STEPS; sub++) {
      // refresh the deformed node positions for the beam solver
      for (let i = 0; i < n; i++) {
        v.localX[i] = v.restX[i] + v.plasticX[i] + f[pDeform + i];
        v.localY[i] = v.restY[i] + v.plasticY[i] + f[pDeform + n + i];
        v.localZ[i] = v.restZ[i] + v.plasticZ[i] + f[pDeform + 2 * n + i];
      }
      this.fillBeamBlock(v, f, pBeam, nb4, pVel, n);

      this.kernel.ex.beamForces(nb, v.pBeams, v.pBeamForce);
      // zero the node force accumulator
      for (let i = 0; i < n * 3; i++) f[pForce + i] = 0;
      this.kernel.ex.accumulateForces(nb, v.pI1, v.pI2, v.pBeamForce, v.pForce, n);

      // integrate the elastic deformation
      this.kernel.ex.integrateDeform(n, v.pDeform, v.pVel, v.pForce, v.pInvMass, subDt, 0.94);
    }

    // read back deformation
    for (let i = 0; i < n; i++) {
      v.deformX[i] = f[pDeform + i];
      v.deformY[i] = f[pDeform + n + i];
      v.deformZ[i] = f[pDeform + 2 * n + i];
      v.defVelX[i] = f[pVel + i];
      v.defVelY[i] = f[pVel + n + i];
      v.defVelZ[i] = f[pVel + 2 * n + i];
      v.localX[i] = v.restX[i] + v.plasticX[i] + v.deformX[i];
      v.localY[i] = v.restY[i] + v.plasticY[i] + v.deformY[i];
      v.localZ[i] = v.restZ[i] + v.plasticZ[i] + v.deformZ[i];
    }

    // plastic yielding + beam breaking
    this.updatePlastic(v, dt);
  }

  private updatePlastic(v: Vehicle, dt: number) {
    const beams = v.soft.beams;
    for (let i = 0; i < beams.length; i++) {
      if (v.beamBroken[i]) continue;
      const beam = beams[i];
      const a = beam.a;
      const b = beam.b;
      const dx = v.localX[b] - v.localX[a];
      const dy = v.localY[b] - v.localY[a];
      const dz = v.localZ[b] - v.localZ[a];
      const len = Math.hypot(dx, dy, dz);
      const rest = v.beamRest[i];
      const strain = (len - rest) / Math.max(0.02, rest);
      const limit = beam.breakStrain;
      if (Math.abs(strain) > limit) {
        // yield: the beam permanently changes length
        const excess = (Math.abs(strain) - limit) * Math.sign(strain);
        const newRest = rest + excess * rest * 0.55;
        v.beamRest[i] = newRest;
        // distribute the plastic change onto the nodes
        const w = 0.5;
        const inv = 1 / Math.max(0.05, len);
        const ox = dx * inv * excess * rest * 0.5 * w;
        const oy = dy * inv * excess * rest * 0.5 * w;
        const oz = dz * inv * excess * rest * 0.5 * w;
        v.plasticX[a] += ox;
        v.plasticY[a] += oy;
        v.plasticZ[a] += oz;
        v.plasticX[b] -= ox;
        v.plasticY[b] -= oy;
        v.plasticZ[b] -= oz;
        if (Math.abs(strain) > limit * 2.4) {
          v.beamBroken[i] = 1;
          if (beam.detaches) this.detachPart(v, beam.detaches);
        }
      }
    }
    void dt;
  }

  // ---------------------------------------------------------------------------
  // damage
  // ---------------------------------------------------------------------------
  /**
   * Applies the damage of a single impact.
   *
   * `localPoint` is the contact point in the soft body frame and
   * `worldNormal` is the world space direction the impact pushes the body in
   * (the direction the contact normal points away from the surface).  The
   * normal is only rotated into the body frame once, inside `dentBody`.
   */
  private applyImpact(
    v: Vehicle,
    localPoint: { x: number; y: number; z: number },
    worldNormal: { x: number; y: number; z: number },
    energy: number,
    speed: number,
    otherId?: string,
  ) {
    if (energy < 900) return;
    const def = v.def;
    const halfL = def.length * 0.5;
    const halfW = def.width * 0.5;
    const severity = impactSeverity(energy);
    const lx = localPoint.x;
    const ly = localPoint.y;
    const lz = localPoint.z;

    const add = (target: 'engine' | 'radiator' | 'front' | 'rear' | 'left' | 'right' | 'roof' | 'fuelTank' | 'exhaust' | 'lights' | 'windows' | 'suspension' | 'brakes' | 'steering' | 'transmission' | 'chassis', amount: number) => {
      v.damage[target] = clamp01(v.damage[target] + amount);
    };

    const frontness = lx / halfL;
    const sideness = lz / halfW;

    if (frontness > 0.35) {
      const f = severity * (0.35 + frontness * 0.65);
      add('front', f * 0.8);
      add('chassis', f * 0.4);
      if (frontness > 0.62) {
        add('engine', f * 0.75);
        add('radiator', f * 0.65);
        add('lights', f * 0.8);
        v.partDamage.bumperF = clamp01((v.partDamage.bumperF ?? 0) + f);
        v.partDamage.hood = clamp01((v.partDamage.hood ?? 0) + f * 0.8);
      } else {
        v.partDamage.hood = clamp01((v.partDamage.hood ?? 0) + f * 0.5);
        v.partDamage.fenderL = clamp01((v.partDamage.fenderL ?? 0) + f * 0.4);
        v.partDamage.fenderR = clamp01((v.partDamage.fenderR ?? 0) + f * 0.4);
      }
    } else if (frontness < -0.35) {
      const f = severity * (0.35 - frontness * 0.65);
      add('rear', f * 0.8);
      add('chassis', f * 0.35);
      add('fuelTank', f * 0.6);
      add('exhaust', f * 0.5);
      v.partDamage.bumperR = clamp01((v.partDamage.bumperR ?? 0) + f);
      v.partDamage.trunk = clamp01((v.partDamage.trunk ?? 0) + f * 0.7);
    }

    if (Math.abs(sideness) > 0.45) {
      const f = severity * Math.abs(sideness);
      if (sideness > 0) {
        add('right', f * 0.85);
        v.partDamage.doorR = clamp01((v.partDamage.doorR ?? 0) + f);
        v.partDamage.quarterR = clamp01((v.partDamage.quarterR ?? 0) + f * 0.6);
      } else {
        add('left', f * 0.85);
        v.partDamage.doorL = clamp01((v.partDamage.doorL ?? 0) + f);
        v.partDamage.quarterL = clamp01((v.partDamage.quarterL ?? 0) + f * 0.6);
      }
      // low side impacts damage the suspension / wheels
      if (ly < def.height * 0.35) {
        add('suspension', f * 0.7);
        add('brakes', f * 0.35);
        const wheelIndex = sideness > 0 ? (frontness > 0 ? 1 : 3) : frontness > 0 ? 0 : 2;
        const w = v.wheels[wheelIndex];
        w.damage = clamp01(w.damage + f * 0.8);
        if (w.damage > 0.85) w.flat = true;
      }
    }

    if (ly > def.height * 0.62) {
      add('roof', severity * 0.8);
      add('windows', severity * 0.9);
    } else if (ly > def.height * 0.45) {
      add('windows', severity * 0.45);
    }

    // deform the body: push the nodes inwards around the impact.  A hard
    // hit folds the panel over, a light one only leaves a dent.
    const dentDepth = Math.min(0.62, severity * 0.52 + Math.min(0.16, energy / 700000));
    this.dentBody(v, localPoint, worldNormal, dentDepth);

    // the panel that was hit takes the damage, and a panel that is wrecked
    // comes off the car
    const panel = this.panelAt(v, localPoint);
    if (panel) {
      const worn = clamp01((v.panelDamage[panel] ?? 0) + severity);
      v.panelDamage[panel] = worn;
      if (worn >= PANEL_DETACH_DAMAGE) this.detachPart(v, panel);
    }

    // the event carries world space data, so the contact point has to be
    // transformed back out of the soft body frame
    const worldPoint = this.localToWorld(v, localPoint.x, localPoint.y, localPoint.z);
    this.events.push({
      kind: 'impact',
      vehicleId: v.id,
      position: [worldPoint.x, worldPoint.y, worldPoint.z],
      normal: [worldNormal.x, worldNormal.y, worldNormal.z],
      energy,
      speed,
      otherId,
    });
    v.lastImpactTime = this.time;
  }

  private dentBody(
    v: Vehicle,
    localPoint: { x: number; y: number; z: number },
    worldNormal: { x: number; y: number; z: number },
    depth: number,
  ) {
    // convert the world normal into body space
    const nLocal = this.rotateToLocal(v, worldNormal.x, worldNormal.y, worldNormal.z);
    const len = Math.hypot(nLocal.x, nLocal.y, nLocal.z) || 1;
    nLocal.x /= len;
    nLocal.y /= len;
    nLocal.z /= len;
    // A real crumple has two parts: a sharp dent where the car hit
    // something and a wider, softer one that caves the whole panel in.
    const radius = 0.5 + depth * 1.3;
    const crumpleRadius = radius + 1.15;
    const nodes = v.soft.nodes;
    let touched = false;
    for (let i = 0; i < v.nodeCount; i++) {
      const n = nodes[i];
      const dx = n.x - localPoint.x;
      const dy = n.y - localPoint.y;
      const dz = n.z - localPoint.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > crumpleRadius) continue;
      // the dent itself
      let falloff = 0;
      if (d <= radius) {
        const w = 1 - d / radius;
        falloff = w * w;
      }
      // the panel around it caves in as well, but much less
      let crumple = 0;
      if (d > radius) {
        const w = 1 - (d - radius) / (crumpleRadius - radius);
        crumple = w * w * 0.34;
      }
      const amount = depth * (falloff + crumple);
      if (amount < 1e-4) continue;
      v.plasticX[i] += nLocal.x * amount;
      v.plasticY[i] += nLocal.y * amount;
      v.plasticZ[i] += nLocal.z * amount;
      // a little elastic jiggle, so the panel shakes after the hit
      v.defVelX[i] += nLocal.x * depth * 3.4 * falloff;
      v.defVelY[i] += nLocal.y * depth * 3.4 * falloff;
      v.defVelZ[i] += nLocal.z * depth * 3.4 * falloff;
      touched = true;
    }
    if (touched) this.updateBeamRest(v);
  }

  private updateBeamRest(v: Vehicle) {
    const beams = v.soft.beams;
    for (let i = 0; i < beams.length; i++) {
      if (v.beamBroken[i]) continue;
      const beam = beams[i];
      const a = beam.a;
      const b = beam.b;
      const ax = v.restX[a] + v.plasticX[a];
      const ay = v.restY[a] + v.plasticY[a];
      const az = v.restZ[a] + v.plasticZ[a];
      const bx = v.restX[b] + v.plasticX[b];
      const by = v.restY[b] + v.plasticY[b];
      const bz = v.restZ[b] + v.plasticZ[b];
      v.beamRest[i] = Math.max(0.02, Math.hypot(bx - ax, by - ay, bz - az));
    }
  }

  /**
   * The panel of the body a point belongs to.
   *
   * The lattice knows which panel every node belongs to, so the panel of a
   * contact is the one with the closest node.  Only the panels that can tear
   * off are of interest here.
   */
  private panelAt(v: Vehicle, local: { x: number; y: number; z: number }): string | undefined {
    let best: string | undefined;
    let bestDist = Infinity;
    for (const id of Object.keys(v.soft.parts)) {
      const group = v.soft.parts[id];
      if (!group.detachable) continue;
      for (const i of group.nodes) {
        const dx = v.localX[i] - local.x;
        const dy = v.localY[i] - local.y;
        const dz = v.localZ[i] - local.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bestDist) {
          bestDist = d;
          best = id;
        }
      }
    }
    // the contact has to be on the panel, not somewhere near it
    return bestDist < 1.6 * 1.6 ? best : undefined;
  }

  detachPart(v: Vehicle, partId: string) {
    const group = v.soft.parts[partId];
    if (!group || !group.detachable) return;
    if (v.detached.some((d) => d.part === partId)) return;

    // world position of the part centroid.  The lattice is ground
    // referenced, so the body offset has to be subtracted along the body up
    // axis before the coordinates are rotated into world space.
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const i of group.nodes) {
      cx += v.restX[i] + v.plasticX[i];
      cy += v.restY[i] + v.plasticY[i];
      cz += v.restZ[i] + v.plasticZ[i];
    }
    const n = Math.max(1, group.nodes.length);
    cx /= n;
    cy /= n;
    cz /= n;
    const off = v.groundOffset;
    const wx = v.px + v.rightX * cz + v.upX * (cy - off) + v.forwardX * cx;
    const wy = v.py + v.rightY * cz + v.upY * (cy - off) + v.forwardY * cx;
    const wz = v.pz + v.rightZ * cz + v.upZ * (cy - off) + v.forwardZ * cx;

    // remove every beam touching this part
    const beams = v.soft.beams;
    const member = new Set(group.nodes);
    for (let i = 0; i < beams.length; i++) {
      const beam = beams[i];
      if (member.has(beam.a) || member.has(beam.b)) {
        v.beamBroken[i] = 1;
      }
    }

    const part: DetachedBody = {
      part: partId,
      px: wx,
      py: wy,
      pz: wz,
      qx: v.qx,
      qy: v.qy,
      qz: v.qz,
      qw: v.qw,
      vx: v.vx,
      vy: v.vy + 1.5,
      vz: v.vz,
      wx: v.wx + (Math.random() - 0.5) * 3,
      wy: v.wy + (Math.random() - 0.5) * 3,
      wz: v.wz + (Math.random() - 0.5) * 3,
      mass: Math.max(4, group.nodes.length * 2.4),
      radius: 0.45,
      rest: false,
    };
    v.detached.push(part);
    this.events.push({
      kind: 'detach',
      vehicleId: v.id,
      position: [wx, wy, wz],
      normal: [0, 1, 0],
      energy: 0,
      speed: v.speed,
      part: partId,
    });
  }

  // ---------------------------------------------------------------------------
  // collisions
  // ---------------------------------------------------------------------------
  private collideWithWorld(v: Vehicle, dt: number) {
    const hull = v.soft.hull;
    const f = this.kernel.f32;
    const pWorld = v.pWorld >> 2;
    const n = v.padded;
    const radius = 0.1;

    for (let h = 0; h < hull.length; h++) {
      const nodeIndex = hull[h];
      const wx = f[pWorld + nodeIndex];
      const wy = f[pWorld + n + nodeIndex];
      const wz = f[pWorld + 2 * n + nodeIndex];
      if (!Number.isFinite(wx)) continue;

      // terrain
      const groundY = this.terrain.heightAt(wx, wz);
      if (wy - radius < groundY) {
        const pen = groundY - (wy - radius);
        const nrm = this.terrain.normalAt(wx, wz, { x: 0, y: 1, z: 0 });
        this.applyContact(v, wx, wy, wz, nrm.x, nrm.y, nrm.z, pen, 0.25, dt);
      }

      // static colliders
      const near = this.collidersNear(wx, wz);
      for (const ci of near) {
        const c = this.colliders[ci];
        const res = this.colliderContact(c, wx, wy, wz, radius);
        if (res) {
          this.applyContact(v, wx, wy, wz, res.nx, res.ny, res.nz, res.pen, res.restitution, dt);
        }
      }
    }
  }

  private collidersNear(x: number, z: number): number[] {
    const key = Math.floor(x / 32) * 100003 + Math.floor(z / 32);
    return this.colliderGrid.get(key) ?? [];
  }

  private colliderContact(
    c: WorkerCollider,
    wx: number,
    wy: number,
    wz: number,
    radius: number,
  ): { nx: number; ny: number; nz: number; pen: number; restitution: number } | null {
    if (c.kind === 'cylinder') {
      const dx = wx - c.x;
      const dz = wz - c.z;
      const dist = Math.hypot(dx, dz);
      const r = (c.radius ?? 1) + radius;
      if (dist >= r) return null;
      const top = c.y + (c.height ?? 2) * 0.5;
      const bottom = c.y - (c.height ?? 2) * 0.5;
      if (wy > top || wy < bottom - radius) return null;
      const nx = dist > 1e-4 ? dx / dist : 1;
      const nz = dist > 1e-4 ? dz / dist : 0;
      const pen = r - dist;
      return { nx, ny: 0.05, nz, pen, restitution: c.restitution ?? 0.15 };
    }
    // box / ramp
    // The renderer places colliders with THREE.js `rotation.y = ry`, i.e.
    // world = R_y(ry) * local.  The inverse (world -> local) is therefore
    // R_y(-ry) applied to the world delta, which expands to the expressions
    // below.
    const ry = c.ry ?? 0;
    const cos = Math.cos(ry);
    const sin = Math.sin(ry);
    const dx = wx - c.x;
    const dz = wz - c.z;
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    const ly = wy - c.y;
    const hx = (c.hx ?? 1) + radius;
    const hy = (c.hy ?? 1) + radius;
    const hz = (c.hz ?? 1) + radius;
    if (Math.abs(lx) > hx || Math.abs(lz) > hz || Math.abs(ly) > hy) return null;
    // penetration depths
    const px = hx - Math.abs(lx);
    const py = hy - Math.abs(ly);
    const pz = hz - Math.abs(lz);
    let nlx = 0;
    let nly = 0;
    let nlz = 0;
    let pen = 0;
    if (px <= py && px <= pz) {
      nlx = lx >= 0 ? 1 : -1;
      pen = px;
    } else if (pz <= py) {
      nlz = lz >= 0 ? 1 : -1;
      pen = pz;
    } else {
      nly = ly >= 0 ? 1 : -1;
      pen = py;
    }
    const cw = Math.cos(ry);
    const sw = Math.sin(ry);
    // local -> world is R_y(ry), the same rotation the renderer applies, so
    // the contact normal points out of the collider the way the visible box
    // faces.  Using R_y(-ry) here would mirror the normal of every rotated
    // collider and push the car the wrong way.
    return {
      nx: nlx * cw + nlz * sw,
      ny: nly,
      nz: -nlx * sw + nlz * cw,
      pen,
      restitution: c.restitution ?? 0.12,
    };
  }

  private applyContact(
    v: Vehicle,
    wx: number,
    wy: number,
    wz: number,
    nx: number,
    ny: number,
    nz: number,
    penetration: number,
    restitution: number,
    dt: number,
  ) {
    const rx = wx - v.px;
    const ry = wy - v.py;
    const rz = wz - v.pz;
    const cvx = v.vx + (v.wy * rz - v.wz * ry);
    const cvy = v.vy + (v.wz * rx - v.wx * rz);
    const cvz = v.vz + (v.wx * ry - v.wy * rx);
    const vn = cvx * nx + cvy * ny + cvz * nz;
    if (vn > 0.2 && penetration < 0.05) return;

    // effective mass along the normal
    const rn = this.crossWithInertia(v, rx, ry, rz, nx, ny, nz);
    const invMassN = v.invMass + rn;
    const j = vn < 0 ? (-(1 + restitution) * vn) / Math.max(1e-6, invMassN) : 0;

    if (j > 0) {
      v.vx += nx * j * v.invMass;
      v.vy += ny * j * v.invMass;
      v.vz += nz * j * v.invMass;
      const aw = this.angularImpulse(v, rx, ry, rz, nx * j, ny * j, nz * j);
      v.wx += aw.x;
      v.wy += aw.y;
      v.wz += aw.z;

      // friction
      const tx = cvx - nx * vn;
      const ty = cvy - ny * vn;
      const tz = cvz - nz * vn;
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 0.01) {
        const mu = 0.55;
        const tnx = tx / tLen;
        const tny = ty / tLen;
        const tnz = tz / tLen;
        // tangential effective mass so the friction impulse cannot blow up
        const rt = this.crossWithInertia(v, rx, ry, rz, tnx, tny, tnz);
        const invMassT = v.invMass + rt;
        const jt = Math.min(j * mu, tLen / Math.max(1e-6, invMassT));
        v.vx -= tnx * jt * v.invMass;
        v.vy -= tny * jt * v.invMass;
        v.vz -= tnz * jt * v.invMass;
        const awt = this.angularImpulse(v, rx, ry, rz, -tnx * jt, -tny * jt, -tnz * jt);
        v.wx += awt.x;
        v.wy += awt.y;
        v.wz += awt.z;
      }
    }

    // positional correction
    const corr = Math.min(penetration, 0.4) * 0.55;
    v.px += nx * corr;
    v.py += ny * corr;
    v.pz += nz * corr;

    // damage
    if (j > 220) {
      const local = this.worldToLocal(v, wx, wy, wz);
      const energy = 0.5 * v.mass * vn * vn;
      // the normal is handed over in world space; `applyImpact` rotates it
      // into the body frame exactly once
      this.applyImpact(v, local, { x: nx, y: ny, z: nz }, energy, Math.abs(vn));
    }
    void dt;
  }

  private resolveVehicleCollisions(dt: number) {
    const list = this.vehicles;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const dx = b.px - a.px;
        const dz = b.pz - a.pz;
        const dy = b.py - a.py;
        if (dx * dx + dz * dz > 64 || Math.abs(dy) > 6) continue;
        this.vehiclePair(a, b, dt);
      }
    }
  }

  private vehiclePair(a: Vehicle, b: Vehicle, dt: number) {
    const fa = this.kernel.f32;
    const fb = this.kernel.f32;
    const pa = a.pWorld >> 2;
    const pb = b.pWorld >> 2;
    const na = a.padded;
    const nb = b.padded;
    const radius = 0.12;
    const hull = a.soft.hull;

    for (let h = 0; h < hull.length; h++) {
      const idx = hull[h];
      const ax = fa[pa + idx];
      const ay = fa[pa + na + idx];
      const az = fa[pa + 2 * na + idx];
      if (!Number.isFinite(ax)) continue;
      for (let h2 = 0; h2 < b.soft.hull.length; h2++) {
        const idx2 = b.soft.hull[h2];
        const bx = fb[pb + idx2];
        const by = fb[pb + nb + idx2];
        const bz = fb[pb + 2 * nb + idx2];
        if (!Number.isFinite(bx)) continue;
        let dx = bx - ax;
        let dy = by - ay;
        let dz = bz - az;
        const dist = Math.hypot(dx, dy, dz);
        const minDist = radius * 2;
        if (dist > minDist || dist < 1e-6) continue;
        dx /= dist;
        dy /= dist;
        dz /= dist;
        const pen = minDist - dist;
        this.resolvePairContact(a, b, ax, ay, az, dx, dy, dz, pen, dt);
      }
    }
  }

  private resolvePairContact(
    a: Vehicle,
    b: Vehicle,
    wx: number,
    wy: number,
    wz: number,
    nx: number,
    ny: number,
    nz: number,
    penetration: number,
    dt: number,
  ) {
    const rax = wx - a.px;
    const ray = wy - a.py;
    const raz = wz - a.pz;
    const rbx = wx - b.px;
    const rby = wy - b.py;
    const rbz = wz - b.pz;

    const vax = a.vx + (a.wy * raz - a.wz * ray);
    const vay = a.vy + (a.wz * rax - a.wx * raz);
    const vaz = a.vz + (a.wx * ray - a.wy * rax);
    const vbx = b.vx + (b.wy * rbz - b.wz * rby);
    const vby = b.vy + (b.wz * rbx - b.wx * rbz);
    const vbz = b.vz + (b.wx * rby - b.wy * rbx);
    const rvx = vbx - vax;
    const rvy = vby - vay;
    const rvz = vbz - vaz;
    const vn = rvx * nx + rvy * ny + rvz * nz;

    const rna = this.crossWithInertia(a, rax, ray, raz, nx, ny, nz);
    const rnb = this.crossWithInertia(b, rbx, rby, rbz, nx, ny, nz);
    const invMassN = a.invMass + b.invMass + rna + rnb;
    const restitution = 0.12;
    const j = vn < 0 ? (-(1 + restitution) * vn) / Math.max(1e-6, invMassN) : 0;

    if (j > 0) {
      a.vx -= nx * j * a.invMass;
      a.vy -= ny * j * a.invMass;
      a.vz -= nz * j * a.invMass;
      b.vx += nx * j * b.invMass;
      b.vy += ny * j * b.invMass;
      b.vz += nz * j * b.invMass;

      const awa = this.angularImpulse(a, rax, ray, raz, -nx * j, -ny * j, -nz * j);
      a.wx += awa.x;
      a.wy += awa.y;
      a.wz += awa.z;
      const awb = this.angularImpulse(b, rbx, rby, rbz, nx * j, ny * j, nz * j);
      b.wx += awb.x;
      b.wy += awb.y;
      b.wz += awb.z;

      // damage both vehicles
      if (j > 260) {
        const la = this.worldToLocal(a, wx, wy, wz);
        const lb = this.worldToLocal(b, wx, wy, wz);
        // `n` points from a towards b, so a is pushed along -n and b along
        // +n.  The damage normal is the direction the struck surface pushes
        // the body in, which is exactly the direction of the impulse.
        const na = { x: -nx, y: -ny, z: -nz };
        const nb = { x: nx, y: ny, z: nz };
        const ea = 0.5 * b.mass * vn * vn;
        const eb = 0.5 * a.mass * vn * vn;
        this.applyImpact(a, la, na, ea, Math.abs(vn), b.id);
        this.applyImpact(b, lb, nb, eb, Math.abs(vn), a.id);
      }
    }

    // separation
    const corr = Math.min(penetration, 0.35) * 0.4;
    a.px -= nx * corr * 0.5;
    a.py -= ny * corr * 0.5;
    a.pz -= nz * corr * 0.5;
    b.px += nx * corr * 0.5;
    b.py += ny * corr * 0.5;
    b.pz += nz * corr * 0.5;
    void dt;
  }

  // ---------------------------------------------------------------------------
  private updateDetached(dt: number) {
    for (const v of this.vehicles) {
      for (const d of v.detached) {
        if (d.rest) continue;
        d.vy += GRAVITY * dt;
        d.px += d.vx * dt;
        d.py += d.vy * dt;
        d.pz += d.vz * dt;
        const groundY = this.terrain.heightAt(d.px, d.pz) + d.radius * 0.5;
        if (d.py < groundY) {
          d.py = groundY;
          d.vy = -d.vy * 0.25;
          d.vx *= 0.72;
          d.vz *= 0.72;
          d.wx *= 0.6;
          d.wy *= 0.6;
          d.wz *= 0.6;
          if (Math.abs(d.vy) < 0.6 && Math.hypot(d.vx, d.vz) < 0.4) d.rest = true;
        }
        // integrate rotation
        const ang = Math.hypot(d.wx, d.wy, d.wz) * dt;
        if (ang > 1e-5) {
          const ax = d.wx / (ang / dt || 1);
          const ay = d.wy / (ang / dt || 1);
          const az = d.wz / (ang / dt || 1);
          const h = ang * 0.5;
          const s = Math.sin(h);
          const dx = ax * s;
          const dy = ay * s;
          const dz = az * s;
          const dw = Math.cos(h);
          const nx2 = dw * d.qx + dx * d.qw + dy * d.qz - dz * d.qy;
          const ny2 = dw * d.qy - dx * d.qz + dy * d.qw + dz * d.qx;
          const nz2 = dw * d.qz + dx * d.qy - dy * d.qx + dz * d.qw;
          const nw2 = dw * d.qw - dx * d.qx - dy * d.qy - dz * d.qz;
          d.qx = nx2;
          d.qy = ny2;
          d.qz = nz2;
          d.qw = nw2;
        }
      }
    }
  }

  private updateProps(dt: number) {
    for (const p of this.props) {
      if (p.destroyed) continue;
      p.vy += GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const groundY = this.terrain.heightAt(p.x, p.z);
      if (p.y < groundY) {
        p.y = groundY;
        p.vy = -p.vy * 0.2;
        p.vx *= 0.8;
        p.vz *= 0.8;
        p.wx *= 0.75;
        p.wy *= 0.75;
        p.wz *= 0.75;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // ground query
  // ---------------------------------------------------------------------------
  private groundAt(x: number, z: number, fromY: number, maxDist: number) {
    let bestY = -Infinity;
    let nx = 0;
    let ny = 1;
    let nz = 0;
    let surface: SurfaceType = 'asphalt';

    const th = this.terrain.heightAt(x, z);
    if (th > fromY - maxDist && th < fromY + 2) {
      bestY = th;
      const n = this.terrain.normalAt(x, z, { x: 0, y: 1, z: 0 });
      nx = n.x;
      ny = n.y;
      nz = n.z;
      surface = this.terrain.surfaceAt(x, z);
    }

    const near = this.collidersNear(x, z);
    for (const ci of near) {
      const c = this.colliders[ci];
      let top = -Infinity;
      if (c.kind === 'cylinder') {
        const dx = x - c.x;
        const dz = z - c.z;
        if (Math.hypot(dx, dz) <= (c.radius ?? 1)) top = c.y + (c.height ?? 2) * 0.5;
      } else {
        const ry = c.ry ?? 0;
        const cos = Math.cos(ry);
        const sin = Math.sin(ry);
        const dx = x - c.x;
        const dz = z - c.z;
        const lx = dx * cos - dz * sin;
        const lz = dx * sin + dz * cos;
        if (Math.abs(lx) <= (c.hx ?? 1) && Math.abs(lz) <= (c.hz ?? 1)) {
          if (c.incline) {
            const t = clamp01((lx + (c.hx ?? 1)) / (2 * (c.hx ?? 1)));
            top = c.y - (c.hy ?? 1) + t * 2 * (c.hy ?? 1);
          } else {
            top = c.y + (c.hy ?? 1);
          }
        }
      }
      if (top > bestY && top <= fromY + 1.5) {
        bestY = top;
        nx = 0;
        ny = 1;
        nz = 0;
        surface = c.surface ?? 'concrete';
      }
    }

    if (bestY === -Infinity) return { hit: false, y: 0, nx, ny, nz, surface };
    return { hit: true, y: bestY, nx, ny, nz, surface };
  }

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------
  rotateToLocal(v: Vehicle, x: number, y: number, z: number) {
    // inverse rotation (conjugate)
    const cx = -v.qx;
    const cy = -v.qy;
    const cz = -v.qz;
    const cw = v.qw;
    const ix = cw * x + cy * z - cz * y;
    const iy = cw * y + cz * x - cx * z;
    const iz = cw * z + cx * y - cy * x;
    const iw = -cx * x - cy * y - cz * z;
    return {
      x: ix * cw + iw * -cx + iy * -cz - iz * -cy,
      y: iy * cw + iw * -cy + iz * -cx - ix * -cz,
      z: iz * cw + iw * -cz + ix * -cy - iy * -cx,
    };
  }

  rotateToWorld(v: Vehicle, x: number, y: number, z: number) {
    const ix = v.qw * x + v.qy * z - v.qz * y;
    const iy = v.qw * y + v.qz * x - v.qx * z;
    const iz = v.qw * z + v.qx * y - v.qy * x;
    const iw = -v.qx * x - v.qy * y - v.qz * z;
    return {
      x: ix * v.qw + iw * -v.qx + iy * -v.qz - iz * -v.qy,
      y: iy * v.qw + iw * -v.qy + iz * -v.qx - ix * -v.qz,
      z: iz * v.qw + iw * -v.qz + ix * -v.qy - iy * -v.qx,
    };
  }

  /**
   * Converts a world point into the soft body frame.
   *
   * The lattice is authored against the ground plane (node `y` is the height
   * above the ground), while the rigid body origin sits `groundOffset` above
   * that plane.  The body offset therefore has to be added back along the
   * body up axis, otherwise every impact is attributed to a point
   * `groundOffset` too low and the damage lands on the wrong panel.
   */
  worldToLocal(v: Vehicle, x: number, y: number, z: number) {
    const dx = x - v.px;
    const dy = y - v.py;
    const dz = z - v.pz;
    const l = this.rotateToLocal(v, dx, dy, dz);
    l.y += v.groundOffset;
    return l;
  }

  /**
   * Converts a point of the soft body frame back into world space.  This is
   * the exact inverse of `worldToLocal`.
   */
  localToWorld(v: Vehicle, x: number, y: number, z: number) {
    const w = this.rotateToWorld(v, x, y - v.groundOffset, z);
    return { x: w.x + v.px, y: w.y + v.py, z: w.z + v.pz };
  }

  /**
   * World-space angular velocity change produced by an impulse `i` applied at
   * the body-relative arm `r`.  The inertia tensor is diagonal in the body
   * frame, so the cross product has to be rotated into the body frame before
   * the inverse inertia is applied and rotated back afterwards.
   */
  angularImpulse(
    v: Vehicle,
    rx: number,
    ry: number,
    rz: number,
    ix: number,
    iy: number,
    iz: number,
  ) {
    // r x i  (world)
    const cx = ry * iz - rz * iy;
    const cy = rz * ix - rx * iz;
    const cz = rx * iy - ry * ix;
    const l = this.rotateToLocal(v, cx, cy, cz);
    const scaled = { x: l.x * v.invIxx, y: l.y * v.invIyy, z: l.z * v.invIzz };
    return this.rotateToWorld(v, scaled.x, scaled.y, scaled.z);
  }

  /**
   * Effective inverse mass along the contact normal.
   *
   * For a rigid body the constraint is
   *   1/m_eff = 1/m + n . ((I^-1 (r x n)) x r)
   * The last term is always positive (it equals `(r x n) . (I^-1 (r x n))`),
   * so the denominator can never collapse and the solver cannot explode.
   */
  crossWithInertia(v: Vehicle, rx: number, ry: number, rz: number, nx: number, ny: number, nz: number) {
    const w = this.angularImpulse(v, rx, ry, rz, nx, ny, nz);
    // (I^-1 (r x n)) x r
    const kx = w.y * rz - w.z * ry;
    const ky = w.z * rx - w.x * rz;
    const kz = w.x * ry - w.y * rx;
    return kx * nx + ky * ny + kz * nz;
  }

  integrateQuaternion(v: Vehicle, dt: number) {
    const qx = v.qx;
    const qy = v.qy;
    const qz = v.qz;
    const qw = v.qw;
    const hx = v.wx * dt * 0.5;
    const hy = v.wy * dt * 0.5;
    const hz = v.wz * dt * 0.5;
    let nqx = qx + (hx * qw + hy * qz - hz * qy);
    let nqy = qy + (hy * qw + hz * qx - hx * qz);
    let nqz = qz + (hz * qw + hx * qy - hy * qx);
    let nqw = qw - (hx * qx + hy * qy + hz * qz);
    const len = Math.hypot(nqx, nqy, nqz, nqw) || 1;
    v.qx = nqx / len;
    v.qy = nqy / len;
    v.qz = nqz / len;
    v.qw = nqw / len;
  }

  // ---------------------------------------------------------------------------
  // AI (traffic)
  // ---------------------------------------------------------------------------
  private aiControl(v: Vehicle, dt: number): ControlInput {
    const world = this.world;
    const control: ControlInput = {
      steer: 0,
      throttle: 0,
      brake: 0,
      handbrake: 0,
      clutch: 0,
      lookYaw: 0,
      lookPitch: 0,
    };
    if (!world || world.roads.length === 0) return control;
    v.aiTimer -= dt;
    const road = world.roads[Math.max(0, v.aiRoad) % world.roads.length];
    const pts = road.points;
    if (!pts || pts.length === 0) return control;

    if (v.aiTimer <= 0 || !v.aiTarget) {
      v.aiTimer = 0.6;
      // find the closest point on this road ...
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const d = (pts[i][0] - v.px) ** 2 + (pts[i][2] - v.pz) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      // ... and aim a little way further along it so the car follows the
      // bend instead of chasing a single point
      let ahead = best;
      let travelled = 0;
      for (let k = 1; k < pts.length; k++) {
        const prev = pts[(best + k - 1) % pts.length];
        const cur = pts[(best + k) % pts.length];
        travelled += Math.hypot(cur[0] - prev[0], cur[2] - prev[2]);
        ahead = (best + k) % pts.length;
        if (travelled > 24) break;
      }
      v.aiTarget = [pts[ahead][0], pts[ahead][1], pts[ahead][2]];
      v.aiSpeed = 12 + Math.random() * 10;
      // how far the car has drifted away from the centre line
      let off = Infinity;
      for (const p of pts) {
        const d = Math.hypot(p[0] - v.px, p[2] - v.pz);
        if (d < off) off = d;
      }
      v.aiOffset = off;
    }

    const dx = v.aiTarget[0] - v.px;
    const dz = v.aiTarget[2] - v.pz;
    const dist = Math.hypot(dx, dz);
    if (dist < 6) {
      v.aiTimer = 0;
    }
    // Steer towards the target.  A body yaw of h points along
    // (cos h, 0, -sin h), so the heading of a world direction (dx, dz) is
    // atan2(-dz, dx).  Turning right decreases the yaw, which is why the
    // steering input is the negated difference.
    const desired = Math.atan2(-dz, dx);
    const current = Math.atan2(-v.forwardZ, v.forwardX);
    let diff = desired - current;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    control.steer = clamp(-diff * 1.6, -1, 1);

    const targetSpeed = v.aiSpeed;
    if (v.speed < targetSpeed) {
      control.throttle = 0.6;
    } else if (v.speed > targetSpeed + 4) {
      control.brake = 0.3;
    }
    // keep the car on the road: slow down when it has drifted off the
    // centre line, otherwise it will never find its way back
    if (v.aiOffset > 12) control.brake = 0.35;
    return control;
  }

  // ---------------------------------------------------------------------------
  // actions
  // ---------------------------------------------------------------------------
  action(id: string, action: string) {
    const v = this.findVehicle(id);
    if (!v) return;
    switch (action) {
      case 'engineToggle':
        if (v.engineOn) {
          v.engineOn = false;
        } else {
          if (v.fuel > 0.01) {
            v.engineOn = true;
            v.drivetrain.rpm = v.def.engine.idle;
            v.drivetrain.stalled = false;
          }
        }
        break;
      case 'starter':
        v.starterEngaged = true;
        break;
      case 'shiftUp':
        if (!v.def.gearbox.automatic) {
          v.drivetrain.gear = Math.min(v.def.gearbox.ratios.length, v.drivetrain.gear + 1);
          v.drivetrain.shiftTimer = v.def.gearbox.shiftTime;
        }
        break;
      case 'shiftDown':
        if (!v.def.gearbox.automatic) {
          v.drivetrain.gear = Math.max(-1, v.drivetrain.gear - 1);
          v.drivetrain.shiftTimer = v.def.gearbox.shiftTime;
        }
        break;
      case 'shiftReverse':
        v.drivetrain.gear = -1;
        break;
      case 'repair':
        this.repair(v);
        break;
      default:
        break;
    }
  }

  repair(v: Vehicle) {
    v.damage = {
      engine: 0,
      radiator: 0,
      transmission: 0,
      suspension: 0,
      brakes: 0,
      steering: 0,
      exhaust: 0,
      fuelTank: 0,
      lights: 0,
      windows: 0,
      roof: 0,
      front: 0,
      rear: 0,
      left: 0,
      right: 0,
      chassis: 0,
    };
    v.partDamage = {};
    v.panelDamage = {};
    v.fuel = 1;
    v.coolant = 1;
    v.oil = 1;
    v.temperature = 0.2;
    v.plasticX.fill(0);
    v.plasticY.fill(0);
    v.plasticZ.fill(0);
    v.deformX.fill(0);
    v.deformY.fill(0);
    v.deformZ.fill(0);
    v.defVelX.fill(0);
    v.defVelY.fill(0);
    v.defVelZ.fill(0);
    v.beamBroken.fill(0);
    for (let i = 0; i < v.soft.beams.length; i++) {
      const beam = v.soft.beams[i];
      const a = v.soft.nodes[beam.a];
      const b = v.soft.nodes[beam.b];
      v.beamRest[i] = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
    v.detached.length = 0;
    for (const w of v.wheels) {
      w.damage = 0;
      w.flat = false;
    }
  }

  /** Applies garage tuning to a live vehicle. */
  tuneVehicle(id: string, tune: Partial<TuneSettings>) {
    const v = this.findVehicle(id);
    if (!v) return;
    const def = v.def;

    if (tune.tirePressure !== undefined) {
      const k = 0.82 + tune.tirePressure * 0.082;
      for (let i = 0; i < v.wheels.length; i++) {
        v.wheels[i].def.grip = this.baseGripOf(v, i) * k;
      }
    }
    if (tune.suspensionStiffness !== undefined) {
      const k = Math.max(0.25, tune.suspensionStiffness);
      for (let i = 0; i < v.wheels.length; i++) {
        v.wheels[i].def.stiffness = this.baseStiffnessOf(v, i) * k;
        v.wheels[i].def.damping = this.baseDampingOf(v, i) * Math.sqrt(k);
      }
      v.groundOffset = bodyGroundOffset(v.def);
    }
    if (tune.rideHeight !== undefined) {
      for (let i = 0; i < v.wheels.length; i++) {
        const y = this.baseYOf(v, i);
        const mount = y + (y > 0 ? tune.rideHeight * 0.05 : -tune.rideHeight * 0.05);
        v.wheels[i].def.y = mount;
        // the mount height is part of the rigid body frame, so the local
        // mount has to follow it
        v.wheels[i].ly = mount;
      }
      v.groundOffset = bodyGroundOffset(v.def);
    }
    if (tune.camber !== undefined) v.camber = tune.camber;
    if (tune.toe !== undefined) v.toe = tune.toe;
    if (tune.brakeBias !== undefined) v.brakeBias = Math.max(0.1, Math.min(0.95, tune.brakeBias));
    if (tune.diffLock !== undefined) this.diffLock = Math.max(0, Math.min(1, tune.diffLock));
    if (tune.finalDrive !== undefined) def.gearbox.final = this.baseFinalOf(v) * tune.finalDrive;
    if (tune.gearSpacing !== undefined) {
      // a spacing of 1 keeps the stock ratios, larger values pull them
      // closer together (shorter gears), smaller ones spread them out
      const k = Math.max(0.2, tune.gearSpacing);
      def.gearbox.ratios = this.baseRatiosOf(v).map((r) => 1 + (r - 1) * k);
    }
    if (tune.gearRatios && tune.gearRatios.length) {
      def.gearbox.ratios = tune.gearRatios.slice();
    }
    if (tune.turboBoost !== undefined && def.engine.turbo) {
      def.engine.turbo.boost = this.baseBoostOf(v) * tune.turboBoost;
    }
    if (tune.turboSize !== undefined && def.engine.turbo) {
      def.engine.turbo.spool = Math.max(0.05, Math.min(1.2, this.baseSpoolOf(v) * tune.turboSize));
    }
    if (tune.downforce !== undefined) def.downforce = this.baseDownforceOf(v) * tune.downforce;
  }

  private baseGripOf(v: Vehicle, i: number) {
    return v.baseGrip[i] ?? 1;
  }
  private baseStiffnessOf(v: Vehicle, i: number) {
    return v.baseStiffness[i] ?? 1;
  }
  private baseDampingOf(v: Vehicle, i: number) {
    return v.baseDamping[i] ?? 1;
  }
  private baseYOf(v: Vehicle, i: number) {
    return v.baseY[i] ?? 0;
  }
  private baseFinalOf(v: Vehicle) {
    return v.baseFinal;
  }
  private baseRatiosOf(v: Vehicle) {
    return v.baseRatios;
  }
  private baseBoostOf(v: Vehicle) {
    return v.baseBoost;
  }
  private baseSpoolOf(v: Vehicle) {
    return v.baseSpool;
  }
  private baseDownforceOf(v: Vehicle) {
    return v.baseDownforce;
  }

  reset(v: Vehicle, position: [number, number, number], heading: number) {
    v.px = position[0];
    v.py = position[1];
    v.pz = position[2];
    const h = heading * 0.5;
    v.qx = 0;
    v.qy = Math.sin(h);
    v.qz = 0;
    v.qw = Math.cos(h);
    v.vx = v.vy = v.vz = 0;
    v.wx = v.wy = v.wz = 0;
    this.repair(v);
    this.settleVehicle(v);
  }

  // ---------------------------------------------------------------------------
  // snapshots
  // ---------------------------------------------------------------------------
  buildSnapshot(): VehicleSnapshot[] {
    const out: VehicleSnapshot[] = [];
    for (const v of this.vehicles) {
      const wheels: WheelState[] = v.wheels.map((w) => ({
        compression: w.compression,
        rotation: w.rotation,
        steerAngle: w.steerAngle,
        slip: w.slip,
        grounded: w.grounded,
        slipRatio: w.slipRatio,
        slipAngle: w.slipAngle,
        temp: w.temp,
        damage: w.damage,
        flat: w.flat,
        surface: w.surface,
        axleY: w.axleY,
        contactY: w.cy,
      }));
      const detached: DetachedPartState[] = v.detached.map((d) => ({
        part: d.part,
        position: [d.px, d.py, d.pz],
        quaternion: [d.qx, d.qy, d.qz, d.qw],
        velocity: [d.vx, d.vy, d.vz],
        angular: [d.wx, d.wy, d.wz],
      }));
      const nodes = new Float32Array(v.nodeCount * 3);
      for (let i = 0; i < v.nodeCount; i++) {
        nodes[i * 3] = v.localX[i];
        nodes[i * 3 + 1] = v.localY[i];
        nodes[i * 3 + 2] = v.localZ[i];
      }
      out.push({
        id: v.id,
        position: [v.px, v.py, v.pz],
        groundOffset: v.groundOffset,
        quaternion: [v.qx, v.qy, v.qz, v.qw],
        velocity: [v.vx, v.vy, v.vz],
        angular: [v.wx, v.wy, v.wz],
        speed: v.speed,
        rpm: v.drivetrain.rpm,
        gear: v.drivetrain.gear,
        throttle: v.lastControl.throttle,
        brake: v.lastControl.brake,
        handbrake: v.lastControl.handbrake,
        engineOn: v.engineOn,
        wheels,
        damage: { ...v.damage },
        parts: { ...v.partDamage },
        detached,
        nodes,
        brokenNodes: new Uint8Array(0),
        fuel: v.fuel,
        coolant: v.coolant,
        oil: v.oil,
        temperature: v.temperature,
        boost: v.drivetrain.boost,
        slipstream: 0,
      });
    }
    return out;
  }

  buildPropSnapshot(): PropState[] {
    return this.props.map((p) => ({
      id: p.id,
      kind: p.kind,
      position: [p.x, p.y, p.z],
      rotation: [p.qx, p.qy, p.qz, p.qw],
      destroyed: p.destroyed,
      scale: 1,
    }));
  }
}

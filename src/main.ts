/**
 * BeamNG Web — application bootstrap and main loop.
 *
 * Wires together the physics worker, the renderer, the audio engine, the HUD,
 * the camera rig, the garage and the game modes.  Everything the player can
 * do from the menus ends up here.
 */
import * as THREE from 'three';
import './ui/styles.css';
import { InputManager } from './core/input';
import {
  QUALITY_LOCK_KEY,
  SettingsStore,
  type CameraMode,
  type QualityTier,
} from './core/settings';
import { EventBus } from './core/events';
import { assetUrl } from './core/assets';
import { clamp, clamp01, formatNumber } from './core/math';
import {
  FIRE_IMPACT_ENERGY,
  GLASS_IMPACT_ENERGY,
  impactStrength,
} from './game/crash';
import { PhysicsClient } from './physics/client';
import { WasmKernel } from './physics/wasm';
import type {
  ImpactEvent,
  VehicleDef,
  VehicleSnapshot,
  WorkerFrame,
  WorkerWorld,
} from './physics/types';
import { VEHICLES, getVehicle } from './vehicles/data';
import { GarageStore, applySetup, type GarageSetup } from './vehicles/garage';
import { RenderEngine, detectQuality, isTouchDevice } from './render/renderer';
import { Sky } from './render/sky';
import { ParticleSystem } from './render/effects';
import { SkidMarks } from './render/effects';
import { WorldView } from './render/worldMesh';
import { loadPropModels } from './render/propAssets';
import { cloneMaterials, createMaterials, type MaterialLibrary } from './render/materials';
import {
  applySnapshotToModel,
  buildCarModel,
  setCarPaint,
  type CarModel,
} from './render/carMesh';
import { carModelUrl, fitModel, loadCarAsset, type CarAsset } from './render/carAssets';
import { AudioEngine } from './audio/audio';
import { CameraRig } from './game/cameras';
import { createDriftState, updateDrift, type DriftState } from './game/drift';
import { MODES, buildCheckpoints, type Checkpoint, type GameMode, type Objective } from './game/modes';
import { ReplayPlayer, ReplayRecorder } from './game/replay';
import { Hud, snapshotToHud, type HudFlags } from './ui/hud';
import { Menus } from './ui/menus';
import { GarageUI } from './ui/garageUI';
import { TouchControls } from './ui/touch';
import { buildWorkerWorld, getMap, MAP_LIST } from './world/maps';
import type { MapDefinition } from './world/maps';

const PLAYER_ID = 'player';
const UP_AXIS = new THREE.Vector3(0, 1, 0);

type AppState = 'boot' | 'menu' | 'playing' | 'paused' | 'garage' | 'replay' | 'photo';

interface MenuBusEvents {
  play: [string];
  mapChange: [string];
  garage: [];
  settings: [];
  controls: [];
  resume: [];
  quit: [];
  fullscreen: [];
  replay: [];
  vehicleChange: [string];
}

class Game {
  settings = new SettingsStore();
  input!: InputManager;
  menus!: Menus;
  hud = new Hud();
  renderer!: RenderEngine;
  cameraRig!: CameraRig;
  sky!: Sky;
  particles!: ParticleSystem;
  skidMarks!: SkidMarks;
  audio = new AudioEngine();
  physics = new PhysicsClient();
  garageStore = new GarageStore();
  materials!: MaterialLibrary;

  private kernel!: WasmKernel;
  private menuEvents = new EventBus<MenuBusEvents>();
  private state: AppState = 'boot';
  private mode: GameMode = 'freeroam';
  private map: MapDefinition = getMap('westcoast');
  private world!: WorkerWorld;
  private worldView: WorldView | null = null;
  private playerModel: CarModel | null = null;
  private trafficModels = new Map<string, CarModel>();
  /** the imported models of the vehicles, loaded once at boot */
  private carAssets = new Map<string, CarAsset>();
  private trafficIds: string[] = [];
  private nodeBlocks = new Map<string, number>();
  private drift: DriftState = createDriftState();
  private recorder = new ReplayRecorder();
  private replay = new ReplayPlayer();
  private objectives: Objective[] = [];
  private checkpoints: Checkpoint[] = [];
  private latestFrame: WorkerFrame | null = null;
  private lastTime = performance.now();
  private photoMode = false;
  private garageUI: GarageUI | null = null;
  private touch!: TouchControls;
  private hornOn = false;
  private crashCount = 0;
  private distanceDriven = 0;
  /** The parking brake holds the car until the player takes over. */
  private parkingHold = true;
  private lastPlayerPos: [number, number, number] = [0, 0, 0];
  private checkpointIndex = 0;
  private timer = 0;
  private showroomSpin = 0;
  private frameCounter = 0;
  private autoQualityCooldown = 0;
  private lowFpsTime = 0;

  // ---------------------------------------------------------------------------
  // boot
  // ---------------------------------------------------------------------------
  async boot() {
    const canvas = document.getElementById('scene') as HTMLCanvasElement;
    const loadingBar = document.getElementById('loading-bar')!;
    const loadingText = document.getElementById('loading-text')!;

    const step = async (pct: number, text: string) => {
      loadingBar.style.width = `${pct}%`;
      loadingText.textContent = text;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    };

    // register the offline service worker (production + preview only)
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register(assetUrl('sw.js'), { scope: './' })
          .catch((err) => console.warn('[pwa] service worker registration failed', err));
      });
    }

    await step(6, 'Reading settings…');
    this.input = new InputManager(this.settings);
    this.menus = new Menus(this.settings, this.menuEvents as never);
    this.wireMenuEvents();
    this.wireSettings();

    await step(16, 'Creating renderer…');
    const quality = this.settings.settings.quality;
    this.renderer = new RenderEngine({
      canvas,
      quality,
      bloom: this.settings.settings.bloom,
      shadows: this.settings.settings.shadows,
      antialias: this.settings.settings.antialias,
    });
    this.renderer.setResolutionScale(this.settings.settings.resolutionScale);
    this.renderer.setQuality(quality);
    this.cameraRig = new CameraRig(window.innerWidth / window.innerHeight);

    await step(28, 'Building sky and lighting…');
    this.sky = new Sky(this.renderer.renderer);
    this.renderer.scene.add(this.sky.mesh);
    this.renderer.scene.add(this.sky.sun);
    this.renderer.scene.add(this.sky.sun.target);
    this.renderer.scene.add(this.sky.hemi);
    this.renderer.scene.add(this.sky.ambient);
    // the shadow map has to match the quality tier - the sky picks the
    // default size, which is the most expensive one
    this.sky.setShadowQuality(
      quality === 'ultra' ? 2048 : quality === 'low' || quality === 'mobile' ? 512 : 1024,
      this.settings.settings.shadows,
    );
    this.renderer.scene.environment = this.sky.refreshEnvironment(true) ?? null;

    this.particles = new ParticleSystem(this.renderer.scene);
    this.skidMarks = new SkidMarks(this.renderer.scene, quality === 'low' ? 320 : 900);
    this.materials = createMaterials({ mobile: isTouchDevice() });

    await step(36, 'Loading car models…');
    await this.preloadCarAssets();

    await step(42, 'Loading physics kernel…');
    const wasmUrl = assetUrl('wasm/kernel.wasm');
    this.kernel = await WasmKernel.load(wasmUrl);

    await step(56, 'Starting physics worker…');
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('physics worker timeout')), 20000);
      this.physics.onReady = () => {
        window.clearTimeout(timer);
        resolve();
      };
      this.physics.onError = (m) => {
        window.clearTimeout(timer);
        reject(new Error(m));
      };
      this.physics.init(wasmUrl);
    });

    await step(70, 'Loading world…');
    this.physics.onFrame = (frame) => this.onPhysicsFrame(frame);

    this.touch = new TouchControls(this.input, this.settings, {
      shiftUp: () => this.physics.action(PLAYER_ID, 'shiftUp'),
      shiftDown: () => this.physics.action(PLAYER_ID, 'shiftDown'),
      camera: () => this.cycleCamera(),
      horn: () => this.toggleHorn(),
    });
    this.touch.setEnabled(isTouchDevice());
    this.wireHudButtons();
    this.wireInputActions();
    this.wireWindowEvents();

    await step(84, 'Preparing the garage…');
    await this.loadWorld(this.map.id);

    await step(96, 'Warming up shaders…');
    this.renderer.render();

    await step(100, 'Ready');
    const loading = document.getElementById('loading')!;
    loading.classList.add('hidden');
    this.state = 'menu';
    this.menus.show('menu');
    this.hud.root.classList.add('hidden');
    this.audio.start().catch(() => undefined);

    this.lastTime = performance.now();
    requestAnimationFrame(this.loop);
  }

  // ---------------------------------------------------------------------------
  // menu wiring
  // ---------------------------------------------------------------------------
  private wireMenuEvents() {
    this.menuEvents.on('play', (mode) => {
      void this.startMode(mode as GameMode);
    });
    this.menuEvents.on('mapChange', () => {
      // the map is remembered, so the next free roam starts on it
      localStorage.setItem('beamng.map', this.menus.selectedMap);
    });
    this.menuEvents.on('garage', () => this.openGarage());
    this.menuEvents.on('resume', () => this.resume());
    this.menuEvents.on('quit', () => this.toMenu());
    this.menuEvents.on('fullscreen', () => void this.toggleFullscreen());
    this.menuEvents.on('replay', () => this.startReplay());
    this.menuEvents.on('vehicleChange', (id) => this.onVehicleChanged(id));
  }

  private wireSettings() {
    this.settings.on('change', (s) => {
      this.renderer.setQuality(s.quality);
      this.renderer.setResolutionScale(s.resolutionScale);
      this.renderer.options.bloom = s.bloom;
      this.renderer.options.shadows = s.shadows;
      this.renderer.renderer.shadowMap.enabled = s.shadows;
      this.sky.setShadowQuality(s.quality === 'ultra' ? 2048 : s.quality === 'low' ? 512 : 1024, s.shadows);
      this.particles.density = s.particles;
      this.audio.setVolumes({
        master: s.masterVolume,
        engine: s.engineVolume,
        sfx: s.sfxVolume,
        music: s.musicVolume,
      });
      this.hud.setUnits(this.settings.speedFactor, this.settings.speedUnit);
      this.cameraRig.setMode(s.cameraMode);
      if (this.touch) this.touch.setEnabled(isTouchDevice() && this.state === 'playing');
      this.menus.refreshControls();
    });
    this.hud.setUnits(this.settings.speedFactor, this.settings.speedUnit);
  }

  private wireHudButtons() {
    const on = (id: string, fn: () => void) => {
      const el = document.getElementById(id);
      el?.addEventListener('click', fn);
    };
    on('btn-engine', () => this.physics.action(PLAYER_ID, 'toggleEngine'));
    on('btn-camera', () => this.cycleCamera());
    on('btn-repair', () => {
      this.physics.repairVehicle(PLAYER_ID);
      this.hud.notify('Vehicle repaired', 'good');
    });
    on('btn-reset', () => {
      this.physics.resetVehicle(PLAYER_ID);
      this.hud.notify('Vehicle reset', 'info');
    });
    on('btn-fullscreen', () => void this.toggleFullscreen());
    on('btn-pause', () => this.pause());
  }

  private wireInputActions() {
    this.input.on('action', (action) => {
      switch (action) {
        case 'pause':
          if (this.state === 'playing') this.pause();
          else if (this.state === 'paused') this.resume();
          break;
        case 'camera':
          this.cycleCamera();
          break;
        case 'horn':
          this.toggleHorn();
          break;
        case 'engineToggle':
          this.physics.action(PLAYER_ID, 'toggleEngine');
          break;
        case 'headlights':
          this.physics.action(PLAYER_ID, 'headlights');
          break;
        case 'headlightsHigh':
          this.physics.action(PLAYER_ID, 'highBeam');
          break;
        case 'headlightsOff':
          this.physics.action(PLAYER_ID, 'headlightsOff');
          break;
        case 'hazards':
          this.physics.action(PLAYER_ID, 'hazards');
          break;
        case 'lightbar':
          this.physics.action(PLAYER_ID, 'lightbar');
          break;
        case 'shiftUp':
          this.physics.action(PLAYER_ID, 'shiftUp');
          break;
        case 'shiftDown':
          this.physics.action(PLAYER_ID, 'shiftDown');
          break;
        case 'reset':
          this.physics.resetVehicle(PLAYER_ID);
          break;
        case 'respawn':
          this.physics.resetVehicle(PLAYER_ID);
          this.parkingHold = true;
          break;
        case 'repair':
          this.physics.repairVehicle(PLAYER_ID);
          break;
        case 'photoMode':
          this.togglePhotoMode();
          break;
        case 'lookLeft':
          this.cameraRig.state.orbitYaw -= 0.25;
          break;
        case 'lookRight':
          this.cameraRig.state.orbitYaw += 0.25;
          break;
        default:
          break;
      }
    });
  }

  private wireWindowEvents() {
    window.addEventListener('resize', () => {
      this.renderer.resize();
      this.cameraRig.camera.aspect = window.innerWidth / window.innerHeight;
      this.cameraRig.camera.updateProjectionMatrix();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.pause();
    });
  }

  // ---------------------------------------------------------------------------
  // world / vehicle management
  // ---------------------------------------------------------------------------
  private async loadWorld(mapId: string) {
    this.map = getMap(mapId);
    const world = buildWorkerWorld(this.map);
    this.world = world;
    this.physics.setWorld(world);

    if (this.worldView) {
      this.renderer.scene.remove(this.worldView.group);
      this.worldView.dispose();
    }
    const segments = this.qualitySegments();
    // the scenery of the map comes from imported models
    const names = [...new Set(world.props.map((p) => p.model).filter((n): n is string => !!n))];
    const propModels = names.length ? await loadPropModels(names) : new Map();
    this.worldView = new WorldView(this.map, world, {
      segments,
      shadows: this.settings.settings.shadows,
      mobile: isTouchDevice(),
      propModels,
    });
    this.renderer.scene.add(this.worldView.group);
    this.hud.setMap(this.map);
  }

  private qualitySegments() {
    const q = this.settings.settings.quality;
    const size = this.map.size;
    // The ground has to be fine enough for the roads to stay visible, so the
    // number of segments follows the size of the map.
    const base = q === 'ultra' ? 448 : q === 'high' ? 384 : q === 'medium' ? 320 : q === 'low' ? 192 : 160;
    return Math.max(48, Math.min(base, Math.round(size / 6)));
  }

  /**
   * Loads the imported models of the vehicles.  They are fetched once and
   * kept, so switching cars in the garage does not stall.
   */
  private async preloadCarAssets() {
    const names = new Set<string>();
    for (const v of VEHICLES) if (v.model) names.add(v.model);
    await Promise.all(
      [...names].map(async (name) => {
        try {
          this.carAssets.set(name, await loadCarAsset(carModelUrl(name)));
        } catch (err) {
          console.warn(`[cars] could not load the model "${name}"`, err);
        }
      }),
    );
    this.fitVehiclesToModels();
  }

  /**
   * A model decides how tall its car is, because the game builds the wheels
   * itself and they have to match the ones of the model.  The height of the
   * vehicle and of its roof are adjusted, so the collision hull and the
   * bodywork agree with each other.
   */
  private fitVehiclesToModels() {
    for (const v of VEHICLES) {
      if (!v.model) continue;
      const asset = this.carAssets.get(v.model);
      if (!asset) continue;
      const fit = fitModel(asset, {
        length: v.length,
        width: v.width,
        floor: v.profile.floor,
        wheelRadius: v.wheels[0]?.radius ?? asset.wheelRadius,
      });
      v.height = fit.height;
      v.profile.roof = Math.max(v.profile.belt + 0.22, fit.height);
    }
  }

  /** The imported model of a vehicle, if it has one. */
  private carAsset(def: VehicleDef): CarAsset | undefined {
    if (!def.model) return undefined;
    return this.carAssets.get(def.model);
  }

  private vehicleSetup(vehicleId: string): { def: VehicleDef; setup: GarageSetup } {
    const base = getVehicle(vehicleId);
    const setup = this.garageStore.get(vehicleId, base);
    return { def: applySetup(base, setup), setup };
  }

  private spawnPlayer(vehicleId: string) {
    if (this.playerModel) {
      this.renderer.scene.remove(this.playerModel.group);
      this.playerModel.dispose();
      this.playerModel = null;
    }
    this.physics.removeVehicle(PLAYER_ID);
    this.nodeBlocks.delete(PLAYER_ID);

    const { def, setup } = this.vehicleSetup(vehicleId);
    const spawn = this.world.spawn;
    this.physics.addVehicle(def, PLAYER_ID, true, spawn.position, spawn.heading);

    const model = buildCarModel(def, cloneMaterials(this.materials), {
      mobile: isTouchDevice(),
      asset: this.carAsset(def),
    });
    model.group.position.set(spawn.position[0], spawn.position[1], spawn.position[2]);
    this.renderer.scene.add(model.group);
    this.playerModel = model;

    // main thread skinning buffer for this vehicle
    const nodeCount = model.soft.nodes.length;
    this.nodeBlocks.set(PLAYER_ID, this.kernel.alloc(nodeCount * 3 * 4));

    const paint = setup.paint[0];
    if (paint) setCarPaint(model, paint.color, paint.finish);
    this.physics.tune(PLAYER_ID, setup.tune);
    this.lastPlayerPos = [...spawn.position];
    this.parkingHold = true;
  }

  private spawnTraffic() {
    for (const id of this.trafficIds) {
      this.physics.removeVehicle(id);
      this.renderer.scene.remove(this.trafficModels.get(id)!.group);
      this.trafficModels.get(id)!.dispose();
      this.trafficModels.delete(id);
      this.nodeBlocks.delete(id);
    }
    this.trafficIds = [];

    const density = this.settings.settings.trafficDensity;
    if (density <= 0) return;
    const roads = this.world.roads;
    if (roads.length === 0) return;
    const count = Math.round(4 + density * 10);
    for (let i = 0; i < count; i++) {
      const road = roads[i % roads.length];
      if (road.points.length < 4) continue;
      const idx = Math.floor(Math.random() * (road.points.length - 1));
      const p = road.points[idx];
      const q = road.points[idx + 1];
      // never spawn traffic on top of the player
      const spawn = this.world.spawn.position;
      if (Math.hypot(p[0] - spawn[0], p[2] - spawn[2]) < 30) continue;
      // +X forward body frame: a yaw of h points along (cos h, 0, -sin h)
      const heading = Math.atan2(-(q[2] - p[2]), q[0] - p[0]);
      const def = VEHICLES[Math.floor(Math.random() * VEHICLES.length)];
      const id = `traffic-${i}`;
      const pos: [number, number, number] = [p[0], p[1] + 0.8, p[2]];
      this.physics.addVehicle(def, id, false, pos, heading, i % roads.length);
      const model = buildCarModel(def, cloneMaterials(this.materials), {
        mobile: true,
        kerb: 0,
        asset: this.carAsset(def),
      });
      model.group.position.set(pos[0], pos[1], pos[2]);
      this.renderer.scene.add(model.group);
      this.trafficModels.set(id, model);
      this.trafficIds.push(id);
      this.nodeBlocks.set(id, this.kernel.alloc(model.soft.nodes.length * 3 * 4));
    }
  }

  private onVehicleChanged(vehicleId: string) {
    if (this.state === 'playing' || this.state === 'menu' || this.state === 'garage') {
      this.spawnPlayer(vehicleId);
    }
    if (this.garageUI) {
      const { def, setup } = this.vehicleSetup(vehicleId);
      this.garageUI.setVehicle(def, setup);
    }
  }

  // ---------------------------------------------------------------------------
  // game flow
  // ---------------------------------------------------------------------------
  private async startMode(mode: GameMode) {
    const def = MODES[mode] ?? MODES.freeroam;
    this.mode = mode;
    // free roam is played on the map the player picked in the menu
    const mapId = mode === 'freeroam' ? this.menus.selectedMap : def.map;
    await this.loadWorld(mapId);

    const vehicleId = def.vehicle;
    this.menus.setVehicle(vehicleId);
    localStorage.setItem('beamng.vehicle', vehicleId);
    this.spawnPlayer(vehicleId);
    this.spawnTraffic();

    this.objectives = def.objectives.map((o) => ({
      id: o.id,
      text: o.text,
      progress: 0,
      target: o.target,
      done: false,
    }));
    this.checkpoints = [];
    if (mode === 'timetrial') {
      const pts: [number, number, number][] = [];
      const road = this.world.roads[0];
      if (road) {
        const step = Math.max(1, Math.floor(road.points.length / 8));
        for (let i = 0; i < road.points.length; i += step) pts.push(road.points[i]);
      }
      this.checkpoints = buildCheckpoints(pts, 16);
      this.checkpointIndex = 0;
    }

    this.drift = createDriftState();
    this.crashCount = 0;
    this.distanceDriven = 0;
    this.checkpointIndex = 0;
    this.timer = 0;
    this.recorder.start(0);

    this.hud.showDriftPanel(mode === 'drift');
    this.hud.root.classList.remove('hidden');
    this.hud.setObjectives(this.objectives);
    this.menus.hideAll();
    this.state = 'playing';
    // the garage and the pause menu both stop the simulation and capture the
    // keyboard, so a drive has to take both back - otherwise the car would
    // not react to the controls after a test drive
    this.physics.setPaused(false);
    this.input.uiCaptured = false;
    this.photoMode = false;
    this.cameraRig.setMode(this.settings.settings.cameraMode);
    this.touch.setEnabled(isTouchDevice());
    this.audio.start().catch(() => undefined);
    this.hud.notify(`${def.name} — ${this.map.name}`, 'info');
  }

  private pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.physics.setPaused(true);
    this.menus.show('pause');
    this.input.uiCaptured = true;
  }

  private resume() {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.physics.setPaused(false);
    this.menus.hide('pause');
    this.input.uiCaptured = false;
  }

  private toMenu() {
    this.state = 'menu';
    this.physics.setPaused(true);
    this.menus.hideAll();
    this.menus.show('menu');
    this.hud.root.classList.add('hidden');
    this.input.uiCaptured = false;
  }

  private openGarage() {
    const vehicleId = this.menus.currentVehicle;
    const { def, setup } = this.vehicleSetup(vehicleId);
    if (!this.garageUI) {
      this.garageUI = new GarageUI(setup, def, {
        onChange: () => this.applyGarageChange(),
        onTest: () => {
          this.garageStore.save();
          this.menus.hide('garage');
          void this.startMode('freeroam');
        },
        onSave: () => {
          this.garageStore.save();
          this.hud.notify('Setup saved', 'good');
        },
        onClose: () => this.menus.hide('garage'),
      });
    } else {
      this.garageUI.setVehicle(def, setup);
    }
    this.menus.show('garage');
    this.state = 'garage';
    this.input.uiCaptured = true;
    this.cameraRig.setMode('orbit');
    this.cameraRig.state.orbitDistance = 7.5;
    this.cameraRig.state.orbitPitch = 0.22;
    this.hud.root.classList.add('hidden');
  }

  private applyGarageChange() {
    const vehicleId = this.menus.currentVehicle;
    const { def, setup } = this.vehicleSetup(vehicleId);
    if (this.playerModel) {
      const paint = setup.paint[0];
      if (paint) setCarPaint(this.playerModel, paint.color, paint.finish);
    }
    // parts change the mass / geometry, so rebuild the car (which also
    // re-applies the tuning to the fresh vehicle)
    this.spawnPlayer(vehicleId);
    void def;
  }

  private togglePhotoMode() {
    this.photoMode = !this.photoMode;
    if (this.photoMode) {
      this.state = 'photo';
      this.hud.root.classList.add('hidden');
      this.cameraRig.setMode('free');
      this.cameraRig.state.freePos.copy(this.cameraRig.camera.position);
      this.hud.notify('Photo mode — WASD to fly, mouse to look', 'info');
    } else {
      this.state = 'playing';
      this.hud.root.classList.remove('hidden');
      this.cameraRig.setMode(this.settings.settings.cameraMode);
    }
  }

  private startReplay() {
    if (this.recorder.frames.length < 4) {
      this.hud.notify('No crash recorded yet', 'bad');
      return;
    }
    this.menus.hide('pause');
    this.state = 'replay';
    this.physics.setPaused(true);
    this.replay.play(this.recorder);
    this.cameraRig.setMode('crash');
    this.hud.notify('Replaying last crash', 'info');
  }

  private cycleCamera() {
    const modes: CameraMode[] = [
      'chase',
      'closeChase',
      'hood',
      'bumper',
      'cockpit',
      'orbit',
      'free',
    ];
    const current = this.cameraRig.state.mode;
    const next = modes[(modes.indexOf(current) + 1) % modes.length];
    this.cameraRig.setMode(next);
    this.settings.update({ cameraMode: next });
    this.hud.notify(`Camera: ${next}`, 'default');
  }

  private toggleHorn() {
    this.hornOn = !this.hornOn;
    this.audio.horn(this.hornOn);
  }

  async toggleFullscreen() {
    const el = document.documentElement;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen({ navigationUI: 'hide' });
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.warn('[fullscreen]', err);
    }
    // force landscape on phones / tablets
    try {
      type LockableOrientation = ScreenOrientation & {
        lock?: (o: string) => Promise<void>;
      };
      const orientation = screen.orientation as LockableOrientation;
      if (orientation?.lock) await orientation.lock('landscape');
    } catch {
      /* orientation locking is not available on every browser */
    }
  }

  // ---------------------------------------------------------------------------
  // physics frames
  // ---------------------------------------------------------------------------
  private onPhysicsFrame(frame: WorkerFrame) {
    this.latestFrame = frame;
    for (const ev of frame.events) this.handleEvent(ev);
  }

  private handleEvent(ev: ImpactEvent) {
    const pos = { x: ev.position[0], y: ev.position[1], z: ev.position[2] };
    if (ev.kind === 'impact') {
      const e = ev.energy;
      const severity = impactStrength(e);
      this.audio.crash(e, pos);
      // a hard hit shakes the camera much more than a light one
      this.cameraRig.addShake(0.12 + severity * 1.05);
      if (ev.vehicleId === PLAYER_ID) {
        this.crashCount++;
        this.hud.notify(`Impact — ${Math.round(ev.speed * 3.6)} km/h`, 'bad');
        this.input.gamepadVibration(120 + severity * 140, 0.45 + severity * 0.5, 0.6);
        this.input.vibrate(40 + severity * 60);
        const at = new THREE.Vector3(pos.x, pos.y, pos.z);
        // the sparks and the debris fly away from the surface that was hit
        const n = ev.normal;
        const bounce = new THREE.Vector3(n[0], Math.abs(n[1]) * 0.35 + 0.25, n[2])
          .normalize()
          .multiplyScalar(3.4 + severity * 5.5);
        const n2 = Math.round(clamp(e / 7000, 2, 30));
        if (e > 2600) {
          this.particles.spawn('spark', at, bounce, n2, {
            size: 0.14,
            spread: 3.4 + severity * 4,
            life: 0.55 + severity * 0.5,
          });
        }
        // the paint and the plastic come off
        this.particles.spawn('debris', at, bounce.clone().multiplyScalar(0.45), Math.round(n2 * 0.6), {
          size: 0.2,
          spread: 2.6 + severity * 2,
          life: 1.9,
        });
        // a cloud of dust hangs over the impact
        this.particles.spawn(
          'smoke',
          at,
          new THREE.Vector3(bounce.x * 0.2, 1.1 + severity, bounce.z * 0.2),
          Math.round(3 + severity * 8),
          { size: 0.5 + severity * 0.7, spread: 1.4, life: 1.5 + severity },
        );
        if (e > GLASS_IMPACT_ENERGY) {
          // the screen and the side glass shatter
          this.audio.glassBreak(pos);
          this.particles.spawn(
            'glass',
            at,
            new THREE.Vector3(bounce.x * 0.5, 2.2, bounce.z * 0.5),
            Math.round(n2 * 0.9),
            { size: 0.11, spread: 4.2, life: 1.6 },
          );
        }
        if (e > FIRE_IMPACT_ENERGY) {
          // a really bad hit starts a fire
          this.particles.spawn('fire', at, new THREE.Vector3(0, 2.4, 0), 4, {
            size: 0.5,
            spread: 1.2,
            life: 0.9,
          });
        }
      }
    } else if (ev.kind === 'detach') {
      if (ev.vehicleId === PLAYER_ID) {
        this.audio.scrape(0.7, pos);
        this.particles.spawn(
          'debris',
          new THREE.Vector3(pos.x, pos.y, pos.z),
          new THREE.Vector3(0, 1.2, 0),
          8,
          { size: 0.26, spread: 2.6, life: 2.2 },
        );
        this.hud.notify(`${ev.part ?? 'Panel'} detached`, 'bad');
      }
    } else if (ev.kind === 'engine') {
      if (ev.vehicleId === PLAYER_ID) {
        this.hud.notify('Engine trouble', 'bad');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // main loop
  // ---------------------------------------------------------------------------
  private loop = () => {
    const now = performance.now();
    let dt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    if (dt > 0.1) dt = 0.1;
    this.timer += dt;

    this.input.update(dt);
    this.updateSimulation(dt);
    this.updateVisuals(dt);

    this.frameCounter++;
    this.renderer.updateFps(now);
    this.applyAutoQuality(dt);
    this.renderer.render();
    requestAnimationFrame(this.loop);
  };

  /**
   * Automatic quality management: when the frame rate collapses we lower the
   * render resolution first and only drop the quality tier when that is not
   * enough.
   */
  private applyAutoQuality(dt: number) {
    if (!this.settings.settings.autoQuality) return;
    this.autoQualityCooldown -= dt;
    if (this.autoQualityCooldown > 0) return;
    const fps = this.renderer.fps;
    if (fps < 42) {
      this.lowFpsTime += dt;
    } else {
      this.lowFpsTime = 0;
    }
    if (this.lowFpsTime < 2.5) return;
    this.lowFpsTime = 0;
    this.autoQualityCooldown = 6;
    const current = this.settings.settings.resolutionScale;
    if (current > 0.55) {
      const next = Math.max(0.5, current - 0.15);
      this.settings.update({ resolutionScale: next });
      this.hud.notify(`Auto quality: resolution ${Math.round(next * 100)}%`, 'info');
      return;
    }
    const order: QualityTier[] = ['ultra', 'high', 'medium', 'low', 'mobile'];
    const idx = order.indexOf(this.settings.settings.quality);
    if (idx >= 0 && idx < order.length - 1) {
      const next = order[idx + 1];
      this.settings.update({ quality: next });
      this.hud.notify(`Auto quality: ${next}`, 'info');
    }
  }

  private updateSimulation(dt: number) {
    const frame = this.latestFrame;
    const player = frame?.vehicles.find((v) => v.id === PLAYER_ID) ?? null;

    if (this.state === 'playing') {
      const c = this.input.control;
      // The car is held with the parking brake until the player touches a
      // control.  The spawns sit on a slope, and without the parking brake
      // the car would roll away on its own while nobody is driving yet.
      if (
        this.parkingHold &&
        (c.throttle > 0.02 || c.brake > 0.02 || Math.abs(c.steer) > 0.02 || c.handbrake > 0.5)
      ) {
        this.parkingHold = false;
      }
      this.physics.setControl({
        steer: c.steer,
        throttle: c.throttle,
        brake: c.brake,
        handbrake: this.parkingHold ? 1 : c.handbrake,
        clutch: c.clutch,
        lookYaw: c.lookYaw,
        lookPitch: c.lookPitch,
      });
    } else {
      this.physics.setControl({
        steer: 0,
        throttle: 0,
        brake: 0,
        handbrake: 0,
        clutch: 0,
        lookYaw: 0,
        lookPitch: 0,
      });
    }

    if (player && this.state === 'playing') {
      this.recorder.capture(frame?.time ?? 0, player);
      const dx = player.position[0] - this.lastPlayerPos[0];
      const dz = player.position[2] - this.lastPlayerPos[2];
      this.distanceDriven += Math.hypot(dx, dz);
      this.lastPlayerPos = [...player.position];
    }

    this.updateObjectives(player);
    this.updateDriftScoring(player, dt);
    this.updateAudio(player, dt);
  }

  private updateObjectives(player: VehicleSnapshot | null) {
    if (!player || this.state !== 'playing') return;
    let changed = false;
    for (const obj of this.objectives) {
      if (obj.done) continue;
      switch (obj.id) {
        case 'explore':
          obj.progress = this.distanceDriven;
          break;
        case 'crash':
          obj.progress = this.crashCount;
          break;
        case 'impact':
          obj.progress = Math.max(obj.progress, player.speed * 3.6);
          break;
        case 'score':
          obj.progress = this.drift.score;
          break;
        case 'combo':
          obj.progress = this.drift.multiplier;
          break;
        case 'checkpoints':
          obj.progress = this.checkpoints.filter((c) => c.passed).length;
          break;
        case 'time':
          obj.progress = Math.min(obj.target, this.timer);
          break;
        case 'destroys':
          obj.progress = this.latestFrame?.props.filter((p) => p.destroyed).length ?? 0;
          break;
        case 'complete':
          obj.progress = this.objectives.some((o) => o.id !== 'complete' && o.done) ? 1 : 0;
          break;
        default:
          break;
      }
      if (obj.progress >= obj.target) {
        obj.done = true;
        changed = true;
        this.hud.notify(`Objective complete: ${obj.text}`, 'good');
      }
    }
    if (changed) this.hud.setObjectives(this.objectives);
    else this.hud.setObjectives(this.objectives);

    // checkpoints
    if (this.checkpoints.length > 0) {
      const cp = this.checkpoints[this.checkpointIndex];
      if (cp && player) {
        const d = Math.hypot(
          player.position[0] - cp.position[0],
          player.position[1] - cp.position[1],
          player.position[2] - cp.position[2],
        );
        if (d < cp.radius) {
          cp.passed = true;
          this.checkpointIndex = (this.checkpointIndex + 1) % this.checkpoints.length;
          this.hud.notify(`Checkpoint ${this.checkpointIndex}/${this.checkpoints.length}`, 'good');
        }
      }
    }
  }

  private updateDriftScoring(player: VehicleSnapshot | null, dt: number) {
    if (this.mode !== 'drift' || this.state !== 'playing' || !player) return;
    const q = player.quaternion;
    const quat = new THREE.Quaternion(q[0], q[1], q[2], q[3]);
    // the body frame is +X forward, +Y up, +Z right
    const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
    const right = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const vel = new THREE.Vector3(player.velocity[0], player.velocity[1], player.velocity[2]);
    const forwardSpeed = vel.dot(forward);
    const lateralSpeed = vel.dot(right);
    const slipAngle = Math.atan2(lateralSpeed, Math.max(1, Math.abs(forwardSpeed)));
    const grounded = player.wheels.some((w) => w.grounded);
    const result = updateDrift(
      this.drift,
      {
        lateralSpeed,
        forwardSpeed,
        slipAngle,
        steer: this.input.control.steer,
        handbrake: this.input.control.handbrake,
        onSurface: grounded,
      },
      dt,
    );
    if (result.popup) {
      this.hud.notify(result.popup, 'good');
    }
    if (result.goalReached !== undefined) {
      this.hud.notify(`Goal reached: ${result.goalReached} points!`, 'good');
    }
  }

  private updateAudio(player: VehicleSnapshot | null, dt: number) {
    if (!player) return;
    const def = this.playerModel?.def;
    const sound = def?.sound ?? { base: 55, cylinders: 4, growl: 1, turbo: false, diesel: false };
    const dmg = player.damage.engine;
    this.audio.updateEngine(
      dt,
      player.rpm,
      player.throttle,
      player.boost,
      dmg,
      player.engineOn,
      sound.base,
      sound.cylinders,
    );
    let slip = 0;
    let surface = 'asphalt';
    for (const w of player.wheels) {
      if (w.grounded) {
        slip = Math.max(slip, w.slip);
        surface = w.surface;
      }
    }
    const offRoad = surface !== 'asphalt' && surface !== 'concrete' && surface !== 'wet';
    this.audio.updateTyres(dt, slip, player.speed, surface, offRoad);
    this.audio.updateMusic(dt, this.settings.settings.musicEnabled && this.state === 'playing');
  }

  private updateVisuals(dt: number) {
    const frame = this.latestFrame;
    const player = frame?.vehicles.find((v) => v.id === PLAYER_ID) ?? null;

    // ---- vehicles ----------------------------------------------------------
    if (frame) {
      for (const snap of frame.vehicles) {
        const model = snap.id === PLAYER_ID ? this.playerModel : this.trafficModels.get(snap.id);
        if (!model) continue;
        const block = this.nodeBlocks.get(snap.id);
        if (block !== undefined) {
          applySnapshotToModel(model, snap, this.kernel, block, this.timer);
        }
      }
    }

    this.publishTelemetry(player);

    // ---- camera ------------------------------------------------------------
    const mouse = this.input.consumeMouseDelta();
    const camInput = {
      lookYaw: this.input.control.lookYaw,
      lookPitch: this.input.control.lookPitch,
      mouseDx: mouse.x,
      mouseDy: mouse.y,
      forward: 0,
      right: 0,
      up: 0,
    };
    if (this.state === 'photo' || this.cameraRig.state.mode === 'free') {
      camInput.forward = this.input.control.throttle;
      camInput.right = this.input.control.steer;
      camInput.up = this.input.isDown('Space') ? 1 : 0;
    }
    this.cameraRig.update(dt, player, camInput);
    this.renderer.syncCamera(this.cameraRig.camera);

    if (this.state === 'garage' || this.state === 'menu') {
      this.showroomSpin += dt * 0.28;
      if (this.playerModel) {
        // the showroom turntable only exists outside of a drive, so the
        // quaternion is free to be overwritten.  Writing to `rotation`
        // instead would fight with the physics quaternion that
        // applySnapshotToModel() installs every frame.
        this.playerModel.group.quaternion.setFromAxisAngle(UP_AXIS, this.showroomSpin);
      }
      if (this.state === 'garage' && this.playerModel) {
        const p = this.playerModel.group.position;
        this.cameraRig.state.orbitYaw += dt * 0.12;
        this.cameraRig.camera.lookAt(p.x, p.y + 0.6, p.z);
      }
    }

    // ---- sky ---------------------------------------------------------------
    // the sun follows the player so that the shadow frustum always covers
    // the car, no matter how far it has driven away from the origin
    this.sky.setSunFocus(
      player && this.playerModel ? this.playerModel.group.position : this.cameraRig.camera.position,
    );
    this.sky.update(dt, this.cameraRig.camera.position);
    const env = this.sky.refreshEnvironment();
    if (env) this.renderer.scene.environment = env;

    // ---- effects -----------------------------------------------------------
    this.particles.update(dt);

    if (player) {
      this.updateWheelEffects(player);
      this.updateDamageEffects(player);
    }

    // ---- HUD ---------------------------------------------------------------
    if ((this.state === 'playing' || this.state === 'paused') && player) {
      const flags: HudFlags = {
        abs: true,
        traction: true,
        stability: true,
        handbrake: this.input.control.handbrake > 0.5,
        parking: false,
        engine: !player?.engineOn,
        oil: (player?.damage.engine ?? 0) > 0.55,
        battery: false,
        fuel: (player?.fuel ?? 1) < 0.15,
        temperature: (player?.temperature ?? 0) > 1.05,
        lights: !this.playerModel?.lightsOn,
        hazards: !!this.playerModel?.hazards,
      };
      this.hud.update(dt, snapshotToHud(player, flags, 1), this.mode === 'drift' ? this.drift : null);
      this.hud.drawMinimap(
        player.position,
        headingOf(player.quaternion),
        this.trafficPositions(),
        1,
      );
    }
    this.hud.setFps(
      this.settings.settings.showFps
        ? `${this.renderer.fps.toFixed(0)} FPS · ${(this.latestFrame?.physicsMs ?? 0).toFixed(1)}ms physics`
        : null,
    );

    // ---- replay ------------------------------------------------------------
    if (this.state === 'replay') {
      const rf = this.replay.update(dt, this.recorder);
      if (rf && this.playerModel) {
        this.playerModel.group.position.set(rf.position[0], rf.position[1], rf.position[2]);
        this.playerModel.group.quaternion.set(
          rf.quaternion[0],
          rf.quaternion[1],
          rf.quaternion[2],
          rf.quaternion[3],
        );
      }
      if (!this.replay.playing) {
        this.state = 'paused';
        this.menus.show('pause');
      }
    }
  }

  /**
   * Publishes the state of the car on `window.beamng`.
   *
   * This is a public, read only telemetry API: it is used by the automated
   * browser checks and it lets anybody hook the game up to an external
   * logger without patching the source.
   */
  private telemetryFrames = 0;

  private publishTelemetry(player: VehicleSnapshot | null) {
    const wheels: {
      x: number;
      y: number;
      z: number;
      radius: number;
      grounded: boolean;
      contactY: number;
      steerAngle: number;
      spin: number;
    }[] = [];
    if (player && this.playerModel) {
      const p = new THREE.Vector3();
      for (let i = 0; i < this.playerModel.wheels.length && i < player.wheels.length; i++) {
        this.playerModel.wheels[i].pivot.getWorldPosition(p);
        wheels.push({
          x: p.x,
          y: p.y,
          z: p.z,
          radius: this.playerModel.def.wheels[i].radius,
          grounded: player.wheels[i].grounded,
          contactY: player.wheels[i].contactY,
          steerAngle: player.wheels[i].steerAngle,
          spin: player.wheels[i].rotation,
        });
      }
    }
    // the heading the car is actually drawn with - it has to agree with the
    // heading the solver reports, otherwise the car would drive sideways
    let bodyHeading = 0;
    if (this.playerModel) {
      const q = this.playerModel.group.quaternion;
      bodyHeading = headingOf([q.x, q.y, q.z, q.w]);
    }
    this.telemetryFrames++;
    (window as unknown as { beamng?: unknown }).beamng = {
      frame: this.telemetryFrames,
      hasPlayer: !!player,
      heading: player ? headingOf(player.quaternion) : 0,
      bodyHeading,
      speed: player?.speed ?? 0,
      position: player ? [...player.position] : [0, 0, 0],
      groundOffset: player?.groundOffset ?? 0,
      wheels,
      // the panels that came off the car and the ones the renderer shows
      detached: player ? player.detached.map((d) => d.part) : [],
      loosePanels: this.playerModel?.wrecks.size ?? 0,
    };
  }

  private updateWheelEffects(player: VehicleSnapshot) {
    const model = this.playerModel;
    if (!model) return;
    const q = new THREE.Quaternion(...player.quaternion);
    // the body frame is +X forward, +Y up, +Z right
    const right = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    for (let i = 0; i < player.wheels.length && i < model.wheels.length; i++) {
      const w = player.wheels[i];
      if (!w.grounded) {
        this.skidMarks.breakTrail(`${PLAYER_ID}-${i}`);
        continue;
      }
      const g = model.wheels[i].pivot;
      const world = new THREE.Vector3();
      g.getWorldPosition(world);
      const strength = clamp01(w.slip * 1.4) * clamp01(player.speed / 6);
      if (strength > 0.12) {
        this.skidMarks.add(`${PLAYER_ID}-${i}`, world, right, 0.26, strength);
        const color =
          w.surface === 'dirt' || w.surface === 'sand'
            ? new THREE.Color(0.66, 0.56, 0.4)
            : new THREE.Color(0.85, 0.85, 0.88);
        this.particles.spawn(
          w.surface === 'asphalt' || w.surface === 'concrete' ? 'smoke' : 'dust',
          world,
          new THREE.Vector3(0, 0.6, 0),
          Math.round(strength * 3),
          { size: 0.5, spread: 0.6, life: 1.5, color },
        );
      } else {
        this.skidMarks.breakTrail(`${PLAYER_ID}-${i}`);
      }
    }
  }

  private updateDamageEffects(player: VehicleSnapshot) {
    const d = player.damage;
    const pos = new THREE.Vector3(...player.position);
    const q = new THREE.Quaternion(...player.quaternion);
    const front = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const enginePos = pos.clone().addScaledVector(front, 1.1).add(new THREE.Vector3(0, 0.5, 0));

    // coolant / oil smoke from a damaged engine
    if (d.engine > 0.45 || d.radiator > 0.6) {
      this.particles.spawn(
        'smoke',
        enginePos,
        new THREE.Vector3(0, 1.4, 0),
        Math.round(clamp01(d.engine) * 3),
        { size: 0.45, spread: 0.3, life: 2.2, color: new THREE.Color(0.55, 0.55, 0.58) },
      );
    }
    if (d.engine > 0.8) {
      this.particles.spawn(
        'oil',
        enginePos.clone().add(new THREE.Vector3(0, -0.3, 0)),
        new THREE.Vector3(0, 0.2, 0),
        1,
        { size: 0.18, spread: 0.2, life: 1.4 },
      );
    }
    if (d.engine > 0.9 && Math.random() < 0.25) {
      this.particles.spawn(
        'fire',
        enginePos,
        new THREE.Vector3(0, 2.2, 0),
        1,
        { size: 0.6, spread: 0.4, life: 0.9 },
      );
    }
    if (d.fuelTank > 0.6) {
      this.particles.spawn(
        'oil',
        pos.clone().add(new THREE.Vector3(0, -0.2, 0)),
        new THREE.Vector3(0, -0.6, 0),
        1,
        { size: 0.2, spread: 0.3, life: 1.2 },
      );
    }
  }
  /** World positions of every other vehicle on the map, for the minimap. */
  private trafficPositions(): { position: [number, number, number] }[] {
    const frame = this.latestFrame;
    if (!frame) return [];
    const out: { position: [number, number, number] }[] = [];
    for (const v of frame.vehicles) {
      if (v.id === PLAYER_ID) continue;
      out.push({ position: v.position });
    }
    return out;
  }
}

/**
 * Heading of a snapshot quaternion, in the convention the minimap uses: the
 * arrow points along the direction of travel, with 0 pointing up the screen.
 */
function headingOf(q: [number, number, number, number]) {
  const [qx, qy, qz, qw] = q;
  // the body frame is +X forward, +Y up, +Z right
  const forwardX = 1 - 2 * (qy * qy + qz * qz);
  const forwardZ = 2 * (qx * qz - qw * qy);
  return Math.atan2(forwardX, -forwardZ);
}

// ---------------------------------------------------------------------------
// bootstrap
// ---------------------------------------------------------------------------
const game = new Game();
const params = new URLSearchParams(location.search);
if (params.has('quality')) {
  const q = params.get('quality') as QualityTier;
  if (['ultra', 'high', 'medium', 'low', 'mobile'].includes(q)) {
    game.settings.update({ quality: q });
  }
} else if (!localStorage.getItem(QUALITY_LOCK_KEY)) {
  // no tier was picked by hand yet, so the hardware decides
  game.settings.update({ quality: detectQuality() });
}

game.boot().catch((err) => {
  console.error(err);
  const text = document.getElementById('loading-text');
  if (text) text.textContent = `Failed to start: ${err.message}`;
});

export { game, MAP_LIST, formatNumber };

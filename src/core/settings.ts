/**
 * Persisted user settings + key bindings.
 */
import { EventBus } from './events';

export type QualityTier = 'ultra' | 'high' | 'medium' | 'low' | 'mobile';
export type UnitSystem = 'kmh' | 'mph';
export type CameraMode =
  | 'chase'
  | 'closeChase'
  | 'hood'
  | 'bumper'
  | 'cockpit'
  | 'orbit'
  | 'free'
  | 'crash';

export interface Settings {
  quality: QualityTier;
  autoQuality: boolean;
  resolutionScale: number;
  shadows: boolean;
  bloom: boolean;
  motionBlur: boolean;
  antialias: boolean;
  particles: number;
  trafficDensity: number;
  units: UnitSystem;
  masterVolume: number;
  engineVolume: number;
  sfxVolume: number;
  musicVolume: number;
  musicEnabled: boolean;
  cameraMode: CameraMode;
  showFps: boolean;
  showPhysicsStats: boolean;
  invertY: boolean;
  steeringSensitivity: number;
  forceFeedback: boolean;
  vibrations: boolean;
  touchLayout: 'landscape' | 'portrait';
  touchSteering: 'wheel' | 'buttons' | 'tilt';
  assistSteering: boolean;
  keybinds: Record<string, string[]>;
}

export const DEFAULT_KEYBINDS: Record<string, string[]> = {
  steerLeft: ['ArrowLeft', 'KeyA'],
  steerRight: ['ArrowRight', 'KeyD'],
  accelerate: ['ArrowUp', 'KeyW'],
  brake: ['ArrowDown', 'KeyS'],
  handbrake: ['Space'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  clutch: ['KeyC'],
  lookBack: ['KeyB'],
  camera: ['KeyV'],
  horn: ['KeyH'],
  engineToggle: ['KeyI'],
  headlights: ['KeyL'],
  hazards: ['KeyK'],
  lightbar: ['KeyO'],
  reset: ['KeyR'],
  respawn: ['KeyT'],
  repair: ['KeyP'],
  photoMode: ['KeyF'],
  headlightsHigh: ['KeyJ'],
  pause: ['Escape'],
  headlightsOff: ['KeyN'],
  lookLeft: ['KeyZ'],
  lookRight: ['KeyX'],
};

const STORAGE_KEY = 'beamng-web.settings.v1';
/**
 * Marker that remembers that the player picked the quality tier by hand.
 * As long as it is set the automatic detection does not overwrite the
 * choice on the next visit.
 */
export const QUALITY_LOCK_KEY = 'beamng.quality.auto';

export class SettingsStore extends EventBus<{ change: [Settings] }> {
  settings: Settings;

  constructor() {
    super();
    this.settings = {
      quality: 'high',
      autoQuality: true,
      resolutionScale: 1,
      shadows: true,
      bloom: true,
      motionBlur: false,
      antialias: true,
      particles: 1,
      trafficDensity: 1,
      units: 'kmh',
      masterVolume: 0.8,
      engineVolume: 0.9,
      sfxVolume: 1,
      musicVolume: 0.5,
      musicEnabled: false,
      cameraMode: 'chase',
      showFps: false,
      showPhysicsStats: false,
      invertY: false,
      steeringSensitivity: 1,
      forceFeedback: true,
      vibrations: true,
      touchLayout: 'landscape',
      touchSteering: 'wheel',
      assistSteering: false,
      keybinds: structuredClone(DEFAULT_KEYBINDS),
    };
    this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Settings>;
      this.settings = {
        ...this.settings,
        ...parsed,
        keybinds: { ...DEFAULT_KEYBINDS, ...(parsed.keybinds ?? {}) },
      };
    } catch (err) {
      console.warn('[settings] could not load settings', err);
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch (err) {
      console.warn('[settings] could not save settings', err);
    }
  }

  update(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    this.save();
    this.emit('change', this.settings);
  }

  /**
   * Remembers that the quality tier was chosen by hand.  The automatic
   * detection then leaves the tier alone on the next visit.
   */
  lockQuality() {
    try {
      localStorage.setItem(QUALITY_LOCK_KEY, 'manual');
    } catch (err) {
      console.warn('[settings] could not remember the quality tier', err);
    }
  }

  /** Lets the automatic detection pick the tier again on the next visit. */
  unlockQuality() {
    try {
      localStorage.removeItem(QUALITY_LOCK_KEY);
    } catch (err) {
      console.warn('[settings] could not release the quality tier', err);
    }
  }

  setKeybind(action: string, keys: string[]) {
    this.settings.keybinds = { ...this.settings.keybinds, [action]: keys };
    this.save();
    this.emit('change', this.settings);
  }

  resetKeybinds() {
    this.settings.keybinds = structuredClone(DEFAULT_KEYBINDS);
    this.save();
    this.emit('change', this.settings);
  }

  /**
   * Multiplier that converts the simulation speed (m/s) into the unit the
   * player selected.  1 m/s is 3.6 km/h and 2.2369 mph.
   */
  get speedFactor() {
    return this.settings.units === 'mph' ? 3.6 * 0.621371 : 3.6;
  }
  get speedUnit() {
    return this.settings.units === 'mph' ? 'mph' : 'km/h';
  }
}

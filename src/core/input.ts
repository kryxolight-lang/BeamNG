/**
 * Unified input: keyboard + mouse + gamepad + touch.
 *
 * Produces a normalised control state consumed by the physics worker, plus
 * edge-triggered actions for menus (camera cycle, engine start, ...).
 */
import { EventBus } from './events';
import { clamp, moveTowards } from './math';
import type { SettingsStore } from './settings';

export interface ControlState {
  steer: number; // -1 left .. +1 right
  throttle: number; // 0..1
  brake: number; // 0..1
  handbrake: number; // 0..1
  clutch: number; // 0..1
  lookYaw: number; // camera look offset
  lookPitch: number;
}

export interface InputEvents {
  [key: string]: any[];
  action: [string];
  keydown: [string];
  gamepad: [number, string];
}

const DEFAULT_ACTION_KEYS: Record<string, string[]> = {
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
  lookLeft: ['KeyZ'],
  lookRight: ['KeyX'],
};

export class InputManager extends EventBus<InputEvents> {
  readonly control: ControlState = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    clutch: 0,
    lookYaw: 0,
    lookPitch: 0,
  };

  /** Touch/UI overrides - set by the on-screen controls. */
  touchSteer = 0;
  touchThrottle = 0;
  touchBrake = 0;
  touchHandbrake = 0;
  touchActive = false;
  /** Set by the garage / UI sliders so the keyboard does not fight the UI. */
  uiCaptured = false;

  private keys = new Set<string>();
  private prevGamepadButtons: boolean[] = [];
  private gamepadIndex = -1;
  private mouseLook = false;
  private mouseDelta = { x: 0, y: 0 };
  private lastSteer = 0;
  private settings: SettingsStore;

  constructor(settings: SettingsStore) {
    super();
    this.settings = settings;
    this.attach();
  }

  private attach() {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      this.keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      this.emit('keydown', e.code);
      const action = this.actionFor(e.code);
      if (action) this.emit('action', action);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    window.addEventListener('mousemove', (e) => {
      if (!this.mouseLook) return;
      this.mouseDelta.x += e.movementX;
      this.mouseDelta.y += e.movementY;
    });
    window.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement)?.closest?.('canvas')) this.mouseLook = true;
    });
    window.addEventListener('mouseup', () => (this.mouseLook = false));
    window.addEventListener(
      'wheel',
      (e) => {
        if ((e.target as HTMLElement)?.closest?.('canvas')) {
          e.preventDefault();
          this.emit('action', 'zoomIn');
        }
      },
      { passive: false },
    );
    window.addEventListener('gamepadconnected', (e) => {
      this.gamepadIndex = (e as GamepadEvent).gamepad.index;
      this.emit('gamepad', this.gamepadIndex, (e as GamepadEvent).gamepad.id.split('(')[0]);
    });
    window.addEventListener('gamepaddisconnected', (e) => {
      if ((e as GamepadEvent).gamepad.index === this.gamepadIndex) this.gamepadIndex = -1;
    });
  }

  actionFor(code: string): string | null {
    const binds = this.settings.settings.keybinds ?? DEFAULT_ACTION_KEYS;
    for (const [action, keys] of Object.entries(binds)) {
      if (keys.includes(code)) return action;
    }
    return null;
  }

  private down(action: string) {
    const binds = this.settings.settings.keybinds ?? DEFAULT_ACTION_KEYS;
    const keys = binds[action] ?? [];
    for (const k of keys) if (this.keys.has(k)) return true;
    return false;
  }

  isDown(code: string) {
    return this.keys.has(code);
  }

  update(dt: number) {
    const c = this.control;
    if (this.uiCaptured) {
      c.throttle = 0;
      c.brake = 0;
      c.handbrake = 0;
      c.steer = moveTowards(c.steer, 0, dt * 4);
      return;
    }

    let steerTarget = 0;
    if (this.down('steerLeft')) steerTarget -= 1;
    if (this.down('steerRight')) steerTarget += 1;

    let throttle = this.down('accelerate') ? 1 : 0;
    let brake = this.down('brake') ? 1 : 0;
    let handbrake = this.down('handbrake') ? 1 : 0;
    let clutch = this.down('clutch') ? 1 : 0;

    // --- gamepad ------------------------------------------------------------
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = this.gamepadIndex >= 0 ? pads[this.gamepadIndex] : null;
    if (pad && pad.connected) {
      const dead = (v: number) => (Math.abs(v) < 0.12 ? 0 : v);
      const lx = dead(pad.axes[0] ?? 0);
      if (Math.abs(lx) > 0) steerTarget = clamp(steerTarget + lx, -1, 1);
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.02) throttle = Math.max(throttle, rt);
      if (lt > 0.02) brake = Math.max(brake, lt);
      if (pad.buttons[0]?.pressed) handbrake = 1;
      if (pad.buttons[5]?.pressed) throttle = Math.max(throttle, 0.5);

      // edge detection for gamepad buttons mapped to actions
      const map: Record<number, string> = {
        2: 'shiftUp',
        3: 'shiftDown',
        4: 'lookLeft',
        5: 'lookRight',
        9: 'pause',
        8: 'respawn',
        12: 'camera',
        14: 'horn',
      };
      for (const [idxStr, action] of Object.entries(map)) {
        const idx = Number(idxStr);
        const pressed = !!pad.buttons[idx]?.pressed;
        if (pressed && !this.prevGamepadButtons[idx]) this.emit('action', action);
        this.prevGamepadButtons[idx] = pressed;
      }
    }

    // --- touch --------------------------------------------------------------
    if (this.touchActive) {
      if (this.touchSteer !== 0) steerTarget = clamp(steerTarget + this.touchSteer, -1, 1);
      throttle = Math.max(throttle, this.touchThrottle);
      brake = Math.max(brake, this.touchBrake);
      handbrake = Math.max(handbrake, this.touchHandbrake);
    }

    const sens = this.settings.settings.steeringSensitivity;
    // speed sensitive steering: less lock at high speed
    const target = steerTarget * sens;
    const rate = Math.abs(target) > Math.abs(this.lastSteer) ? 6.5 : 9.5;
    c.steer = moveTowards(c.steer, clamp(target, -1, 1), dt * rate * 3);
    if (Math.abs(c.steer) < 0.001) c.steer = 0;
    this.lastSteer = c.steer;

    c.throttle = throttle;
    c.brake = brake;
    c.handbrake = handbrake;
    c.clutch = clutch;

    // look around (keyboard + mouse)
    let yaw = 0;
    if (this.down('lookLeft')) yaw -= 1;
    if (this.down('lookRight')) yaw += 1;
    if (this.down('lookBack')) yaw += 2.6;
    c.lookYaw = yaw;
    c.lookPitch = 0;

    if (this.mouseDelta.x !== 0 || this.mouseDelta.y !== 0) {
      this.mouseDelta.x *= 0.5;
      this.mouseDelta.y *= 0.5;
    }
  }

  consumeMouseDelta() {
    const d = { ...this.mouseDelta };
    this.mouseDelta.x = 0;
    this.mouseDelta.y = 0;
    return d;
  }

  gamepadVibration(duration: number, strong = 0.6, weak = 0.3) {
    if (!this.settings.settings.vibrations) return;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = this.gamepadIndex >= 0 ? pads[this.gamepadIndex] : null;
    const anyVibrate = (pad as unknown as { vibrationActuator?: { playEffect: (t: string, o: object) => Promise<number> } })
      ?.vibrationActuator;
    if (anyVibrate) {
      anyVibrate
        .playEffect('dual-rumble', {
          duration,
          strongMagnitude: strong,
          weakMagnitude: weak,
          startDelay: 0,
        })
        .catch(() => undefined);
    }
  }

  vibrate(pattern: number | number[]) {
    if (!this.settings.settings.vibrations) return;
    if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
  }
}

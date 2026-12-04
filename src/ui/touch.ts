/**
 * On-screen touch controls for phones and tablets.
 *
 * Two steering modes are supported:
 *   - "wheel"   : a virtual steering wheel you drag around
 *   - "buttons" : separate left / right pads
 *   - "tilt"    : the device tilt drives the steering angle
 *
 * The layout switches between a landscape and a portrait arrangement based on
 * the user setting and the actual window size.
 */
import { clamp } from '../core/math';
import type { InputManager } from '../core/input';
import type { SettingsStore } from '../core/settings';

export interface TouchActions {
  shiftUp: () => void;
  shiftDown: () => void;
  camera: () => void;
  horn: () => void;
  handbrakeToggle?: () => void;
}

export class TouchControls {
  private root: HTMLElement;
  private wheel!: HTMLElement;
  private wheelKnob!: HTMLElement;
  private throttle!: HTMLElement;
  private brake!: HTMLElement;
  private handbrake!: HTMLElement;
  private layout = 'landscape';
  private steeringMode: 'wheel' | 'buttons' | 'tilt';
  private wheelPointer = -1;
  private wheelStart = 0;
  private tiltZero: number | null = null;
  private enabled = false;

  constructor(
    private input: InputManager,
    private settings: SettingsStore,
    private actions: TouchActions,
  ) {
    this.root = document.getElementById('touch-controls')!;
    this.layout = this.settings.settings.touchLayout;
    this.steeringMode = this.settings.settings.touchSteering;
    this.settings.on('change', (s) => {
      if (s.touchLayout !== this.layout) {
        this.layout = s.touchLayout;
        this.applyLayout();
      }
      if (s.touchSteering !== this.steeringMode) {
        this.steeringMode = s.touchSteering;
        this.applyLayout();
      }
    });
    this.build();
    window.addEventListener('resize', () => this.applyLayout());
    this.applyLayout();
  }

  private build() {
    this.root.innerHTML = '';

    // ---- steering ----------------------------------------------------------
    const steerWrap = document.createElement('div');
    steerWrap.className = 'tc-steer';
    this.wheel = document.createElement('div');
    this.wheel.className = 'touch-wheel';
    this.wheel.innerHTML = '<div class="rim"></div><div class="spoke"></div>';
    this.wheelKnob = document.createElement('div');
    this.wheelKnob.className = 'touch-knob';
    this.wheel.append(this.wheelKnob);
    steerWrap.append(this.wheel);

    const leftBtn = document.createElement('button');
    leftBtn.className = 'touch-btn steer-left';
    leftBtn.textContent = '◀';
    const rightBtn = document.createElement('button');
    rightBtn.className = 'touch-btn steer-right';
    rightBtn.textContent = '▶';
    steerWrap.append(leftBtn, rightBtn);
    this.root.append(steerWrap);

    // ---- pedals ------------------------------------------------------------
    const pedalWrap = document.createElement('div');
    pedalWrap.className = 'touch-pedals';
    this.brake = document.createElement('button');
    this.brake.className = 'touch-btn pedal brake';
    this.brake.innerHTML = '<span>BRAKE</span>';
    this.throttle = document.createElement('button');
    this.throttle.className = 'touch-btn pedal gas';
    this.throttle.innerHTML = '<span>GAS</span>';
    pedalWrap.append(this.brake, this.throttle);

    const aux = document.createElement('div');
    aux.className = 'touch-aux';
    this.handbrake = document.createElement('button');
    this.handbrake.className = 'touch-btn pedal hand';
    this.handbrake.textContent = 'HAND';
    const shiftUp = document.createElement('button');
    shiftUp.className = 'touch-btn';
    shiftUp.textContent = '▲';
    const shiftDown = document.createElement('button');
    shiftDown.className = 'touch-btn';
    shiftDown.textContent = '▼';
    const cam = document.createElement('button');
    cam.className = 'touch-btn';
    cam.textContent = 'CAM';
    const horn = document.createElement('button');
    horn.className = 'touch-btn';
    horn.textContent = 'HORN';
    aux.append(this.handbrake, shiftUp, shiftDown, cam, horn);
    pedalWrap.append(aux);
    this.root.append(pedalWrap);

    // ---- wiring ------------------------------------------------------------
    this.bindHold(this.throttle, (v) => {
      this.input.touchThrottle = v;
      this.input.touchActive = true;
    });
    this.bindHold(this.brake, (v) => {
      this.input.touchBrake = v;
      this.input.touchActive = true;
    });
    this.bindHold(this.handbrake, (v) => {
      this.input.touchHandbrake = v;
      this.input.touchActive = true;
    });
    this.bindHold(leftBtn, (v) => {
      this.input.touchSteer = -v;
      this.input.touchActive = true;
    });
    this.bindHold(rightBtn, (v) => {
      this.input.touchSteer = v;
      this.input.touchActive = true;
    });

    shiftUp.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.actions.shiftUp();
    });
    shiftDown.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.actions.shiftDown();
    });
    cam.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.actions.camera();
    });
    horn.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.actions.horn();
    });

    // virtual wheel dragging
    this.wheel.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.wheelPointer = ev.pointerId;
      this.wheelStart = ev.clientX;
      this.wheel.setPointerCapture(ev.pointerId);
      this.input.touchActive = true;
    });
    this.wheel.addEventListener('pointermove', (ev) => {
      if (ev.pointerId !== this.wheelPointer) return;
      const dx = ev.clientX - this.wheelStart;
      const steer = clamp(dx / 110, -1, 1);
      this.input.touchSteer = steer;
      this.wheelKnob.style.transform = `translateX(${steer * 46}px) rotate(${steer * 120}deg)`;
    });
    const endWheel = (ev: PointerEvent) => {
      if (ev.pointerId !== this.wheelPointer) return;
      this.wheelPointer = -1;
      this.input.touchSteer = 0;
      this.wheelKnob.style.transform = '';
    };
    this.wheel.addEventListener('pointerup', endWheel);
    this.wheel.addEventListener('pointercancel', endWheel);
  }

  private bindHold(el: HTMLElement, onValue: (v: number) => void) {
    const down = (ev: PointerEvent) => {
      ev.preventDefault();
      el.setPointerCapture(ev.pointerId);
      el.classList.add('active');
      onValue(1);
    };
    const up = (ev: PointerEvent) => {
      ev.preventDefault();
      el.classList.remove('active');
      onValue(0);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', (ev) => {
      if (el.classList.contains('active')) up(ev);
    });
  }

  private applyLayout() {
    const portrait = window.innerHeight > window.innerWidth;
    const usePortrait = this.layout === 'portrait' ? true : portrait;
    this.root.dataset.layout = usePortrait ? 'portrait' : 'landscape';
    this.root.dataset.steer = this.steeringMode;
    this.wheel.style.display = this.steeringMode === 'wheel' ? '' : 'none';
    this.root.classList.toggle('buttons-only', this.steeringMode === 'buttons');
    this.root.classList.toggle('tilt-mode', this.steeringMode === 'tilt');
    if (this.steeringMode === 'tilt') this.enableTilt();
  }

  /** Enables the device orientation steering (iOS needs a permission grant). */
  private enableTilt() {
    const handler = (ev: DeviceOrientationEvent) => {
      const gamma = ev.gamma ?? 0;
      if (this.tiltZero === null) this.tiltZero = gamma;
      const delta = gamma - this.tiltZero;
      this.input.touchSteer = clamp(delta / 28, -1, 1);
      this.input.touchActive = true;
    };
    const anyOrientation = window as unknown as {
      DeviceOrientationEvent?: { requestPermission?: () => Promise<string> };
    };
    if (anyOrientation.DeviceOrientationEvent?.requestPermission) {
      anyOrientation.DeviceOrientationEvent
        .requestPermission()
        .then((state) => {
          if (state === 'granted') window.addEventListener('deviceorientation', handler);
        })
        .catch(() => undefined);
    } else {
      window.addEventListener('deviceorientation', handler);
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.root.classList.toggle('hidden', !enabled);
    if (!enabled) {
      this.input.touchSteer = 0;
      this.input.touchThrottle = 0;
      this.input.touchBrake = 0;
      this.input.touchHandbrake = 0;
      this.input.touchActive = false;
    }
  }

  get isEnabled() {
    return this.enabled;
  }
}

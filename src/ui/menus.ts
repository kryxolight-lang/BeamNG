/**
 * Menus: main menu, pause menu, settings and control rebinding.
 */
import type { EventBus } from '../core/events';
import type { QualityTier, SettingsStore } from '../core/settings';
import { VEHICLES } from '../vehicles/data';
import { MAP_LIST } from '../world/maps';

export interface MenuEvents {
  /** the player picked another map */
  mapChange: [string];
  play: [string];
  garage: [];
  settings: [];
  controls: [];
  resume: [];
  quit: [];
  fullscreen: [];
  replay: [];
  vehicleChange: [string];
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'SPACE',
  ShiftLeft: 'LSHIFT',
  ControlLeft: 'LCTRL',
  Escape: 'ESC',
  Enter: 'ENTER',
};

function keyLabel(code: string) {
  if (KEY_LABELS[code]) return KEY_LABELS[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `NUM ${code.slice(6)}`;
  return code.toUpperCase();
}

export class Menus {
  private overlays: Record<string, HTMLElement>;
  private settingsGrid: HTMLElement;
  private controlsGrid: HTMLElement;
  private vehicleSelect: HTMLSelectElement;
  private garageVehicleSelect: HTMLSelectElement;
  private mapSelect: HTMLSelectElement;
  private mapHint: HTMLElement;
  private preview: HTMLElement;
  private listening = false;

  constructor(
    private settings: SettingsStore,
    private events: EventBus<MenuEvents>,
  ) {
    this.overlays = {
      menu: document.getElementById('menu')!,
      pause: document.getElementById('pause')!,
      settings: document.getElementById('settings')!,
      controls: document.getElementById('controls')!,
      garage: document.getElementById('garage')!,
    };
    this.settingsGrid = document.getElementById('settings-grid')!;
    this.controlsGrid = document.getElementById('controls-grid')!;
    this.vehicleSelect = document.getElementById('menu-vehicle') as HTMLSelectElement;
    this.garageVehicleSelect = document.getElementById('garage-vehicle') as HTMLSelectElement;
    this.mapSelect = document.getElementById('menu-map') as HTMLSelectElement;
    this.mapHint = document.getElementById('map-hint')!;
    this.preview = document.getElementById('vehicle-preview')!;

    this.buildVehicleSelects();
    this.buildMapSelect();
    this.buildSettings();
    this.buildControls();
    this.wireButtons();
  }

  private buildVehicleSelects() {
    for (const select of [this.vehicleSelect, this.garageVehicleSelect]) {
      select.innerHTML = '';
      for (const v of VEHICLES) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = `${v.name} — ${v.className}`;
        select.append(opt);
      }
    }
    const current = localStorage.getItem('beamng.vehicle') ?? VEHICLES[0].id;
    this.vehicleSelect.value = current;
    this.garageVehicleSelect.value = current;
    this.updatePreview(current);

    this.vehicleSelect.addEventListener('change', () => {
      localStorage.setItem('beamng.vehicle', this.vehicleSelect.value);
      this.garageVehicleSelect.value = this.vehicleSelect.value;
      this.updatePreview(this.vehicleSelect.value);
      this.events.emit('vehicleChange', this.vehicleSelect.value);
    });
    this.garageVehicleSelect.addEventListener('change', () => {
      localStorage.setItem('beamng.vehicle', this.garageVehicleSelect.value);
      this.vehicleSelect.value = this.garageVehicleSelect.value;
      this.updatePreview(this.garageVehicleSelect.value);
      this.events.emit('vehicleChange', this.garageVehicleSelect.value);
    });
  }

  /** Fills the list of the maps the player can drive on. */
  private buildMapSelect() {
    this.mapSelect.innerHTML = '';
    for (const m of MAP_LIST) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.name} — ${m.location}`;
      this.mapSelect.append(opt);
    }
    const current = localStorage.getItem('beamng.map') ?? MAP_LIST[0].id;
    this.mapSelect.value = MAP_LIST.some((m) => m.id === current) ? current : MAP_LIST[0].id;
    this.updateMapHint(this.mapSelect.value);
    this.mapSelect.addEventListener('change', () => {
      localStorage.setItem('beamng.map', this.mapSelect.value);
      this.updateMapHint(this.mapSelect.value);
      this.events.emit('mapChange', this.mapSelect.value);
    });
  }

  /** The map that is picked in the menu. */
  get selectedMap(): string {
    return this.mapSelect.value;
  }

  private updateMapHint(id: string) {
    const map = MAP_LIST.find((m) => m.id === id);
    this.mapHint.textContent = map ? map.description : '';
  }

  updatePreview(vehicleId: string) {
    const v = VEHICLES.find((x) => x.id === vehicleId);
    if (!v) return;
    const stats = this.preview.querySelector('.vp-stats')!;
    const rows: [string, number, number][] = [
      ['Power', v.stats.power, 700],
      ['Torque', v.stats.torque, 900],
      ['Mass', v.stats.mass, 11000],
      ['Top speed', v.stats.topSpeed, 340],
      ['0-100', v.stats.accel, 26],
      ['Handling', v.stats.handling, 100],
      ['Braking', v.stats.braking, 100],
    ];
    stats.innerHTML = '';
    for (const [label, value, max] of rows) {
      const labelEl = document.createElement('span');
      labelEl.textContent = label;
      const wrap = document.createElement('div');
      const val = document.createElement('b');
      val.textContent = String(value);
      const bar = document.createElement('div');
      bar.className = 'stat-bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.min(100, (value / max) * 100)}%`;
      bar.append(fill);
      wrap.append(val, bar);
      stats.append(labelEl, wrap);
    }
    this.preview.querySelector('.vp-name')!.textContent = v.name;
    this.preview.querySelector('.vp-class')!.textContent = `${v.brand} · ${v.className}`;
    const hint = document.getElementById('menu-hint');
    if (hint) hint.textContent = v.description;
  }

  private buildSettings() {
    const s = this.settings.settings;
    const grid = this.settingsGrid;
    grid.innerHTML = '';

    const section = (title: string) => {
      const h = document.createElement('div');
      h.className = 'setting';
      const l = document.createElement('label');
      l.textContent = title;
      h.append(l);
      grid.append(h);
    };

    const slider = (
      label: string,
      value: number,
      min: number,
      max: number,
      step: number,
      format: (v: number) => string,
      onChange: (v: number) => void,
    ) => {
      const wrap = document.createElement('div');
      wrap.className = 'setting';
      const lab = document.createElement('label');
      lab.textContent = label;
      const row = document.createElement('div');
      row.className = 'row';
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(value);
      const val = document.createElement('span');
      val.className = 'value';
      val.textContent = format(value);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        val.textContent = format(v);
        onChange(v);
      });
      row.append(input, val);
      wrap.append(lab, row);
      grid.append(wrap);
    };

    const toggle = (label: string, value: boolean, onChange: (v: boolean) => void) => {
      const wrap = document.createElement('div');
      wrap.className = 'setting';
      const lab = document.createElement('label');
      lab.textContent = label;
      const row = document.createElement('div');
      row.className = 'row';
      const sw = document.createElement('div');
      sw.className = `switch${value ? ' on' : ''}`;
      sw.addEventListener('click', () => {
        const next = !sw.classList.contains('on');
        sw.classList.toggle('on', next);
        onChange(next);
      });
      row.append(sw);
      wrap.append(lab, row);
      grid.append(wrap);
    };

    const select = <T extends string>(
      label: string,
      value: T,
      options: { value: T; label: string }[],
      onChange: (v: T) => void,
    ) => {
      const wrap = document.createElement('div');
      wrap.className = 'setting';
      const lab = document.createElement('label');
      lab.textContent = label;
      const sel = document.createElement('select');
      for (const o of options) {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        sel.append(opt);
      }
      sel.value = value;
      sel.addEventListener('change', () => onChange(sel.value as T));
      wrap.append(lab, sel);
      grid.append(wrap);
    };

    section('Graphics');
    select<QualityTier>(
      'Quality',
      s.quality,
      [
        { value: 'ultra', label: 'Ultra' },
        { value: 'high', label: 'High' },
        { value: 'medium', label: 'Medium' },
        { value: 'low', label: 'Low' },
        { value: 'mobile', label: 'Mobile' },
      ],
      (v) => {
        this.settings.update({ quality: v });
        this.settings.lockQuality();
      },
    );
    toggle('Auto quality', s.autoQuality, (v) => {
      this.settings.update({ autoQuality: v });
      // with the automatic quality on, the tier belongs to the game again
      if (v) this.settings.unlockQuality();
    });
    slider('Resolution', s.resolutionScale, 0.5, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ resolutionScale: v }),
    );
    toggle('Bloom', s.bloom, (v) => this.settings.update({ bloom: v }));
    toggle('Shadows', s.shadows, (v) => this.settings.update({ shadows: v }));
    toggle('Antialiasing', s.antialias, (v) => this.settings.update({ antialias: v }));
    slider('Particle density', s.particles, 0.2, 1.6, 0.1, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ particles: v }),
    );

    section('Audio');
    slider('Master', s.masterVolume, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ masterVolume: v }),
    );
    slider('Engine', s.engineVolume, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ engineVolume: v }),
    );
    slider('Effects', s.sfxVolume, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ sfxVolume: v }),
    );
    slider('Music', s.musicVolume, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ musicVolume: v }),
    );
    toggle('Music', s.musicEnabled, (v) => this.settings.update({ musicEnabled: v }));

    section('Gameplay');
    select(
      'Units',
      s.units,
      [
        { value: 'kmh', label: 'km/h' },
        { value: 'mph', label: 'mph' },
      ],
      (v) => this.settings.update({ units: v }),
    );
    slider('Steering speed', s.steeringSensitivity, 0.3, 2, 0.05, (v) => `${v.toFixed(2)}x`, (v) =>
      this.settings.update({ steeringSensitivity: v }),
    );
    toggle('Vibrations', s.vibrations, (v) => this.settings.update({ vibrations: v }));
    toggle('Force feedback', s.forceFeedback, (v) => this.settings.update({ forceFeedback: v }));
    slider('Traffic density', s.trafficDensity, 0, 1.5, 0.1, (v) => `${Math.round(v * 100)}%`, (v) =>
      this.settings.update({ trafficDensity: v }),
    );
    toggle('Show FPS', s.showFps, (v) => this.settings.update({ showFps: v }));
    toggle('Physics stats', s.showPhysicsStats, (v) => this.settings.update({ showPhysicsStats: v }));
  }

  private buildControls() {
    const grid = this.controlsGrid;
    grid.innerHTML = '';
    const binds = this.settings.settings.keybinds;
    const labels: Record<string, string> = {
      steerLeft: 'Steer left',
      steerRight: 'Steer right',
      accelerate: 'Accelerate',
      brake: 'Brake / reverse',
      handbrake: 'Handbrake',
      shiftUp: 'Shift up',
      shiftDown: 'Shift down',
      clutch: 'Clutch',
      lookBack: 'Look behind',
      lookLeft: 'Look left',
      lookRight: 'Look right',
      camera: 'Change camera',
      horn: 'Horn',
      engineToggle: 'Engine start / stop',
      headlights: 'Headlights',
      headlightsHigh: 'High beam',
      hazards: 'Hazards',
      lightbar: 'Light bar',
      reset: 'Reset vehicle',
      respawn: 'Respawn at start',
      repair: 'Repair vehicle',
      photoMode: 'Photo mode',
      pause: 'Pause',
    };
    for (const [action, label] of Object.entries(labels)) {
      const row = document.createElement('div');
      row.className = 'control-row';
      const name = document.createElement('span');
      name.textContent = label;
      const keys = binds[action] ?? [];
      const btn = document.createElement('button');
      btn.className = 'keybind';
      btn.textContent = keys.map(keyLabel).join(' / ') || '—';
      btn.addEventListener('click', () => {
        if (this.listening) return;
        this.listening = true;
        btn.classList.add('listening');
        btn.textContent = 'press a key…';
        const handler = (ev: KeyboardEvent) => {
          ev.preventDefault();
          ev.stopPropagation();
          window.removeEventListener('keydown', handler, true);
          this.listening = false;
          btn.classList.remove('listening');
          if (ev.code === 'Escape') {
            btn.textContent = keys.map(keyLabel).join(' / ') || '—';
            return;
          }
          this.settings.setKeybind(action, [ev.code]);
          btn.textContent = keyLabel(ev.code);
        };
        window.addEventListener('keydown', handler, true);
      });
      row.append(name, btn);
      grid.append(row);
    }
  }

  refreshControls() {
    this.buildControls();
  }

  private wireButtons() {
    document.body.addEventListener('click', (ev) => {
      const target = (ev.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
      if (!target) return;
      const action = target.dataset.action!;
      switch (action) {
        case 'play':
          this.events.emit('play', 'freeroam');
          break;
        case 'play-crash':
          this.events.emit('play', 'crash');
          break;
        case 'play-drift':
          this.events.emit('play', 'drift');
          break;
        case 'play-trial':
          this.events.emit('play', 'timetrial');
          break;
        case 'play-challenge':
          this.events.emit('play', 'challenge');
          break;
        case 'garage':
          this.events.emit('garage');
          break;
        case 'garage-test':
          this.events.emit('garage');
          break;
        case 'settings':
          this.show('settings');
          break;
        case 'settings-close':
          this.hide('settings');
          break;
        case 'controls':
          this.show('controls');
          break;
        case 'controls-close':
          this.hide('controls');
          break;
        case 'reset-binds':
          this.settings.resetKeybinds();
          this.refreshControls();
          break;
        case 'resume':
          this.events.emit('resume');
          break;
        case 'quit':
          this.events.emit('quit');
          break;
        case 'fullscreen':
          this.events.emit('fullscreen');
          break;
        case 'replay':
          this.events.emit('replay');
          break;
        default:
          break;
      }
    });
  }

  show(name: string) {
    this.overlays[name]?.classList.remove('hidden');
  }

  hide(name: string) {
    this.overlays[name]?.classList.add('hidden');
  }

  hideAll() {
    for (const key of Object.keys(this.overlays)) this.hide(key);
  }

  isOpen(name: string) {
    return !this.overlays[name]?.classList.contains('hidden');
  }

  get anyOpen() {
    return Object.values(this.overlays).some((o) => !o.classList.contains('hidden'));
  }

  get currentVehicle() {
    return this.vehicleSelect.value;
  }

  setVehicle(id: string) {
    this.vehicleSelect.value = id;
    this.garageVehicleSelect.value = id;
    this.updatePreview(id);
  }
}

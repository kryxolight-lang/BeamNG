/**
 * HUD: gauge cluster, damage diagram, minimap, objectives, drift score and
 * notifications.
 */
import { clamp, clamp01, formatNumber } from '../core/math';
import type { DamageState, VehicleSnapshot } from '../physics/types';
import type { MapDefinition } from '../world/maps';
import type { DriftState } from '../game/drift';

export interface HudFlags {
  abs: boolean;
  traction: boolean;
  stability: boolean;
  handbrake: boolean;
  parking: boolean;
  engine: boolean;
  oil: boolean;
  battery: boolean;
  fuel: boolean;
  temperature: boolean;
  lights: boolean;
  hazards: boolean;
}

export interface HudData {
  speed: number;
  rpm: number;
  redline: number;
  gear: number;
  gearLabel: string;
  damage: DamageState;
  flags: HudFlags;
  fuel: number;
  temperature: number;
  boost: number;
  engineOn: boolean;
  wheelDamage: number[];
  wheelFlat: boolean[];
}

const ZONE_COLORS = {
  ok: '#3ecf6a',
  light: '#f2c14a',
  heavy: '#ff8b1f',
  critical: '#ff3b2f',
};

function damageColor(d: number): string {
  if (d < 0.08) return ZONE_COLORS.ok;
  if (d < 0.32) return ZONE_COLORS.light;
  if (d < 0.62) return ZONE_COLORS.heavy;
  return ZONE_COLORS.critical;
}

export class Hud {
  readonly root: HTMLElement;
  private gauges: HTMLCanvasElement;
  private damageCanvas: HTMLCanvasElement;
  private minimap: HTMLCanvasElement;
  private speedValue: HTMLElement;
  private speedUnit: HTMLElement;
  private objectiveList: HTMLElement;
  private notificationBox: HTMLElement;
  private locationLabel: HTMLElement;
  private driftPanel: HTMLElement;
  private driftScore: HTMLElement;
  private driftMultiplier: HTMLElement;
  private driftAngle: HTMLElement;
  private driftGoals: HTMLElement;
  private fpsOverlay: HTMLElement;
  private gctx: CanvasRenderingContext2D;
  private dctx: CanvasRenderingContext2D;
  private mctx: CanvasRenderingContext2D;
  private mapData: MapDefinition | null = null;
  private unitFactor = 1;
  private unitLabel = 'km/h';
  private notifications: { text: string; kind: string; life: number }[] = [];

  constructor() {
    this.root = document.getElementById('hud')!;
    this.gauges = document.getElementById('gauges') as HTMLCanvasElement;
    this.damageCanvas = document.getElementById('damage-diagram') as HTMLCanvasElement;
    this.minimap = document.getElementById('minimap') as HTMLCanvasElement;
    this.speedValue = document.getElementById('speed-value')!;
    this.speedUnit = document.getElementById('speed-unit')!;
    this.objectiveList = document.getElementById('objective-list')!;
    this.notificationBox = document.getElementById('notifications')!;
    this.locationLabel = document.getElementById('location-label')!;
    this.driftPanel = document.getElementById('drift-panel')!;
    this.driftScore = document.getElementById('drift-score')!;
    this.driftMultiplier = document.getElementById('drift-multiplier')!;
    this.driftAngle = document.getElementById('drift-angle')!;
    this.driftGoals = document.getElementById('drift-goals')!;
    this.fpsOverlay = document.getElementById('fps-overlay')!;
    this.gctx = this.gauges.getContext('2d')!;
    this.dctx = this.damageCanvas.getContext('2d')!;
    this.mctx = this.minimap.getContext('2d')!;
  }

  setUnits(factor: number, label: string) {
    this.unitFactor = factor;
    this.unitLabel = label;
  }

  setMap(map: MapDefinition) {
    this.mapData = map;
    this.locationLabel.textContent = map.location;
  }

  showDriftPanel(show: boolean) {
    this.driftPanel.classList.toggle('hidden', !show);
  }

  notify(text: string, kind: 'info' | 'good' | 'bad' | 'default' = 'default') {
    this.notifications.push({ text, kind, life: 3.4 });
    if (this.notifications.length > 5) this.notifications.shift();
  }

  setObjectives(objectives: { text: string; progress: number; target: number; done: boolean }[]) {
    this.objectiveList.innerHTML = '';
    for (const o of objectives) {
      const li = document.createElement('li');
      if (o.done) li.classList.add('done');
      const label = document.createElement('span');
      label.textContent = o.text;
      const prog = document.createElement('span');
      prog.className = 'obj-progress';
      prog.textContent =
        o.target > 1000
          ? `${formatNumber(Math.min(o.progress, o.target))} / ${formatNumber(o.target)}`
          : `${Math.min(Math.round(o.progress), Math.round(o.target))} / ${Math.round(o.target)}`;
      li.append(label, prog);
      this.objectiveList.append(li);
    }
  }

  setFps(text: string | null) {
    if (!text) {
      this.fpsOverlay.classList.add('hidden');
      return;
    }
    this.fpsOverlay.classList.remove('hidden');
    this.fpsOverlay.textContent = text;
  }

  update(dt: number, data: HudData, drift: DriftState | null) {
    this.drawGauges(data);
    this.drawDamage(data);
    this.speedValue.textContent = String(Math.round(Math.abs(data.speed) * this.unitFactor));
    this.speedUnit.textContent = this.unitLabel;

    if (drift) {
      this.driftScore.textContent = formatNumber(drift.score);
      this.driftMultiplier.textContent = `x${drift.multiplier.toFixed(1)}`;
      this.driftAngle.textContent = `${Math.round((drift.currentAngle * 180) / Math.PI)}°`;
      this.driftGoals.innerHTML = '';
      drift.goals.forEach((g, i) => {
        const span = document.createElement('span');
        span.textContent = formatNumber(g);
        if (i < drift.goalIndex) span.classList.add('reached');
        this.driftGoals.append(span);
      });
    }

    // notifications
    for (let i = this.notifications.length - 1; i >= 0; i--) {
      this.notifications[i].life -= dt;
      if (this.notifications[i].life <= 0) this.notifications.splice(i, 1);
    }
    const wanted = this.notifications.map((n) => n.text).join('|');
    if (wanted !== this.lastNotificationKey) {
      this.lastNotificationKey = wanted;
      this.notificationBox.innerHTML = '';
      for (const n of this.notifications) {
        const div = document.createElement('div');
        div.className = `notification ${n.kind === 'default' ? '' : n.kind}`;
        div.textContent = n.text;
        this.notificationBox.append(div);
      }
    }
  }

  private lastNotificationKey = '';

  /** ---------------- gauge cluster ---------------- */
  /**
   * The gauge cluster.
   *
   * It follows the cluster of the real game: a big tachometer with the
   * speed in a panel that sits on top of it, the gear below the speed and
   * the warning lights along the bottom.
   */
  private drawGauges(data: HudData) {
    const ctx = this.gctx;
    const w = this.gauges.width;
    const h = this.gauges.height;
    ctx.clearRect(0, 0, w, h);

    const speed = Math.abs(data.speed) * this.unitFactor;

    // ------------------------------------------------------- tachometer ---
    const cx = 300;
    const cy = 116;
    const r = 96;
    const start = Math.PI * 0.75;
    const end = Math.PI * 2.25;
    const maxRpm = Math.max(1000 * Math.round((data.redline * 1.12) / 1000), 8000);
    const t = clamp01(data.rpm / maxRpm);
    const redFrac = clamp01(data.redline / maxRpm);

    // the face of the dial
    const face = ctx.createRadialGradient(cx, cy - 34, 6, cx, cy, r + 16);
    face.addColorStop(0, 'rgba(34,38,47,0.94)');
    face.addColorStop(0.72, 'rgba(17,20,26,0.94)');
    face.addColorStop(1, 'rgba(8,10,13,0.94)');
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // the track of the dial
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, start, end);
    ctx.stroke();
    // the red line
    ctx.strokeStyle = '#ff3b2f';
    ctx.beginPath();
    ctx.arc(cx, cy, r, start + (end - start) * redFrac, end);
    ctx.stroke();
    // the value
    ctx.strokeStyle = t > redFrac ? '#ff4436' : '#f2f5f9';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 5, start, start + (end - start) * t);
    ctx.stroke();

    // the ticks of the dial, numbered in thousands of revolutions
    const steps = 8;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const a = start + (end - start) * frac;
      const over = frac > redFrac;
      const inner = r - 15;
      const outer = r - 6;
      ctx.strokeStyle = over ? '#ff4436' : 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
      ctx.stroke();
      // the numbers of the dial
      const label = Math.max(1, Math.round((maxRpm * frac) / 1000));
      ctx.fillStyle = over ? '#ff6a5a' : 'rgba(233,237,243,0.82)';
      ctx.font = '700 12px Inter, system-ui, sans-serif';
      ctx.fillText(
        String(label),
        cx + Math.cos(a) * (r - 31),
        cy + Math.sin(a) * (r - 31),
      );
    }

    // the needle
    const na = start + (end - start) * t;
    ctx.strokeStyle = t > redFrac ? '#ff4436' : '#ff6a2a';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(na) * 14, cy - Math.sin(na) * 14);
    ctx.lineTo(cx + Math.cos(na) * (r - 20), cy + Math.sin(na) * (r - 20));
    ctx.stroke();
    ctx.fillStyle = '#232830';
    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // the revolutions in the middle of the dial
    ctx.textAlign = 'center';
    ctx.fillStyle = '#eef2f7';
    ctx.font = '800 26px Inter, system-ui, sans-serif';
    ctx.fillText(String(Math.round(data.rpm)), cx, cy + 46);
    ctx.fillStyle = '#8b93a1';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.fillText('RPM', cx, cy + 60);

    // ------------------------------------------------------- speed panel ---
    const px = 124;
    const py = 40;
    const pw = 126;
    const ph = 104;
    ctx.beginPath();
    ctx.moveTo(px + 14, py);
    ctx.lineTo(px + pw, py);
    ctx.lineTo(px + pw, py + ph - 14);
    ctx.lineTo(px + pw - 14, py + ph);
    ctx.lineTo(px, py + ph);
    ctx.lineTo(px, py + 14);
    ctx.closePath();
    const panel = ctx.createLinearGradient(px, py, px, py + ph);
    panel.addColorStop(0, 'rgba(20,23,29,0.95)');
    panel.addColorStop(1, 'rgba(9,11,14,0.95)');
    ctx.fillStyle = panel;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // the speed
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f4f7fb';
    ctx.font = '800 54px Inter, system-ui, sans-serif';
    ctx.fillText(String(Math.round(speed)), px + pw / 2, py + 62);
    ctx.fillStyle = '#98a1b0';
    ctx.font = '700 12px Inter, system-ui, sans-serif';
    ctx.fillText(this.unitLabel.toUpperCase(), px + pw / 2, py + 84);

    // the gear
    const gearText = data.gearLabel || 'N';
    const gx = px + pw / 2 - 19;
    const gy = py + ph + 8;
    ctx.fillStyle = 'rgba(12,14,18,0.92)';
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, gx, gy, 38, 42, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = gearText === 'R' ? '#ff4436' : '#ff8b1f';
    ctx.font = '800 30px Inter, system-ui, sans-serif';
    ctx.fillText(gearText, gx + 19, gy + 31);
    ctx.fillStyle = '#7d8797';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.fillText('GEAR', gx + 19, gy + 56);

    // ------------------------------------------------------ warning lights -
    const lights: [string, boolean, string][] = [
      ['ABS', data.flags.abs, '#39d0ff'],
      ['TC', data.flags.traction, '#39d0ff'],
      ['ESP', data.flags.stability, '#39d0ff'],
      ['P', data.flags.parking, '#ff8b1f'],
      ['ENG', data.flags.engine, '#ff4436'],
      ['OIL', data.flags.oil, '#ff8b1f'],
      ['BAT', data.flags.battery, '#ff8b1f'],
      ['FUEL', data.flags.fuel, '#ff8b1f'],
      ['TEMP', data.flags.temperature, '#ff4436'],
      ['LAMP', data.flags.lights, '#e9edf3'],
      ['HAZ', data.flags.hazards, '#ff8b1f'],
    ];
    const lightY = h - 22;
    const lightX0 = 126;
    const lightStep = (w - lightX0 - 10) / lights.length;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 8px Inter, system-ui, sans-serif';
    lights.forEach((l, i) => {
      const x = lightX0 + i * lightStep + lightStep / 2;
      ctx.fillStyle = l[1] ? l[2] : 'rgba(255,255,255,0.10)';
      ctx.beginPath();
      ctx.arc(x, lightY - 6, 5, 0, Math.PI * 2);
      ctx.fill();
      if (l[1]) {
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.beginPath();
        ctx.arc(x, lightY - 6, 8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = l[1] ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.26)';
      ctx.fillText(l[0], x, lightY + 16);
    });

    // ----------------------------------------------------- fuel + temperature
    const barY = h - 40;
    const barW = 104;
    ctx.textAlign = 'left';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#7d8797';
    ctx.fillText('FUEL', 12, barY - 5);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(12, barY, barW, 6);
    ctx.fillStyle = data.fuel < 0.15 ? '#ff4436' : '#46d16a';
    ctx.fillRect(12, barY, barW * clamp01(data.fuel), 6);

    ctx.fillStyle = '#7d8797';
    ctx.fillText('TEMP', 12, barY + 19);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(12, barY + 24, barW, 6);
    const temp = clamp01((data.temperature - 0.2) / 0.8);
    ctx.fillStyle = temp > 0.75 ? '#ff4436' : temp > 0.5 ? '#f2c14a' : '#39d0ff';
    ctx.fillRect(12, barY + 24, barW * temp, 6);

    // the boost of a turbo engine
    if (data.boost > 0.01) {
      ctx.fillStyle = 'rgba(57,208,255,0.9)';
      ctx.fillRect(12, barY + 44, barW * clamp01(data.boost), 4);
    }
  }

  private drawDamage(data: HudData) {
    const ctx = this.dctx;
    const w = this.damageCanvas.width;
    const h = this.damageCanvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.save();
    roundRect(ctx, 4, 4, w - 8, h - 8, 16);
    ctx.fillStyle = 'rgba(14,17,22,0.76)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const cx = w / 2;
    const top = 34;
    const carH = h - 74;
    const carW = 66;

    // car body outline
    const bodyPath = () => {
      ctx.beginPath();
      ctx.moveTo(cx, top);
      ctx.bezierCurveTo(cx + carW * 0.42, top + 4, cx + carW * 0.5, top + carH * 0.3, cx + carW * 0.5, top + carH * 0.42);
      ctx.lineTo(cx + carW * 0.5, top + carH * 0.62);
      ctx.bezierCurveTo(cx + carW * 0.5, top + carH * 0.86, cx + carW * 0.4, top + carH, cx, top + carH);
      ctx.bezierCurveTo(cx - carW * 0.4, top + carH, cx - carW * 0.5, top + carH * 0.86, cx - carW * 0.5, top + carH * 0.62);
      ctx.lineTo(cx - carW * 0.5, top + carH * 0.42);
      ctx.bezierCurveTo(cx - carW * 0.5, top + carH * 0.3, cx - carW * 0.42, top + 4, cx, top);
      ctx.closePath();
    };

    // zone fills
    const zones: [number, number, number, number, number][] = [
      // x, y, w, h, damage
      [cx - carW * 0.34, top + 4, carW * 0.68, carH * 0.19, data.damage.front], // nose
      [cx - carW * 0.34, top + carH * 0.81, carW * 0.68, carH * 0.17, data.damage.rear], // tail
      [cx - carW * 0.5, top + carH * 0.26, carW * 0.16, carH * 0.4, data.damage.left], // left side
      [cx + carW * 0.34, top + carH * 0.26, carW * 0.16, carH * 0.4, data.damage.right], // right side
      [cx - carW * 0.22, top + carH * 0.28, carW * 0.44, carH * 0.26, data.damage.roof], // roof
    ];
    for (const [x, y, zw, zh, d] of zones) {
      ctx.fillStyle = damageColor(d);
      ctx.globalAlpha = 0.22 + d * 0.6;
      ctx.fillRect(x, y, zw, zh);
    }
    ctx.globalAlpha = 1;

    bodyPath();
    ctx.strokeStyle = 'rgba(230,238,246,0.85)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // greenhouse
    ctx.beginPath();
    ctx.moveTo(cx - carW * 0.2, top + carH * 0.3);
    ctx.lineTo(cx + carW * 0.2, top + carH * 0.3);
    ctx.lineTo(cx + carW * 0.17, top + carH * 0.54);
    ctx.lineTo(cx - carW * 0.17, top + carH * 0.54);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(180,200,220,0.5)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // wheels
    const wheelPos: [number, number][] = [
      [cx - carW * 0.56, top + carH * 0.2],
      [cx + carW * 0.56, top + carH * 0.2],
      [cx - carW * 0.56, top + carH * 0.78],
      [cx + carW * 0.56, top + carH * 0.78],
    ];
    for (let i = 0; i < 4; i++) {
      const [wx, wy] = wheelPos[i];
      const dmg = data.wheelDamage[i] ?? 0;
      ctx.fillStyle = data.wheelFlat[i] ? '#ff3b2f' : damageColor(dmg);
      ctx.globalAlpha = 0.35 + dmg * 0.6;
      roundRect(ctx, wx - 7, wy - 11, 14, 22, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // component list
    const comps: [string, number][] = [
      ['ENG', data.damage.engine],
      ['RAD', data.damage.radiator],
      ['TRN', data.damage.transmission],
      ['SUS', data.damage.suspension],
      ['BRK', data.damage.brakes],
      ['STR', data.damage.steering],
      ['FUEL', data.damage.fuelTank],
      ['EXH', data.damage.exhaust],
      ['LGT', data.damage.lights],
      ['WIN', data.damage.windows],
    ];
    ctx.font = '700 8px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    comps.forEach((c, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 12 + col * 96;
      const y = 22 + row * 12;
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillText(c[0], x, y);
      ctx.fillStyle = damageColor(c[1]);
      ctx.fillRect(x + 24, y - 6, 52, 5);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x + 24, y - 6, 52, 5);
      ctx.fillStyle = damageColor(c[1]);
      ctx.fillRect(x + 24, y - 6, 52 * clamp01(c[1]), 5);
    });

    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.fillText('DAMAGE', cx, h - 14);
  }

  /** ---------------- minimap ---------------- */
  drawMinimap(
    playerPos: [number, number, number],
    heading: number,
    traffic: { position: [number, number, number] }[],
    zoom = 1,
  ) {
    const ctx = this.mctx;
    const w = this.minimap.width;
    const h = this.minimap.height;
    ctx.clearRect(0, 0, w, h);
    const map = this.mapData;
    if (!map) return;

    const range = 260 / zoom;
    const scale = w / (range * 2);
    const cx = w / 2;
    const cy = h / 2;
    const toX = (x: number) => cx + (x - playerPos[0]) * scale;
    const toY = (z: number) => cy + (z - playerPos[2]) * scale;

    ctx.save();
    roundRect(ctx, 0, 0, w, h, 14);
    ctx.clip();
    ctx.fillStyle = 'rgba(10,13,17,0.85)';
    ctx.fillRect(0, 0, w, h);

    // roads
    if (map.roads.length) {
      ctx.strokeStyle = 'rgba(120,140,165,0.75)';
      ctx.lineCap = 'round';
      for (const road of map.roads) {
        ctx.beginPath();
        road.points.forEach((p, i) => {
          const x = toX(p[0]);
          const y = toY(p[1]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.lineWidth = Math.max(1.5, road.width * scale * 0.7);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(200,215,230,0.28)';
      ctx.lineWidth = 1;
      for (const road of map.roads) {
        ctx.beginPath();
        road.points.forEach((p, i) => {
          const x = toX(p[0]);
          const y = toY(p[1]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
    }

    // landmarks
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '600 8px Inter, system-ui, sans-serif';
    for (const lm of map.landmarks) {
      const x = toX(lm.x);
      const y = toY(lm.z);
      if (x < -20 || x > w + 20 || y < -20 || y > h + 20) continue;
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(lm.label, x + 5, y + 3);
    }

    // traffic
    ctx.fillStyle = 'rgba(120,200,255,0.85)';
    for (const t of traffic) {
      const x = toX(t.position[0]);
      const y = toY(t.position[2]);
      if (x < 0 || x > w || y < 0 || y > h) continue;
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }

    // player arrow
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(heading);
    ctx.fillStyle = '#ff5a1f';
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.restore();

    // border
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    roundRect(ctx, 0.5, 0.5, w - 1, h - 1, 14);
    ctx.stroke();
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function snapshotToHud(
  snapshot: VehicleSnapshot,
  flags: HudFlags,
  speedFactor: number,
): HudData {
  const d = snapshot.damage;
  return {
    speed: snapshot.speed * speedFactor,
    rpm: snapshot.rpm,
    redline: 7000,
    gear: snapshot.gear,
    gearLabel:
      snapshot.gear < 0 ? 'R' : snapshot.gear === 0 ? 'N' : String(snapshot.gear),
    damage: d,
    flags,
    fuel: snapshot.fuel,
    temperature: snapshot.temperature,
    boost: snapshot.boost,
    engineOn: snapshot.engineOn,
    wheelDamage: snapshot.wheels.map((w) => w.damage),
    wheelFlat: snapshot.wheels.map((w) => w.flat),
  };
}

export { clamp };

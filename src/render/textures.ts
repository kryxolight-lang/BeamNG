/**
 * Procedurally generated textures (canvas based) - no external assets needed.
 */
import * as THREE from 'three';

const cache = new Map<string, THREE.Texture>();

function makeCanvas(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

function toTexture(canvas: HTMLCanvasElement, repeat = 1, repeatY = repeat, srgb = true) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeatY);
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function noiseOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number, scale = 1) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const n =
        (Math.random() - 0.5) * amount +
        (Math.sin(x * 0.09 * scale) + Math.sin(y * 0.11 * scale)) * amount * 0.25;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function asphaltTexture(): THREE.Texture {
  const key = 'asphalt';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#3a3a3d';
  ctx.fillRect(0, 0, 256, 256);
  // aggregate speckle
  for (let i = 0; i < 5200; i++) {
    const g = 40 + Math.random() * 60;
    ctx.fillStyle = `rgba(${g},${g},${g + 3},${0.25 + Math.random() * 0.4})`;
    const s = 1 + Math.random() * 2.2;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, s, s);
  }
  // patches / repairs
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = `rgba(30,30,34,${0.12 + Math.random() * 0.2})`;
    const w = 20 + Math.random() * 60;
    const h = 14 + Math.random() * 50;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, w, h);
  }
  noiseOverlay(ctx, 256, 256, 14);
  const tex = toTexture(canvas, 1, 1);
  cache.set(key, tex);
  return tex;
}

export function asphaltRoughness(): THREE.Texture {
  const key = 'asphaltRough';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#b4b4b4';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4000; i++) {
    const g = 120 + Math.random() * 110;
    ctx.fillStyle = `rgba(${g},${g},${g},0.5)`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 3, 1 + Math.random() * 3);
  }
  noiseOverlay(ctx, 256, 256, 26);
  const tex = toTexture(canvas, 1, 1, false);
  cache.set(key, tex);
  return tex;
}

/**
 * Road surface with baked lane markings.
 * @param lanes number of lanes (2 = one each way)
 */
export function roadTexture(lanes = 2, widthMeters = 12): THREE.Texture {
  const key = `road${lanes}_${widthMeters}`;
  if (cache.has(key)) return cache.get(key)!;
  const w = 256;
  const h = 512;
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#3c3c40';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 6000; i++) {
    const g = 44 + Math.random() * 56;
    ctx.fillStyle = `rgba(${g},${g},${g + 2},${0.2 + Math.random() * 0.35})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  // tyre wear tracks (darker bands)
  const wear = ctx.createLinearGradient(0, 0, w, 0);
  wear.addColorStop(0, 'rgba(0,0,0,0)');
  wear.addColorStop(0.22, 'rgba(0,0,0,0.22)');
  wear.addColorStop(0.34, 'rgba(0,0,0,0)');
  wear.addColorStop(0.66, 'rgba(0,0,0,0)');
  wear.addColorStop(0.78, 'rgba(0,0,0,0.22)');
  wear.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = wear;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(232,232,225,0.86)';
  // edge lines
  ctx.fillRect(8, 0, 5, h);
  ctx.fillRect(w - 13, 0, 5, h);
  // dashed centre line
  if (lanes >= 2) {
    for (let y = 0; y < h; y += 64) {
      ctx.fillRect(w / 2 - 3, y, 6, 38);
    }
    // lane divider
    for (let y = 0; y < h; y += 64) {
      ctx.fillRect(w * 0.25 - 2, y, 4, 34);
      ctx.fillRect(w * 0.75 - 2, y, 4, 34);
    }
  }
  noiseOverlay(ctx, w, h, 10);
  const tex = toTexture(canvas, 1, 1);
  tex.repeat.set(1, 1);
  cache.set(key, tex);
  return tex;
}

export function concreteTexture(): THREE.Texture {
  const key = 'concrete';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#8d8d8a';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    const g = 110 + Math.random() * 70;
    ctx.fillStyle = `rgba(${g},${g},${g - 3},0.35)`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 4, 1 + Math.random() * 4);
  }
  // expansion joints
  ctx.strokeStyle = 'rgba(60,60,60,0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 128);
  ctx.lineTo(256, 128);
  ctx.moveTo(128, 0);
  ctx.lineTo(128, 256);
  ctx.stroke();
  noiseOverlay(ctx, 256, 256, 12);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

export function grassTexture(): THREE.Texture {
  const key = 'grass';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#4c6b34';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6000; i++) {
    const g = Math.random();
    const r = 60 + g * 50;
    const gg = 85 + g * 60;
    const b = 35 + g * 35;
    ctx.strokeStyle = `rgba(${r},${gg},${b},0.55)`;
    ctx.lineWidth = 1;
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (Math.random() - 0.5) * 4, y - 2 - Math.random() * 4);
    ctx.stroke();
  }
  noiseOverlay(ctx, 256, 256, 12);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

export function sandTexture(): THREE.Texture {
  const key = 'sand';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#c2a878';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4000; i++) {
    const g = Math.random();
    ctx.fillStyle = `rgba(${190 + g * 40},${160 + g * 40},${110 + g * 40},0.4)`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  noiseOverlay(ctx, 256, 256, 10);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

export function gravelTexture(): THREE.Texture {
  const key = 'gravel';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#7b7468';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3000; i++) {
    const g = 90 + Math.random() * 80;
    ctx.fillStyle = `rgba(${g},${g - 4},${g - 12},0.6)`;
    const s = 1.5 + Math.random() * 3.5;
    ctx.beginPath();
    ctx.arc(Math.random() * 256, Math.random() * 256, s, 0, Math.PI * 2);
    ctx.fill();
  }
  noiseOverlay(ctx, 256, 256, 16);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

export function dirtTexture(): THREE.Texture {
  const key = 'dirt';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#6b5238';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2400; i++) {
    const g = Math.random();
    ctx.fillStyle = `rgba(${90 + g * 50},${65 + g * 40},${40 + g * 26},0.5)`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 4, 1 + Math.random() * 3);
  }
  noiseOverlay(ctx, 256, 256, 14);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

/** Circular brushed-metal texture used for wheel rims. */
export function rimTexture(): THREE.Texture {
  const key = 'rim';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#b7bcc2';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 128;
    ctx.strokeStyle = `rgba(255,255,255,${Math.random() * 0.12})`;
    ctx.beginPath();
    ctx.arc(128, 128, r, a, a + 0.6);
    ctx.stroke();
  }
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

/** Tyre tread texture. */
export function tyreTexture(): THREE.Texture {
  const key = 'tyre';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#1c1c1e';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#0e0e10';
  for (let i = 0; i < 16; i++) {
    ctx.fillRect(i * 16, 0, 7, 256);
  }
  ctx.fillStyle = '#2a2a2e';
  for (let i = 0; i < 16; i++) {
    ctx.fillRect(i * 16 + 8, 0, 4, 120);
    ctx.fillRect(i * 16 + 8, 136, 4, 120);
  }
  noiseOverlay(ctx, 256, 256, 8);
  const tex = toTexture(canvas, 1, 1);
  cache.set(key, tex);
  return tex;
}

/** Instrument cluster face used in the cockpit. */
export function gaugeFaceTexture(): THREE.Texture {
  const key = 'gaugeFace';
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(512, 256);
  ctx.fillStyle = '#0c0d10';
  ctx.fillRect(0, 0, 512, 256);
  const dial = (cx: number, cy: number, r: number, label: string, redline: number) => {
    ctx.strokeStyle = '#2a2d33';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI * 0.78, Math.PI * 2.22);
    ctx.stroke();
    ctx.strokeStyle = '#e8402a';
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI * 0.78 + (Math.PI * 1.44 * redline), Math.PI * 2.22);
    ctx.stroke();
    ctx.strokeStyle = '#dfe4ea';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.78 + (Math.PI * 1.44 * i) / 10;
      const x1 = cx + Math.cos(a) * (r - 4);
      const y1 = cy + Math.sin(a) * (r - 4);
      const x2 = cx + Math.cos(a) * (r - 14);
      const y2 = cy + Math.sin(a) * (r - 14);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.fillStyle = '#8d949d';
    ctx.font = '16px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, cx, cy + r * 0.55);
  };
  dial(128, 128, 92, 'km/h', 0.82);
  dial(330, 128, 66, 'RPM x1000', 0.78);
  // odo
  ctx.fillStyle = '#57d98a';
  ctx.font = 'bold 22px monospace';
  ctx.fillText('042318', 330, 210);
  ctx.fillStyle = '#e8b93a';
  ctx.font = '14px sans-serif';
  ctx.fillText('CHECK ENGINE', 128, 232);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

/** Generic sponsor style sticker sheet used by the livery editor. */
export function decalTexture(index: number): THREE.Texture {
  const key = `decal${index}`;
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 128);
  const styles = [
    { bg: '#111318', fg: '#ff5a1f', text: 'APEX' },
    { bg: '#0d3b66', fg: '#ffd23f', text: 'VOLT' },
    { bg: '#f2f2f2', fg: '#d81e5b', text: 'NOVA' },
    { bg: '#121212', fg: '#00e676', text: 'TURBO' },
    { bg: '#1b1b1b', fg: '#ffffff', text: 'FORGE' },
    { bg: '#fff3e0', fg: '#e65100', text: 'RALLY' },
  ];
  const s = styles[index % styles.length];
  ctx.fillStyle = s.bg;
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = s.fg;
  ctx.font = 'bold 56px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(s.text, 128, 58);
  ctx.fillRect(20, 100, 216, 8);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

/** Licence plate texture. */
export function plateTexture(text: string): THREE.Texture {
  const key = `plate${text}`;
  if (cache.has(key)) return cache.get(key)!;
  const { canvas, ctx } = makeCanvas(256, 128);
  ctx.fillStyle = '#e9e9e2';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#2b2b2b';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 240, 112);
  ctx.fillStyle = '#1b1b1b';
  ctx.font = 'bold 58px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 62);
  ctx.font = 'bold 18px sans-serif';
  ctx.fillStyle = '#3a5a9a';
  ctx.fillText('WEST COAST', 128, 108);
  const tex = toTexture(canvas);
  cache.set(key, tex);
  return tex;
}

export function clearTextureCache() {
  for (const tex of cache.values()) tex.dispose();
  cache.clear();
}

/**
 * Generates the PWA icons (192 / 512) without any image library.
 *
 * A tiny software rasteriser draws the app icon into an RGBA buffer which is
 * then encoded as a PNG using Node's zlib module.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'public');

const SS = 3; // supersampling factor

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function makeCanvas(size) {
  const w = size * SS;
  const h = size * SS;
  const buf = new Float32Array(w * h * 4);
  return { w, h, buf };
}

function put(c, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= c.w || y >= c.h) return;
  const i = (y * c.w + x) * 4;
  const ia = 1 - a;
  c.buf[i] = c.buf[i] * ia + r * a;
  c.buf[i + 1] = c.buf[i + 1] * ia + g * a;
  c.buf[i + 2] = c.buf[i + 2] * ia + b * a;
  c.buf[i + 3] = Math.min(1, c.buf[i + 3] * ia + a);
}

function fillPoly(c, pts, color) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of pts) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      if (y1 === y2) continue;
      if (y + 0.5 < Math.min(y1, y2) || y + 0.5 >= Math.max(y1, y2)) continue;
      const t = (y + 0.5 - y1) / (y2 - y1);
      xs.push(x1 + (x2 - x1) * t);
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.floor(xs[k]); x < Math.ceil(xs[k + 1]); x++) {
        const cx = x + 0.5;
        if (cx < xs[k] || cx >= xs[k + 1]) continue;
        put(c, x, y, color[0], color[1], color[2], color[3] ?? 1);
      }
    }
  }
}

function fillRoundRect(c, x0, y0, x1, y1, radius, color) {
  for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (cx < x0 || cx > x1 || cy < y0 || cy > y1) continue;
      const dx = Math.max(x0 + radius - cx, 0, cx - (x1 - radius));
      const dy = Math.max(y0 + radius - cy, 0, cy - (y1 - radius));
      if (dx * dx + dy * dy > radius * radius) continue;
      put(c, x, y, color[0], color[1], color[2], color[3] ?? 1);
    }
  }
}

function fillCircle(c, cx, cy, r, color) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy > r * r) continue;
      put(c, x, y, color[0], color[1], color[2], color[3] ?? 1);
    }
  }
}

function drawIcon(size) {
  const c = makeCanvas(size);
  const S = size * SS;
  const u = S / 512; // design units

  // background rounded square with a subtle gradient
  const radius = 96 * u;
  for (let y = 0; y < c.h; y++) {
    const t = y / c.h;
    const r = lerp(21, 6, t) / 255;
    const g = lerp(26, 7, t) / 255;
    const b = lerp(34, 10, t) / 255;
    for (let x = 0; x < c.w; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      const dx = Math.max(radius - cx, 0, cx - (S - radius));
      const dy = Math.max(radius - cy, 0, cy - (S - radius));
      if (dx * dx + dy * dy > radius * radius) continue;
      put(c, x, y, r, g, b, 1);
    }
  }

  // motion streaks
  for (let i = 0; i < 4; i++) {
    const y = (300 + i * 26) * u;
    fillRoundRect(c, 40 * u, y, 180 * u, y + 6 * u, 3 * u, [0.22, 0.82, 1, 0.16]);
    fillRoundRect(c, 330 * u, y + 10 * u, 472 * u, y + 16 * u, 3 * u, [0.22, 0.82, 1, 0.16]);
  }

  // body
  fillPoly(
    c,
    [
      [96 * u, 306 * u],
      [128 * u, 236 * u],
      [170 * u, 214 * u],
      [342 * u, 214 * u],
      [384 * u, 236 * u],
      [416 * u, 306 * u],
      [416 * u, 330 * u],
      [402 * u, 344 * u],
      [110 * u, 344 * u],
      [96 * u, 330 * u],
    ],
    [0.93, 0.36, 0.12, 1],
  );
  // upper highlight
  fillPoly(
    c,
    [
      [128 * u, 236 * u],
      [170 * u, 214 * u],
      [342 * u, 214 * u],
      [384 * u, 236 * u],
      [352 * u, 240 * u],
      [160 * u, 240 * u],
    ],
    [1, 0.55, 0.16, 1],
  );
  // greenhouse
  fillPoly(
    c,
    [
      [176 * u, 214 * u],
      [206 * u, 160 * u],
      [214 * u, 148 * u],
      [232 * u, 148 * u],
      [286 * u, 148 * u],
      [304 * u, 160 * u],
      [338 * u, 214 * u],
    ],
    [0.05, 0.07, 0.09, 1],
  );
  // windshield split
  fillPoly(
    c,
    [
      [186 * u, 212 * u],
      [210 * u, 168 * u],
      [214 * u, 162 * u],
      [226 * u, 162 * u],
      [226 * u, 212 * u],
    ],
    [0.22, 0.82, 1, 0.72],
  );
  fillPoly(
    c,
    [
      [264 * u, 162 * u],
      [286 * u, 162 * u],
      [300 * u, 168 * u],
      [324 * u, 212 * u],
      [264 * u, 212 * u],
    ],
    [0.22, 0.82, 1, 0.45],
  );
  // wheels
  fillCircle(c, 166 * u, 344 * u, 40 * u, [0.07, 0.08, 0.1, 1]);
  fillCircle(c, 166 * u, 344 * u, 26 * u, [0.16, 0.18, 0.21, 1]);
  fillCircle(c, 166 * u, 344 * u, 12 * u, [0.42, 0.45, 0.5, 1]);
  fillCircle(c, 348 * u, 344 * u, 40 * u, [0.07, 0.08, 0.1, 1]);
  fillCircle(c, 348 * u, 344 * u, 26 * u, [0.16, 0.18, 0.21, 1]);
  fillCircle(c, 348 * u, 344 * u, 12 * u, [0.42, 0.45, 0.5, 1]);
  // lamps
  fillRoundRect(c, 100 * u, 272 * u, 146 * u, 296 * u, 6 * u, [1, 0.95, 0.82, 0.95]);
  fillRoundRect(c, 392 * u, 270 * u, 414 * u, 296 * u, 6 * u, [1, 0.23, 0.18, 0.95]);

  return downsample(c, size);
}

function downsample(c, size) {
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * c.w + (x * SS + sx)) * 4;
          const alpha = c.buf[i + 3];
          r += c.buf[i] * alpha;
          g += c.buf[i + 1] * alpha;
          b += c.buf[i + 2] * alpha;
          a += alpha;
        }
      }
      const n = SS * SS;
      const o = (y * size + x) * 4;
      out[o] = a > 0 ? Math.min(255, Math.round((r / a) * 255)) : 0;
      out[o + 1] = a > 0 ? Math.min(255, Math.round((g / a) * 255)) : 0;
      out[o + 2] = a > 0 ? Math.min(255, Math.round((b / a) * 255)) : 0;
      out[o + 3] = Math.round((a / n) * 255);
    }
  }
  return out;
}

function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [192, 512]) {
  const png = encodePng(drawIcon(size), size);
  writeFileSync(join(outDir, `icon-${size}.png`), png);
  console.log(`[icons] icon-${size}.png  ${png.length} bytes`);
}

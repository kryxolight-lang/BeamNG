/**
 * Small math / utility helpers shared by the main thread and the physics worker.
 */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const invLerp = (a: number, b: number, v: number) => (b === a ? 0 : (v - a) / (b - a));
export const smoothstep = (t: number) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
export const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
export const moveTowards = (cur: number, target: number, maxDelta: number) => {
  const d = target - cur;
  if (Math.abs(d) <= maxDelta) return target;
  return cur + Math.sign(d) * maxDelta;
};
/** Frame-rate independent exponential smoothing. */
export const damp = (cur: number, target: number, rate: number, dt: number) =>
  lerp(cur, target, 1 - Math.exp(-rate * dt));

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const v3set = (o: Vec3, x: number, y: number, z: number) => {
  o.x = x;
  o.y = y;
  o.z = z;
  return o;
};
export const v3copy = (o: Vec3, a: Vec3) => {
  o.x = a.x;
  o.y = a.y;
  o.z = a.z;
  return o;
};
export const v3add = (o: Vec3, a: Vec3, b: Vec3) => {
  o.x = a.x + b.x;
  o.y = a.y + b.y;
  o.z = a.z + b.z;
  return o;
};
export const v3sub = (o: Vec3, a: Vec3, b: Vec3) => {
  o.x = a.x - b.x;
  o.y = a.y - b.y;
  o.z = a.z - b.z;
  return o;
};
export const v3scale = (o: Vec3, a: Vec3, s: number) => {
  o.x = a.x * s;
  o.y = a.y * s;
  o.z = a.z * s;
  return o;
};
export const v3addScaled = (o: Vec3, a: Vec3, b: Vec3, s: number) => {
  o.x = a.x + b.x * s;
  o.y = a.y + b.y * s;
  o.z = a.z + b.z * s;
  return o;
};
export const v3dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const v3len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const v3lenSq = (a: Vec3) => a.x * a.x + a.y * a.y + a.z * a.z;
export const v3dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const v3cross = (o: Vec3, a: Vec3, b: Vec3) => {
  const x = a.y * b.z - a.z * b.y;
  const y = a.z * b.x - a.x * b.z;
  const z = a.x * b.y - a.y * b.x;
  o.x = x;
  o.y = y;
  o.z = z;
  return o;
};
export const v3norm = (o: Vec3, a: Vec3) => {
  const l = Math.hypot(a.x, a.y, a.z);
  if (l < 1e-9) {
    o.x = 0;
    o.y = 0;
    o.z = 0;
    return o;
  }
  o.x = a.x / l;
  o.y = a.y / l;
  o.z = a.z / l;
  return o;
};
export const v3lerp = (o: Vec3, a: Vec3, b: Vec3, t: number) => {
  o.x = lerp(a.x, b.x, t);
  o.y = lerp(a.y, b.y, t);
  o.z = lerp(a.z, b.z, t);
  return o;
};

/** Quaternion helpers - quaternions are stored as {x,y,z,w}. */
export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const qIdentity = (): Quat => ({ x: 0, y: 0, z: 0, w: 1 });

export function qNormalize(q: Quat): Quat {
  const l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  q.x /= l;
  q.y /= l;
  q.z /= l;
  q.w /= l;
  return q;
}

export function qMul(out: Quat, a: Quat, b: Quat): Quat {
  const ax = a.x, ay = a.y, az = a.z, aw = a.w;
  const bx = b.x, by = b.y, bz = b.z, bw = b.w;
  out.x = aw * bx + ax * bw + ay * bz - az * by;
  out.y = aw * by - ax * bz + ay * bw + az * bx;
  out.z = aw * bz + ax * by - ay * bx + az * bw;
  out.w = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

export function qFromAxisAngle(out: Quat, ax: number, ay: number, az: number, angle: number): Quat {
  const h = angle * 0.5;
  const s = Math.sin(h);
  out.x = ax * s;
  out.y = ay * s;
  out.z = az * s;
  out.w = Math.cos(h);
  return out;
}

/** Rotate vector v by quaternion q (v' = q v q*). */
export function qRotate(out: Vec3, q: Quat, v: Vec3): Vec3 {
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  out.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y;
  out.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z;
  out.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x;
  return out;
}

/** Inverse rotation (conjugate). */
export function qRotateInv(out: Vec3, q: Quat, v: Vec3): Vec3 {
  const cx = -q.x, cy = -q.y, cz = -q.z, cw = q.w;
  const ix = cw * v.x + cy * v.z - cz * v.y;
  const iy = cw * v.y + cz * v.x - cx * v.z;
  const iz = cw * v.z + cx * v.y - cy * v.x;
  const iw = -cx * v.x - cy * v.y - cz * v.z;
  out.x = ix * cw + iw * -cx + iy * -cz - iz * -cy;
  out.y = iy * cw + iw * -cy + iz * -cx - ix * -cz;
  out.z = iz * cw + iw * -cz + ix * -cy - iy * -cx;
  return out;
}

/** Deterministic PRNG (mulberry32) so worlds are reproducible. */
export function makeRng(seed: number) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Classic 2D value noise with smooth interpolation - used for terrain. */
export function makeNoise2D(seed: number) {
  const rng = makeRng(seed);
  const size = 256;
  const perm = new Uint8Array(size * 2);
  const grad = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    perm[i] = i;
    grad[i] = rng();
  }
  for (let i = size - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = perm[i];
    perm[i] = perm[j];
    perm[j] = t;
  }
  for (let i = 0; i < size; i++) perm[i + size] = perm[i];
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const hash = (xi: number, yi: number) => grad[perm[(perm[xi & 255] + (yi & 255)) & 255]];
  return function noise(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = fade(xf);
    const v = fade(yf);
    const n00 = hash(xi, yi);
    const n10 = hash(xi + 1, yi);
    const n01 = hash(xi, yi + 1);
    const n11 = hash(xi + 1, yi + 1);
    const nx0 = n00 + (n10 - n00) * u;
    const nx1 = n01 + (n11 - n01) * u;
    return (nx0 + (nx1 - nx0) * v) * 2 - 1;
  };
}

/** Fractal brownian motion over a noise function. */
export function fbm(
  noise: (x: number, y: number) => number,
  x: number,
  y: number,
  octaves = 4,
  lacunarity = 2,
  gain = 0.5,
) {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

export const formatNumber = (n: number, digits = 0) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const formatTime = (seconds: number) => {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
};

/**
 * Particle effects and skid marks.
 *
 * Everything is pooled - no allocation during gameplay.
 */
import * as THREE from 'three';

export type ParticleKind = 'smoke' | 'spark' | 'dust' | 'debris' | 'glass' | 'fire' | 'water' | 'oil';

interface Particle {
  alive: boolean;
  kind: ParticleKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  growth: number;
  r: number;
  g: number;
  b: number;
  gravity: number;
  drag: number;
  spin: number;
}

const MAX_PARTICLES = 1400;

function spriteTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.65)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ParticleSystem {
  readonly points: THREE.Points;
  readonly additive: THREE.Points;
  private pool: Particle[] = [];
  private positions: Float32Array;
  private colors: Float32Array;
  private sizes: Float32Array;
  private additivePositions: Float32Array;
  private additiveColors: Float32Array;
  private additiveSizes: Float32Array;
  private geo: THREE.BufferGeometry;
  private addGeo: THREE.BufferGeometry;
  private cursor = 0;
  /** 0..1 scale applied to every spawn */
  density = 1;

  constructor(private scene: THREE.Scene) {
    const tex = spriteTexture();
    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.colors = new Float32Array(MAX_PARTICLES * 3);
    this.sizes = new Float32Array(MAX_PARTICLES);
    this.additivePositions = new Float32Array(MAX_PARTICLES * 3);
    this.additiveColors = new Float32Array(MAX_PARTICLES * 3);
    this.additiveSizes = new Float32Array(MAX_PARTICLES);

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1));
    this.geo.setDrawRange(0, 0);

    this.addGeo = new THREE.BufferGeometry();
    this.addGeo.setAttribute('position', new THREE.BufferAttribute(this.additivePositions, 3));
    this.addGeo.setAttribute('color', new THREE.BufferAttribute(this.additiveColors, 3));
    this.addGeo.setAttribute('size', new THREE.BufferAttribute(this.additiveSizes, 1));
    this.addGeo.setDrawRange(0, 0);

    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: tex } },
      vertexShader: /* glsl */ `
        attribute float size;
        varying vec3 vColor;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * (300.0 / max(0.001, -mv.z));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        void main() {
          vec4 t = texture2D(uMap, gl_PointCoord);
          if (t.a < 0.02) discard;
          gl_FragColor = vec4(vColor, t.a);
        }
      `,
      transparent: true,
      depthWrite: false,
      vertexColors: true,
    });

    const addMat = mat.clone();
    addMat.blending = THREE.AdditiveBlending;

    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.additive = new THREE.Points(this.addGeo, addMat);
    this.additive.frustumCulled = false;
    scene.add(this.points);
    scene.add(this.additive);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pool.push({
        alive: false,
        kind: 'smoke',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        size: 1,
        growth: 0,
        r: 1,
        g: 1,
        b: 1,
        gravity: 0,
        drag: 0,
        spin: 0,
      });
    }
  }

  spawn(
    kind: ParticleKind,
    position: THREE.Vector3,
    velocity: THREE.Vector3,
    count: number,
    opts: { size?: number; spread?: number; life?: number; color?: THREE.Color; scale?: number } = {},
  ) {
    const n = Math.max(1, Math.round(count * (opts.scale ?? 1) * this.density));
    for (let i = 0; i < n; i++) {
      const p = this.pool[this.cursor];
      this.cursor = (this.cursor + 1) % MAX_PARTICLES;
      p.alive = true;
      p.kind = kind;
      p.x = position.x + (Math.random() - 0.5) * (opts.spread ?? 0.2);
      p.y = position.y + (Math.random() - 0.5) * (opts.spread ?? 0.2);
      p.z = position.z + (Math.random() - 0.5) * (opts.spread ?? 0.2);
      const sp = opts.spread ?? 0.2;
      p.vx = velocity.x + (Math.random() - 0.5) * sp * 2;
      p.vy = velocity.y + (Math.random() - 0.5) * sp * 2;
      p.vz = velocity.z + (Math.random() - 0.5) * sp * 2;
      p.maxLife = (opts.life ?? 1.4) * (0.6 + Math.random() * 0.8);
      p.life = p.maxLife;
      p.size = (opts.size ?? 0.4) * (0.7 + Math.random() * 0.7);
      p.growth = kind === 'smoke' || kind === 'dust' ? 0.9 : 0;
      p.gravity = kind === 'spark' || kind === 'debris' || kind === 'glass' ? -9.8 : 0.6;
      p.drag = kind === 'smoke' ? 1.4 : kind === 'dust' ? 1.8 : 0.4;
      const c = opts.color;
      if (c) {
        p.r = c.r;
        p.g = c.g;
        p.b = c.b;
      } else {
        switch (kind) {
          case 'smoke':
            p.r = 0.28;
            p.g = 0.28;
            p.b = 0.3;
            break;
          case 'spark':
            p.r = 1;
            p.g = 0.75;
            p.b = 0.3;
            break;
          case 'dust':
            p.r = 0.66;
            p.g = 0.56;
            p.b = 0.4;
            break;
          case 'debris':
            p.r = 0.3;
            p.g = 0.3;
            p.b = 0.33;
            break;
          case 'glass':
            p.r = 0.75;
            p.g = 0.85;
            p.b = 0.92;
            break;
          case 'fire':
            p.r = 1;
            p.g = 0.45;
            p.b = 0.12;
            break;
          case 'water':
            p.r = 0.7;
            p.g = 0.78;
            p.b = 0.85;
            break;
          case 'oil':
            p.r = 0.12;
            p.g = 0.11;
            p.b = 0.1;
            break;
        }
      }
    }
  }

  update(dt: number) {
    let n = 0;
    let an = 0;
    for (const p of this.pool) {
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.alive = false;
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      p.vy = p.vy * damp + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.size += p.growth * dt;

      const t = p.life / p.maxLife;
      const alpha = kindAlpha(p.kind, t);
      if (p.kind === 'spark' || p.kind === 'fire') {
        this.additivePositions[an * 3] = p.x;
        this.additivePositions[an * 3 + 1] = p.y;
        this.additivePositions[an * 3 + 2] = p.z;
        this.additiveColors[an * 3] = p.r;
        this.additiveColors[an * 3 + 1] = p.g;
        this.additiveColors[an * 3 + 2] = p.b;
        this.additiveSizes[an] = p.size * alpha;
        an++;
      } else {
        this.positions[n * 3] = p.x;
        this.positions[n * 3 + 1] = p.y;
        this.positions[n * 3 + 2] = p.z;
        this.colors[n * 3] = p.r;
        this.colors[n * 3 + 1] = p.g;
        this.colors[n * 3 + 2] = p.b;
        this.sizes[n] = p.size * alpha;
        n++;
      }
    }
    this.geo.setDrawRange(0, n);
    this.addGeo.setDrawRange(0, an);
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('size') as THREE.BufferAttribute).needsUpdate = true;
    (this.addGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.addGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (this.addGeo.getAttribute('size') as THREE.BufferAttribute).needsUpdate = true;
  }

  clear() {
    for (const p of this.pool) p.alive = false;
  }

  dispose() {
    this.geo.dispose();
    this.addGeo.dispose();
    this.scene.remove(this.points);
    this.scene.remove(this.additive);
  }
}

function kindAlpha(kind: ParticleKind, t: number): number {
  switch (kind) {
    case 'smoke':
      return Math.min(1, t * 2.2) * 0.55;
    case 'dust':
      return Math.min(1, t * 2.4) * 0.7;
    case 'spark':
      return Math.min(1, t * 3);
    case 'fire':
      return Math.min(1, t * 1.6);
    case 'glass':
      return Math.min(1, t * 3);
    case 'debris':
      return Math.min(1, t * 4);
    case 'water':
      return Math.min(1, t * 2.5) * 0.8;
    case 'oil':
      return Math.min(1, t * 2) * 0.7;
    default:
      return t;
  }
}

/** Skid marks - a ring buffer of quads laid on the ground. */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private geometry: THREE.BufferGeometry;
  private positions: Float32Array;
  private alphas: Float32Array;
  private maxQuads: number;
  private head = 0;
  private lastPoint = new Map<string, THREE.Vector3>();

  constructor(scene: THREE.Scene, maxQuads = 900) {
    this.maxQuads = maxQuads;
    this.positions = new Float32Array(maxQuads * 4 * 3);
    this.alphas = new Float32Array(maxQuads * 4);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    const index = new Uint32Array(maxQuads * 6);
    for (let i = 0; i < maxQuads; i++) {
      const v = i * 4;
      index[i * 6] = v;
      index[i * 6 + 1] = v + 1;
      index[i * 6 + 2] = v + 2;
      index[i * 6 + 3] = v;
      index[i * 6 + 4] = v + 2;
      index[i * 6 + 5] = v + 3;
    }
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.001) discard;
          gl_FragColor = vec4(0.04, 0.04, 0.05, vAlpha * 0.8);
        }
      `,
    });
    this.mesh = new THREE.Mesh(this.geometry, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  add(key: string, point: THREE.Vector3, right: THREE.Vector3, width: number, strength: number) {
    const last = this.lastPoint.get(key);
    const half = width * 0.5;
    const l = new THREE.Vector3(point.x - right.x * half, point.y + 0.012, point.z - right.z * half);
    const r = new THREE.Vector3(point.x + right.x * half, point.y + 0.012, point.z + right.z * half);
    if (last) {
      const dist = last.distanceTo(point);
      if (dist < 0.18) return;
      const base = this.head * 12;
      // previous right / left edge -> new edge
      this.positions[base + 0] = last.x - right.x * half;
      this.positions[base + 1] = last.y + 0.012;
      this.positions[base + 2] = last.z - right.z * half;
      this.positions[base + 3] = last.x + right.x * half;
      this.positions[base + 4] = last.y + 0.012;
      this.positions[base + 5] = last.z + right.z * half;
      this.positions[base + 6] = r.x;
      this.positions[base + 7] = r.y;
      this.positions[base + 8] = r.z;
      this.positions[base + 9] = l.x;
      this.positions[base + 10] = l.y;
      this.positions[base + 11] = l.z;
      const a = Math.min(1, strength);
      for (let i = 0; i < 4; i++) this.alphas[this.head * 4 + i] = a;
      this.head = (this.head + 1) % this.maxQuads;
      (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    }
    this.lastPoint.set(key, point.clone());
  }

  breakTrail(key: string) {
    this.lastPoint.delete(key);
  }

  clear() {
    this.alphas.fill(0);
    (this.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    this.lastPoint.clear();
  }
}

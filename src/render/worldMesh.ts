/**
 * World visuals: terrain mesh, road ribbons, guardrails, buildings, trees,
 * poles and destructible props.
 */
import * as THREE from 'three';
import type { MapDefinition } from '../world/maps';
import { Terrain, type SurfaceType } from '../world/terrain';
import type { WorkerCollider, WorkerProp, WorkerWorld } from '../physics/types';
import type { PropModel } from './propAssets';
import {
  asphaltTexture,
  concreteTexture,
  dirtTexture,
  grassTexture,
  gravelTexture,
  roadTexture,
  sandTexture,
} from './textures';

const SURFACE_COLORS: Record<string, THREE.Color> = {
  asphalt: new THREE.Color('#4a4a4e'),
  concrete: new THREE.Color('#8a8a86'),
  wet: new THREE.Color('#3a3a40'),
  ice: new THREE.Color('#cfe3ee'),
  dirt: new THREE.Color('#6b5238'),
  gravel: new THREE.Color('#7b7468'),
  grass: new THREE.Color('#4c6b34'),
  sand: new THREE.Color('#c2a878'),
  metal: new THREE.Color('#6a6d72'),
};

function surfaceTexture(surface: SurfaceType): THREE.Texture {
  switch (surface) {
    case 'asphalt':
      return asphaltTexture();
    case 'concrete':
      return concreteTexture();
    case 'dirt':
      return dirtTexture();
    case 'gravel':
      return gravelTexture();
    case 'sand':
      return sandTexture();
    case 'grass':
      return grassTexture();
    default:
      return asphaltTexture();
  }
}

export interface WorldViewOptions {
  segments: number;
  shadows: boolean;
  mobile: boolean;
  /** the models of the scenery, keyed by the name of the prop */
  propModels?: Map<string, PropModel>;
}

export class WorldView {
  readonly group = new THREE.Group();
  readonly terrain: Terrain;
  private disposables: { dispose(): void }[] = [];

  constructor(
    readonly map: MapDefinition,
    readonly world: WorkerWorld,
    options: WorldViewOptions,
  ) {
    this.terrain = new Terrain(map.seed, map.size);
    this.terrain.flat = !!map.flat;
    this.terrain.surfaceOverride = map.surfaceOverride ?? null;
    this.terrain.oceanEdge = map.terrain.oceanEdge;
    this.terrain.oceanDepth = map.terrain.oceanDepth;
    this.terrain.mountainStart = map.terrain.mountainStart;
    this.terrain.mountainHeight = map.terrain.mountainHeight;
    this.terrain.desertStart = map.terrain.desertStart;
    this.terrain.townZones = map.terrain.townZones;
    this.terrain.roads = world.roads.map((r) => ({
      id: r.id,
      width: r.width,
      surface: r.surface,
      points: r.points.map((p) => ({ x: p[0], y: p[1], z: p[2] })),
    }));
    this.terrain.build();

    this.buildTerrain(options);
    this.buildRoads(options);
    this.buildColliders(world.colliders, options);
    this.buildProps(world.props, options);
  }

  private buildTerrain(options: WorldViewOptions) {
    const size = this.map.size;
    const seg = options.segments;
    // The ground beside a road has to stay flat over more than the distance
    // between two vertices of the mesh, otherwise the coarse mesh covers
    // the road with the hillside it cuts through.
    this.terrain.roadCorridor = this.world.terrainFeatures.roadCorridor;
    const geo = new THREE.PlaneGeometry(size, size, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = this.terrain.heightAt(x, z);
      pos.setY(i, h);
      const surface = this.terrain.surfaceAt(x, z);
      c.copy(SURFACE_COLORS[surface] ?? SURFACE_COLORS.grass);
      // subtle variation
      const n = this.terrain.slopeAt(x, z);
      const shade = 0.82 + Math.min(0.3, n * 0.25) + ((i * 37) % 11) * 0.006;
      colors[i * 3] = c.r * shade;
      colors[i * 3 + 1] = c.g * shade;
      colors[i * 3 + 2] = c.b * shade;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const tex = surfaceTexture(this.map.surfaceOverride ?? 'grass');
    tex.repeat.set(size / 24, size / 24);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: tex,
      roughness: 0.96,
      metalness: 0,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    this.group.add(mesh);
    this.disposables.push(geo, mat);

    // ocean plane
    if (this.map.terrain.oceanDepth > 0) {
      const oceanGeo = new THREE.PlaneGeometry(size * 2, size * 2, 1, 1);
      oceanGeo.rotateX(-Math.PI / 2);
      const oceanMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#123b52'),
        roughness: 0.12,
        metalness: 0.35,
        transparent: true,
        opacity: 0.86,
      });
      const ocean = new THREE.Mesh(oceanGeo, oceanMat);
      ocean.position.y = 0;
      ocean.renderOrder = -1;
      this.group.add(ocean);
      this.disposables.push(oceanGeo, oceanMat);
    }
  }

  private buildRoads(options: WorldViewOptions) {
    for (const road of this.world.roads) {
      const pts = road.points;
      if (pts.length < 2) continue;
      const half = road.width * 0.5;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      let travelled = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        let dx = next[0] - prev[0];
        let dz = next[2] - prev[2];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const nx = -dz;
        const nz = dx;
        if (i > 0) travelled += Math.hypot(p[0] - prev[0], p[2] - prev[2]);
        // the ribbon lies a little above the ground, so the coarse terrain
        // mesh never pokes through the surface of the road
        positions.push(p[0] + nx * half, p[1] + 0.16, p[2] + nz * half);
        positions.push(p[0] - nx * half, p[1] + 0.16, p[2] - nz * half);
        uvs.push(0, travelled / road.width, 1, travelled / road.width);
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const a = i * 2;
        indices.push(a, a + 2, a + 3, a, a + 3, a + 1);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const tex = roadTexture(road.width > 13 ? 4 : 2, road.width).clone();
      tex.needsUpdate = true;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: road.surface === 'wet' ? 0.35 : 0.88,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.name = `road:${road.id}`;
      this.group.add(mesh);
      this.disposables.push(geo, mat, tex);
      void options;
    }
  }

  private buildColliders(colliders: WorkerCollider[], options: WorldViewOptions) {
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0x9aa0a6,
      metalness: 0.85,
      roughness: 0.42,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x8d8d88,
      roughness: 0.95,
      metalness: 0,
      map: concreteTexture(),
    });
    const buildingMat = new THREE.MeshStandardMaterial({
      color: 0x9a958c,
      roughness: 0.82,
      metalness: 0.05,
    });
    this.disposables.push(metalMat, concreteMat, buildingMat);

    for (const c of colliders) {
      if (c.kind === 'cylinder') {
        const geo = new THREE.CylinderGeometry(c.radius ?? 1, c.radius ?? 1, c.height ?? 2, 14);
        const mesh = new THREE.Mesh(geo, concreteMat);
        mesh.position.set(c.x, c.y, c.z);
        mesh.castShadow = options.shadows;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.disposables.push(geo);
        continue;
      }
      const geo = new THREE.BoxGeometry((c.hx ?? 1) * 2, (c.hy ?? 1) * 2, (c.hz ?? 1) * 2);
      const isRamp = !!c.incline;
      const isMetal = c.surface === 'metal';
      const mesh = new THREE.Mesh(geo, isRamp ? concreteMat : isMetal ? metalMat : concreteMat);
      mesh.position.set(c.x, c.y, c.z);
      if (c.ry) mesh.rotation.y = c.ry;
      if (isRamp) {
        mesh.rotation.z = Math.atan2(c.incline ?? 1, (c.hy ?? 1) * 2) * 0.5;
      }
      mesh.castShadow = options.shadows;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.disposables.push(geo);
    }
  }

  private buildProps(props: WorkerProp[], options: WorldViewOptions) {
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xf25c05, roughness: 0.7 });
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0xd94f2a, roughness: 0.6, metalness: 0.3 });
    const signMat = new THREE.MeshStandardMaterial({ color: 0x3a6f4a, roughness: 0.8, side: THREE.DoubleSide });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5b4632, roughness: 0.95 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x3f6b2f, roughness: 0.9 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x8d9198, roughness: 0.5, metalness: 0.6 });
    this.disposables.push(coneMat, barrelMat, signMat, trunkMat, leafMat, poleMat);

    const buckets: Record<string, { items: WorkerProp[]; geo: THREE.BufferGeometry; mat: THREE.Material; place: (m: THREE.Matrix4) => void }> = {
      cone: {
        items: [],
        geo: new THREE.ConeGeometry(0.28, 0.72, 10),
        mat: coneMat,
        place: (m) => m,
      },
      barrel: {
        items: [],
        geo: new THREE.CylinderGeometry(0.32, 0.32, 0.92, 12),
        mat: barrelMat,
        place: (m) => m,
      },
      sign: {
        items: [],
        geo: new THREE.BoxGeometry(1.1, 0.75, 0.06),
        mat: signMat,
        place: (m) => m,
      },
      tree: {
        items: [],
        geo: new THREE.ConeGeometry(2.1, 6.5, 7),
        mat: leafMat,
        place: (m) => m,
      },
      pole: {
        items: [],
        geo: new THREE.CylinderGeometry(0.12, 0.16, 6, 8),
        mat: poleMat,
        place: (m) => m,
      },
      tyreStack: {
        items: [],
        geo: new THREE.TorusGeometry(0.5, 0.22, 6, 12),
        mat: trunkMat,
        place: (m) => m,
      },
    };

    for (const p of props) {
      // a prop with a model of its own is drawn from that model
      if (p.model) continue;
      const bucket = buckets[p.kind];
      if (!bucket) continue;
      bucket.items.push(p);
    }

    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    for (const [kind, bucket] of Object.entries(buckets)) {
      if (bucket.items.length === 0) continue;
      const inst = new THREE.InstancedMesh(bucket.geo, bucket.mat, bucket.items.length);
      inst.castShadow = options.shadows;
      inst.receiveShadow = true;
      bucket.items.forEach((p, i) => {
        const y =
          kind === 'cone'
            ? p.y + 0.36
            : kind === 'barrel'
              ? p.y + 0.46
              : kind === 'tree'
                ? p.y + 3.2
                : kind === 'pole'
                  ? p.y + 3
                  : kind === 'tyreStack'
                    ? p.y + 0.3
                    : p.y + 1.6;
        pos.set(p.x, y, p.z);
        quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.ry);
        matrix.compose(pos, quat, scl);
        inst.setMatrixAt(i, matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      this.group.add(inst);
      this.disposables.push(bucket.geo);
    }

    // tree trunks
    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.32, 3.4, 6);
    const trunks = props.filter((p) => p.kind === 'tree' && !p.model);
    if (trunks.length) {
      const inst = new THREE.InstancedMesh(trunkGeo, trunkMat, trunks.length);
      inst.castShadow = options.shadows;
      trunks.forEach((p, i) => {
        pos.set(p.x, p.y + 1.7, p.z);
        quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.ry);
        matrix.compose(pos, quat, scl);
        inst.setMatrixAt(i, matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      this.group.add(inst);
      this.disposables.push(trunkGeo);
    }

    this.buildPropModels(props, options);
  }

  /**
   * Draws the props that come from an imported model.
   *
   * Every model is drawn with a single instanced mesh, so a forest of a few
   * hundred trees costs one draw call.
   */
  private buildPropModels(props: WorkerProp[], options: WorldViewOptions) {
    const models = options.propModels;
    if (!models || !models.size) return;
    const byModel = new Map<string, WorkerProp[]>();
    for (const p of props) {
      if (!p.model) continue;
      const list = byModel.get(p.model);
      if (list) list.push(p);
      else byModel.set(p.model, [p]);
    }
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    const up = new THREE.Vector3(0, 1, 0);
    for (const [name, items] of byModel) {
      const model = models.get(name);
      if (!model) continue;
      const inst = new THREE.InstancedMesh(model.geometry, model.materials, items.length);
      inst.castShadow = options.shadows;
      inst.receiveShadow = true;
      items.forEach((p, i) => {
        const s = p.scale ?? 1;
        // the models stand on their own origin, which sits a little below
        // the ground of the model
        pos.set(p.x, p.y - model.sink * s, p.z);
        quat.setFromAxisAngle(up, p.ry);
        scale.set(s, s, s);
        matrix.compose(pos, quat, scale);
        inst.setMatrixAt(i, matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.group.add(inst);
      this.disposables.push(model.geometry);
    }
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}

/**
 * PBR material library.  Paint uses clear coat, glass uses transmission on
 * desktop and a cheap transparent variant on mobile.
 */
import * as THREE from 'three';
import { rimTexture, tyreTexture } from './textures';

export type PaintFinish = 'gloss' | 'metallic' | 'matte' | 'pearl';

export interface MaterialLibrary {
  paint: THREE.MeshPhysicalMaterial;
  paintDark: THREE.MeshPhysicalMaterial;
  glass: THREE.MeshPhysicalMaterial;
  chrome: THREE.MeshStandardMaterial;
  darkMetal: THREE.MeshStandardMaterial;
  plastic: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  rim: THREE.MeshStandardMaterial;
  interior: THREE.MeshStandardMaterial;
  seat: THREE.MeshStandardMaterial;
  headlight: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
  brake: THREE.MeshStandardMaterial;
  indicator: THREE.MeshStandardMaterial;
  indicatorR: THREE.MeshStandardMaterial;
  reverse: THREE.MeshStandardMaterial;
  fog: THREE.MeshStandardMaterial;
  lightbarRed: THREE.MeshStandardMaterial;
  lightbarBlue: THREE.MeshStandardMaterial;
  exhaust: THREE.MeshStandardMaterial;
  disc: THREE.MeshStandardMaterial;
  caliper: THREE.MeshStandardMaterial;
}

export function createMaterials(opts: { mobile?: boolean; color?: string } = {}): MaterialLibrary {
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(opts.color ?? '#c8342a'),
    metalness: 0.55,
    roughness: 0.28,
    clearcoat: opts.mobile ? 0.35 : 0.9,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.15,
  });

  const paintDark = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#15171a'),
    metalness: 0.5,
    roughness: 0.35,
    clearcoat: 0.6,
    envMapIntensity: 1,
  });

  const glass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#9fc4d8'),
    metalness: 0,
    roughness: 0.06,
    transparent: true,
    opacity: opts.mobile ? 0.34 : 0.26,
    transmission: opts.mobile ? 0 : 0.82,
    thickness: 0.4,
    ior: 1.45,
    side: THREE.DoubleSide,
    envMapIntensity: 1.6,
    depthWrite: false,
  });

  const chrome = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#d7dce2'),
    metalness: 1,
    roughness: 0.16,
    envMapIntensity: 1.5,
  });

  const darkMetal = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#3a3d42'),
    metalness: 0.9,
    roughness: 0.45,
    envMapIntensity: 0.9,
  });

  const plastic = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#22242a'),
    metalness: 0.05,
    roughness: 0.72,
  });

  const rubber = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#15161a'),
    metalness: 0,
    roughness: 0.92,
    map: tyreTexture(),
  });

  const rim = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#b9c0c8'),
    map: rimTexture(),
    metalness: 0.92,
    roughness: 0.28,
    envMapIntensity: 1.3,
  });

  const interior = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1a1c20'),
    metalness: 0.05,
    roughness: 0.85,
  });

  const seat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#24262b'),
    metalness: 0.02,
    roughness: 0.92,
  });

  const emissive = (color: string, intensity: number, base = '#111111') =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(base),
      emissive: new THREE.Color(color),
      emissiveIntensity: intensity,
      roughness: 0.3,
      metalness: 0.1,
      toneMapped: true,
    });

  return {
    paint,
    paintDark,
    glass,
    chrome,
    darkMetal,
    plastic,
    rubber,
    rim,
    interior,
    seat,
    headlight: emissive('#fff4d6', 1.6, '#cfd6dd'),
    tail: emissive('#ff2a18', 0.55, '#5a1008'),
    brake: emissive('#ff2a18', 0.2, '#5a1008'),
    indicator: emissive('#ffa022', 0.4, '#5a3408'),
    indicatorR: emissive('#ffa022', 0.4, '#5a3408'),
    reverse: emissive('#ffffff', 0.3, '#666666'),
    fog: emissive('#ffeccc', 0.3, '#888888'),
    lightbarRed: emissive('#ff2020', 0.6, '#550808'),
    lightbarBlue: emissive('#3060ff', 0.6, '#081038'),
    exhaust: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#6a6d72'),
      metalness: 1,
      roughness: 0.42,
    }),
    disc: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#4a4d52'),
      metalness: 0.95,
      roughness: 0.35,
    }),
    caliper: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#b3241c'),
      metalness: 0.4,
      roughness: 0.45,
    }),
  };
}

export function applyPaintFinish(material: THREE.MeshPhysicalMaterial, finish: PaintFinish, color: string) {
  material.color.set(color);
  switch (finish) {
    case 'gloss':
      material.metalness = 0.55;
      material.roughness = 0.26;
      material.clearcoat = 0.9;
      material.clearcoatRoughness = 0.1;
      break;
    case 'metallic':
      material.metalness = 0.95;
      material.roughness = 0.3;
      material.clearcoat = 0.7;
      material.clearcoatRoughness = 0.15;
      break;
    case 'matte':
      material.metalness = 0.25;
      material.roughness = 0.78;
      material.clearcoat = 0.05;
      material.clearcoatRoughness = 0.9;
      break;
    case 'pearl':
      material.metalness = 0.7;
      material.roughness = 0.22;
      material.clearcoat = 1;
      material.clearcoatRoughness = 0.05;
      material.iridescence = 0.55;
      material.iridescenceIOR = 1.6;
      break;
  }
  material.needsUpdate = true;
}

/**
 * A private copy of a material library.  Imported models bring their own
 * colours, so every car needs its own paint, glass and lamp materials -
 * otherwise the paint of one car would show up on all the others.
 */
export function cloneMaterials(library: MaterialLibrary): MaterialLibrary {
  const clone = <T extends THREE.Material>(m: T): T => m.clone();
  return {
    paint: clone(library.paint),
    paintDark: clone(library.paintDark),
    glass: clone(library.glass),
    chrome: clone(library.chrome),
    darkMetal: clone(library.darkMetal),
    plastic: clone(library.plastic),
    rubber: clone(library.rubber),
    rim: clone(library.rim),
    interior: clone(library.interior),
    seat: clone(library.seat),
    headlight: clone(library.headlight),
    tail: clone(library.tail),
    brake: clone(library.brake),
    indicator: clone(library.indicator),
    indicatorR: clone(library.indicatorR),
    reverse: clone(library.reverse),
    fog: clone(library.fog),
    lightbarRed: clone(library.lightbarRed),
    lightbarBlue: clone(library.lightbarBlue),
    exhaust: clone(library.exhaust),
    disc: clone(library.disc),
    caliper: clone(library.caliper),
  };
}

/**
 * Renderer setup: Three.js WebGL2 (default) with an optional WebGPU backend,
 * bloom post-processing, dynamic resolution scaling and FPS tracking.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { QualityTier } from '../core/settings';

export interface RendererOptions {
  canvas: HTMLCanvasElement;
  quality: QualityTier;
  bloom: boolean;
  shadows: boolean;
  antialias: boolean;
  webgpu?: boolean;
}

export class RenderEngine {
  renderer!: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  composer: EffectComposer | null = null;
  bloomPass: UnrealBloomPass | null = null;
  usingWebGPU = false;
  resolutionScale = 1;
  fps = 60;
  private frameTimes: number[] = [];
  private lastTime = performance.now();
  private targetScale = 1;
  private baseDpr = 1;

  constructor(public options: RendererOptions) {
    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.25,
      6000,
    );
    this.setupRenderer();
  }

  private setupRenderer() {
    const { canvas, antialias, shadows } = this.options;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias,
      powerPreference: 'high-performance',
      stencil: false,
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.fog = new THREE.FogExp2(0xbcd7f2, 0.0022);
  }

  /**
   * Attempts a WebGPU backend.  Any failure falls back to WebGL2 which is
   * always available - the game never depends on WebGPU being present.
   */
  async tryWebGPU(): Promise<boolean> {
    if (!('gpu' in navigator) || !navigator.gpu) return false;
    try {
      const three = await import('three/webgpu');
      const renderer = new three.WebGPURenderer({
        canvas: this.options.canvas,
        antialias: this.options.antialias,
        forceWebGL: false,
      });
      await renderer.init();
      if (!renderer.backend) throw new Error('no backend');
      (renderer as unknown as { toneMapping: number }).toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.dispose();
      this.renderer = renderer as unknown as THREE.WebGLRenderer;
      this.usingWebGPU = true;
      this.setupComposer();
      return true;
    } catch (err) {
      console.warn('[renderer] WebGPU unavailable, staying on WebGL2:', err);
      return false;
    }
  }

  setupComposer() {
    if (!this.options.bloom || this.usingWebGPU) {
      this.composer = null;
      return;
    }
    try {
      const composer = new EffectComposer(this.renderer);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const bloom = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        0.42,
        0.72,
        0.86,
      );
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
      this.composer = composer;
      this.bloomPass = bloom;
    } catch (err) {
      console.warn('[renderer] post-processing unavailable', err);
      this.composer = null;
    }
  }

  setQuality(quality: QualityTier) {
    this.options.quality = quality;
    const dpr = Math.min(window.devicePixelRatio, 2);
    switch (quality) {
      case 'ultra':
        this.renderer.shadowMap.enabled = true;
        this.renderer.setPixelRatio(dpr);
        this.targetScale = 1;
        break;
      case 'high':
        this.renderer.shadowMap.enabled = true;
        this.renderer.setPixelRatio(Math.min(dpr, 1.75));
        this.targetScale = 1;
        break;
      case 'medium':
        this.renderer.shadowMap.enabled = true;
        this.renderer.setPixelRatio(Math.min(dpr, 1.35));
        this.targetScale = 0.92;
        break;
      case 'low':
        this.renderer.shadowMap.enabled = false;
        this.renderer.setPixelRatio(1);
        this.targetScale = 0.85;
        break;
      case 'mobile':
        this.renderer.shadowMap.enabled = false;
        this.renderer.setPixelRatio(Math.min(dpr, 1.5));
        this.targetScale = 0.8;
        break;
    }
    this.baseDpr = this.renderer.getPixelRatio();
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }

  setResolutionScale(scale: number) {
    this.resolutionScale = Math.max(0.5, Math.min(1, scale));
    this.resize();
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const scale = this.resolutionScale * this.targetScale;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.baseDpr * scale);
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.bloomPass?.setSize(w, h);
  }

  /** Tracks the frame rate and nudges the resolution scale to hold the target. */
  updateFps(now: number): number {
    const dt = now - this.lastTime;
    this.lastTime = now;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 40) this.frameTimes.shift();
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.fps = 1000 / Math.max(1, avg);
    return this.fps;
  }

  /**
   * Copies the transform of the camera that drives the game (the camera rig)
   * onto the camera that is actually used for rendering.  The rig owns the
   * framing - chase, hood, cockpit, orbit and the free cam - so the render
   * camera has to follow it exactly.
   */
  syncCamera(source: THREE.PerspectiveCamera) {
    this.camera.position.copy(source.position);
    this.camera.quaternion.copy(source.quaternion);
    if (this.camera.fov !== source.fov) {
      this.camera.fov = source.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  render() {
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.composer?.dispose();
    this.renderer.dispose();
  }
}

/** Picks a quality tier from the device capabilities. */
export function detectQuality(): QualityTier {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(ua);
  const cores = navigator.hardwareConcurrency ?? 4;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
  if (mobile) return cores >= 6 && mem >= 4 ? 'mobile' : 'low';
  if (cores >= 12 && mem >= 8) return 'ultra';
  if (cores >= 8) return 'high';
  if (cores >= 4) return 'medium';
  return 'low';
}

export function isTouchDevice(): boolean {
  return (
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  );
}

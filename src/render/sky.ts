/**
 * Sky, sun, lighting and weather.
 *
 * A single shader dome renders the sky gradient, sun disc, clouds and stars.
 * The same dome is baked into a PMREM environment map so the car paint picks
 * up real reflections.
 */
import * as THREE from 'three';

export interface SkyState {
  /** 0..24 */
  timeOfDay: number;
  /** 0 = clear, 1 = overcast */
  cloudiness: number;
  /** 0..1 */
  rain: number;
  /** 0..1 */
  fog: number;
  wind: number;
}

const skyVert = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const skyFrag = /* glsl */ `
precision highp float;
varying vec3 vWorld;
uniform vec3 uSunDir;
uniform vec3 uTopColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform vec3 uSunColor;
uniform float uTime;
uniform float uCloudiness;
uniform float uNight;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorld);
  float h = dir.y;

  // base gradient
  float t = clamp(h * 1.4 + 0.18, 0.0, 1.0);
  vec3 col = mix(uHorizonColor, uTopColor, pow(t, 0.75));
  col = mix(uGroundColor, col, smoothstep(-0.12, 0.02, h));

  // sun disc + glow
  float sun = max(dot(dir, uSunDir), 0.0);
  col += uSunColor * pow(sun, 900.0) * 12.0;
  col += uSunColor * pow(sun, 12.0) * 0.32;
  col += uSunColor * pow(sun, 3.0) * 0.08;

  // stars at night
  if (uNight > 0.01 && h > 0.0) {
    vec2 sp = dir.xz / max(0.08, dir.y) * 12.0;
    float st = pow(hash(floor(sp * 24.0)), 220.0);
    col += vec3(st) * uNight * smoothstep(0.02, 0.3, h) * 2.4;
  }

  // clouds
  if (h > 0.005) {
    vec2 uv = dir.xz / max(0.05, h);
    uv = uv * 0.55 + vec2(uTime * 0.006, uTime * 0.003);
    float n = fbm(uv * 1.6);
    float cover = mix(0.72, 0.34, uCloudiness);
    float c = smoothstep(cover, cover + 0.22, n);
    c *= smoothstep(0.0, 0.18, h);
    vec3 cloudLit = mix(vec3(0.42, 0.44, 0.5), vec3(1.0, 0.97, 0.92), pow(sun, 2.0) * 0.8 + 0.25);
    cloudLit *= mix(0.35, 1.0, 1.0 - uNight);
    col = mix(col, cloudLit, c * mix(0.45, 0.92, uCloudiness));
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

export class Sky {
  readonly mesh: THREE.Mesh;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly ambient: THREE.AmbientLight;
  readonly material: THREE.ShaderMaterial;
  state: SkyState = {
    timeOfDay: 9,
    cloudiness: 0.35,
    rain: 0,
    fog: 0.12,
    wind: 4,
  };
  private pmrem: THREE.PMREMGenerator | null = null;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envScene = new THREE.Scene();
  private envSky: THREE.Mesh;
  private lastEnvTime = -99;
  /** The point the sun and its shadow frustum are anchored to. */
  private sunFocus = new THREE.Vector3();

  constructor(private renderer: THREE.WebGLRenderer) {
    this.material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
        uTopColor: { value: new THREE.Color('#3a7bd5') },
        uHorizonColor: { value: new THREE.Color('#bcd7f2') },
        uGroundColor: { value: new THREE.Color('#6b6357') },
        uSunColor: { value: new THREE.Color('#fff2d0') },
        uTime: { value: 0 },
        uCloudiness: { value: 0.35 },
        uNight: { value: 0 },
      },
      vertexShader: skyVert,
      fragmentShader: skyFrag,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 20), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;

    this.sun = new THREE.DirectionalLight(0xfff0d6, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 220;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.035;
    this.setShadowExtent(90);

    this.hemi = new THREE.HemisphereLight(0xbcd7f2, 0x6b6357, 1.1);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.25);

    this.envSky = new THREE.Mesh(new THREE.SphereGeometry(100, 24, 16), this.material);
    this.envScene.add(this.envSky);
    this.applyTime();
  }

  setShadowExtent(size: number) {
    const cam = this.sun.shadow.camera;
    cam.left = -size;
    cam.right = size;
    cam.top = size;
    cam.bottom = -size;
    cam.updateProjectionMatrix();
  }

  setShadowQuality(size: number, enabled: boolean) {
    this.sun.castShadow = enabled;
    if (this.sun.shadow.mapSize.width !== size) {
      this.sun.shadow.mapSize.set(size, size);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
      }
    }
  }

  /** Direction the sun is shining from (normalised). */
  sunDirection(out = new THREE.Vector3()) {
    const hours = this.state.timeOfDay;
    const angle = ((hours - 6) / 24) * Math.PI * 2;
    out.set(Math.cos(angle) * 0.65, Math.max(-0.35, Math.sin(angle)), Math.sin(angle) * 0.45 + 0.25);
    return out.normalize();
  }

  applyTime() {
    const dir = this.sunDirection();
    const u = this.material.uniforms;
    u.uSunDir.value.copy(dir);

    // daylight amount
    const day = Math.max(0, Math.min(1, (dir.y + 0.12) * 2.6));
    const night = 1 - Math.max(0, Math.min(1, (dir.y + 0.05) * 3.4));
    const golden = Math.max(0, 1 - Math.abs(dir.y - 0.12) * 4.5);

    const top = new THREE.Color().setHSL(0.6, 0.62, 0.16 + day * 0.36);
    const horizon = new THREE.Color().setHSL(0.58, 0.5, 0.3 + day * 0.42);
    horizon.lerp(new THREE.Color('#ff9a4d'), golden * 0.55);
    const ground = new THREE.Color().setHSL(0.09, 0.18, 0.1 + day * 0.22);
    const sunCol = new THREE.Color().setHSL(0.11, 0.55 - golden * 0.2, 0.55 + day * 0.4);

    u.uTopColor.value.copy(top);
    u.uHorizonColor.value.copy(horizon);
    u.uGroundColor.value.copy(ground);
    u.uSunColor.value.copy(sunCol);
    u.uNight.value = night;
    u.uCloudiness.value = this.state.cloudiness;

    this.sun.position.copy(this.sunFocus).addScaledVector(dir, 160);
    this.sun.color.copy(sunCol);
    this.sun.intensity = 0.35 + day * 3.1;
    this.hemi.intensity = 0.28 + day * 1.15;
    this.hemi.color.copy(horizon);
    this.hemi.groundColor.copy(ground);
    this.ambient.intensity = 0.12 + night * 0.16;

    // fog
    const scene = this.mesh.parent;
    if (scene && (scene as THREE.Scene).fog) {
      const fog = (scene as THREE.Scene).fog as THREE.FogExp2;
      fog.color.copy(horizon).lerp(new THREE.Color('#9fb4c9'), this.state.cloudiness * 0.5);
      fog.density = 0.0016 + this.state.fog * 0.012 + this.state.rain * 0.006;
    }
  }

  update(dt: number, cameraPos: THREE.Vector3) {
    this.material.uniforms.uTime.value += dt;
    this.mesh.position.copy(cameraPos);
    this.envSky.position.copy(cameraPos);
    this.applyTime();
  }

  /**
   * Moves the sun and its shadow frustum to a point in the world.
   *
   * The world is several kilometres wide, so a sun that is anchored to the
   * origin only ever casts shadows onto the area around the origin.  The
   * light therefore follows the player: the direction stays the same, only
   * the anchor moves.
   */
  setSunFocus(point: THREE.Vector3) {
    this.sunFocus.copy(point);
    const dir = this.sunDirection();
    this.sun.target.position.copy(point);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(point).addScaledVector(dir, 160);
    this.sun.updateMatrixWorld();
  }

  /** (Re)build the environment map used for reflections. */
  refreshEnvironment(force = false) {
    if (!force && Math.abs(this.state.timeOfDay - this.lastEnvTime) < 0.4) return;
    this.lastEnvTime = this.state.timeOfDay;
    if (!this.pmrem) this.pmrem = new THREE.PMREMGenerator(this.renderer);
    if (this.envTarget) this.envTarget.dispose();
    this.envTarget = this.pmrem.fromScene(this.envScene, 0.04);
    return this.envTarget.texture;
  }

  dispose() {
    this.material.dispose();
    this.mesh.geometry.dispose();
    this.pmrem?.dispose();
    this.envTarget?.dispose();
  }
}

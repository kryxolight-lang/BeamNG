/**
 * Camera rig: chase, close chase, hood, bumper, cockpit, orbit, free cam and
 * the crash cam used during replays.
 */
import * as THREE from 'three';
import { clamp, damp, lerp } from '../core/math';
import type { CameraMode } from '../core/settings';
import type { VehicleSnapshot } from '../physics/types';

export interface CameraState {
  mode: CameraMode;
  orbitYaw: number;
  orbitPitch: number;
  orbitDistance: number;
  freePos: THREE.Vector3;
  freeYaw: number;
  freePitch: number;
  shake: number;
  fov: number;
}

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  state: CameraState = {
    mode: 'chase',
    orbitYaw: 0.6,
    orbitPitch: 0.28,
    orbitDistance: 9,
    freePos: new THREE.Vector3(),
    freeYaw: 0,
    freePitch: 0,
    shake: 0,
    fov: 62,
  };
  private smoothPos = new THREE.Vector3();
  private smoothTarget = new THREE.Vector3();
  private initialised = false;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.2, 6000);
  }

  setMode(mode: CameraMode) {
    this.state.mode = mode;
    if (mode === 'free') {
      const p = this.camera.position;
      this.state.freePos.copy(p);
      // the free camera keeps looking in the direction the camera had, so
      // the photo mode does not turn the view around
      const dir = this.camera.getWorldDirection(this.tmp);
      this.state.freeYaw = Math.atan2(dir.x, dir.z);
      this.state.freePitch = Math.asin(clamp(dir.y, -1, 1));
    }
  }

  cycleMode(): CameraMode {
    const order: CameraMode[] = ['chase', 'closeChase', 'hood', 'bumper', 'cockpit', 'orbit', 'free'];
    const idx = order.indexOf(this.state.mode);
    const next = order[(idx + 1) % order.length];
    this.setMode(next);
    return next;
  }

  addShake(amount: number) {
    this.state.shake = Math.min(1.4, this.state.shake + amount);
  }

  update(
    dt: number,
    car: VehicleSnapshot | null,
    input: { lookYaw: number; lookPitch: number; mouseDx: number; mouseDy: number; forward: number; right: number; up: number },
  ) {
    this.state.shake = Math.max(0, this.state.shake - dt * 1.8);
    if (!car) {
      this.updateFree(dt, input);
      return;
    }
    const pos = this.tmp.set(car.position[0], car.position[1], car.position[2]);
    const q = new THREE.Quaternion(car.quaternion[0], car.quaternion[1], car.quaternion[2], car.quaternion[3]);
    // the body frame is +X forward, +Y up, +Z right
    const forward = this.tmp2.set(1, 0, 0).applyQuaternion(q);

    switch (this.state.mode) {
      case 'chase':
        this.updateChase(dt, pos, forward, 7.4, 2.9, 0.16);
        break;
      case 'closeChase':
        this.updateChase(dt, pos, forward, 4.6, 1.85, 0.1);
        break;
      case 'hood': {
        const hood = new THREE.Vector3(0, 0.62, 0).applyQuaternion(q).add(pos);
        this.camera.position.copy(hood);
        const look = new THREE.Vector3(14, 0.35, 0).applyQuaternion(q).add(pos);
        this.camera.lookAt(look);
        break;
      }
      case 'bumper': {
        const nose = new THREE.Vector3(0, 0.28, 0).applyQuaternion(q).add(pos);
        const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
        this.camera.position.copy(nose).addScaledVector(fwd, 1.6);
        const look = new THREE.Vector3(20, 0.1, 0).applyQuaternion(q).add(pos);
        this.camera.lookAt(look);
        break;
      }
      case 'cockpit': {
        const seat = new THREE.Vector3(-0.35, 0.86, -0.32).applyQuaternion(q).add(pos);
        this.camera.position.copy(seat);
        const look = new THREE.Vector3(12, 0.72, 0).applyQuaternion(q).add(pos);
        this.camera.lookAt(look);
        break;
      }
      case 'orbit': {
        const yaw = this.state.orbitYaw;
        const pitch = this.state.orbitPitch;
        const dist = this.state.orbitDistance;
        const offset = new THREE.Vector3(
          Math.sin(yaw) * Math.cos(pitch) * dist,
          Math.sin(pitch) * dist + 1,
          Math.cos(yaw) * Math.cos(pitch) * dist,
        );
        this.camera.position.copy(pos).add(offset);
        this.camera.lookAt(pos.x, pos.y + 0.6, pos.z);
        break;
      }
      case 'free':
        this.updateFree(dt, input);
        break;
      case 'crash':
        this.updateChase(dt, pos, forward, 9.5, 3.6, 0.2);
        break;
    }

    // camera shake
    if (this.state.shake > 0.001) {
      const s = this.state.shake * 0.16;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
      this.camera.position.z += (Math.random() - 0.5) * s;
    }
  }

  private updateChase(
    dt: number,
    pos: THREE.Vector3,
    forward: THREE.Vector3,
    distance: number,
    height: number,
    lag: number,
  ) {
    // use a blend of the car heading and its velocity direction so drifts look good
    const dir = forward.clone();
    dir.y = 0;
    if (dir.lengthSq() < 1e-5) dir.set(1, 0, 0);
    dir.normalize();
    const desired = pos
      .clone()
      .addScaledVector(dir, -distance)
      .add(new THREE.Vector3(0, height, 0));
    if (!this.initialised) {
      this.smoothPos.copy(desired);
      this.initialised = true;
    }
    this.smoothPos.x = damp(this.smoothPos.x, desired.x, lag * 60, dt);
    this.smoothPos.y = damp(this.smoothPos.y, desired.y, lag * 60, dt);
    this.smoothPos.z = damp(this.smoothPos.z, desired.z, lag * 60, dt);
    const ground = this.smoothPos.y;
    this.camera.position.copy(this.smoothPos);
    if (this.camera.position.y < ground) this.camera.position.y = ground;
    this.smoothTarget.lerp(pos.clone().add(new THREE.Vector3(0, 0.9, 0)), clamp(dt * 12, 0, 1));
    this.camera.lookAt(this.smoothTarget);
  }

  private updateFree(
    dt: number,
    input: { lookYaw: number; lookPitch: number; mouseDx: number; mouseDy: number; forward: number; right: number; up: number },
  ) {
    this.state.freeYaw -= input.mouseDx * 0.0035 + input.lookYaw * dt * 1.6;
    this.state.freePitch = clamp(this.state.freePitch - input.mouseDy * 0.0035, -1.4, 1.4);
    const speed = (input.forward ? 1 : 0) * 26 + (input.right ? 1 : 0) * 18 + (input.up ? 1 : 0) * 18;
    const dir = new THREE.Vector3(
      Math.sin(this.state.freeYaw) * Math.cos(this.state.freePitch),
      Math.sin(this.state.freePitch),
      Math.cos(this.state.freeYaw) * Math.cos(this.state.freePitch),
    );
    const right = new THREE.Vector3(dir.z, 0, -dir.x).normalize();
    this.state.freePos.addScaledVector(dir, input.forward * speed * dt);
    this.state.freePos.addScaledVector(right, input.right * speed * dt);
    this.state.freePos.y += input.up * speed * dt;
    this.camera.position.copy(this.state.freePos);
    this.camera.lookAt(
      this.state.freePos.x + dir.x,
      this.state.freePos.y + dir.y,
      this.state.freePos.z + dir.z,
    );
    void lerp;
  }
}

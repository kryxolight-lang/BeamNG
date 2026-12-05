/**
 * Crash replay: records the player transform (and nearby traffic) so a crash
 * can be replayed in slow motion from any angle.
 */
import type { VehicleSnapshot } from '../physics/types';

export interface ReplayFrame {
  t: number;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  velocity: [number, number, number];
  wheelRotation: number[];
  wheelCompression: number[];
}

export class ReplayRecorder {
  frames: ReplayFrame[] = [];
  recording = false;
  private maxFrames = 900;
  private startTime = 0;
  private time = 0;

  start(time: number) {
    this.frames = [];
    this.recording = true;
    this.startTime = time;
    this.time = time;
  }

  stop() {
    this.recording = false;
  }

  capture(time: number, snapshot: VehicleSnapshot) {
    if (!this.recording) return;
    this.time = time;
    this.frames.push({
      t: time - this.startTime,
      position: [...snapshot.position] as [number, number, number],
      quaternion: [...snapshot.quaternion] as [number, number, number, number],
      velocity: [...snapshot.velocity] as [number, number, number],
      wheelRotation: snapshot.wheels.map((w) => w.rotation),
      wheelCompression: snapshot.wheels.map((w) => w.compression),
    });
    if (this.frames.length > this.maxFrames) {
      this.frames.shift();
      this.startTime = this.time;
      for (const f of this.frames) f.t -= 0;
    }
  }

  get duration() {
    if (this.frames.length < 2) return 0;
    return this.frames[this.frames.length - 1].t - this.frames[0].t;
  }

  sample(time: number): ReplayFrame | null {
    if (this.frames.length === 0) return null;
    const t = Math.max(this.frames[0].t, Math.min(this.frames[this.frames.length - 1].t, time));
    let i = 0;
    while (i < this.frames.length - 1 && this.frames[i + 1].t < t) i++;
    const a = this.frames[i];
    const b = this.frames[Math.min(this.frames.length - 1, i + 1)];
    const span = b.t - a.t || 1;
    const f = (t - a.t) / span;
    const lerp3 = (
      p: [number, number, number],
      q: [number, number, number],
    ): [number, number, number] => [
      p[0] + (q[0] - p[0]) * f,
      p[1] + (q[1] - p[1]) * f,
      p[2] + (q[2] - p[2]) * f,
    ];
    return {
      t,
      position: lerp3(a.position, b.position),
      quaternion: [
        a.quaternion[0] + (b.quaternion[0] - a.quaternion[0]) * f,
        a.quaternion[1] + (b.quaternion[1] - a.quaternion[1]) * f,
        a.quaternion[2] + (b.quaternion[2] - a.quaternion[2]) * f,
        a.quaternion[3] + (b.quaternion[3] - a.quaternion[3]) * f,
      ],
      velocity: lerp3(a.velocity, b.velocity),
      wheelRotation: a.wheelRotation.map((r, i2) => r + ((b.wheelRotation[i2] ?? r) - r) * f),
      wheelCompression: a.wheelCompression.map((c, i2) => c + ((b.wheelCompression[i2] ?? c) - c) * f),
    };
  }
}

export class ReplayPlayer {
  playing = false;
  time = 0;
  speed = 0.35;

  play(recorder: ReplayRecorder, fromStart = true) {
    this.playing = true;
    this.time = fromStart ? 0 : recorder.duration * 0.35;
  }

  stop() {
    this.playing = false;
  }

  update(dt: number, recorder: ReplayRecorder): ReplayFrame | null {
    if (!this.playing) return null;
    this.time += dt * this.speed;
    const dur = recorder.duration;
    if (this.time > dur) {
      this.time = 0;
    }
    return recorder.sample(this.time);
  }
}

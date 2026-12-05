/**
 * Web Audio engine.
 *
 * Everything is synthesised at runtime: engine note, turbo whine, backfires,
 * tyre squeal, gravel, wind, crashes, glass, indicators and a simple music
 * bed.  Crashes use a positional panner so you can hear where the hit was.
 */
import { assetUrl } from '../core/assets';
import { clamp, clamp01, lerp } from '../core/math';
import { impactSeverity } from '../game/crash';

export interface AudioVolumes {
  master: number;
  engine: number;
  sfx: number;
  music: number;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineGain!: GainNode;
  private sfxGain!: GainNode;
  private musicGain!: GainNode;
  /** the level of the music bed itself, the bus carries the volume slider */
  private musicLevel!: GainNode;
  private compressor!: DynamicsCompressorNode;

  // engine voices
  private osc1!: OscillatorNode;
  private osc2!: OscillatorNode;
  private osc3!: OscillatorNode;
  private engineFilter!: BiquadFilterNode;
  private engineNoise!: AudioBufferSourceNode;
  private engineNoiseGain!: GainNode;
  private turboOsc!: OscillatorNode;
  private turboGain!: GainNode;
  private engineStarted = false;

  // tyres
  private tyreNoise!: AudioBufferSourceNode;
  private tyreFilter!: BiquadFilterNode;
  private tyreGain!: GainNode;
  private surfaceNoise!: AudioBufferSourceNode;
  private surfaceFilter!: BiquadFilterNode;
  private surfaceGain!: GainNode;
  private windNoise!: AudioBufferSourceNode;
  private windFilter!: BiquadFilterNode;
  private windGain!: GainNode;

  // sample layers (the engine, the tyres and the impacts are recorded)
  private engineSampleSrc: AudioBufferSourceNode | null = null;
  private engineSampleFilter!: BiquadFilterNode;
  private engineSampleGain!: GainNode;
  private skidSampleSrc: AudioBufferSourceNode | null = null;
  private skidSampleFilter!: BiquadFilterNode;
  private skidSampleGain!: GainNode;
  private impactBuffer: AudioBuffer | null = null;

  private noiseBuffer!: AudioBuffer;
  private musicTimer = 0;
  private musicStep = 0;
  private lastBackfire = 0;

  volumes: AudioVolumes = { master: 0.8, engine: 0.9, sfx: 1, music: 0.5 };

  async start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    const ctx = this.ctx;

    this.master = ctx.createGain();
    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 22;
    this.compressor.ratio.value = 8;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.22;
    this.master.connect(this.compressor);
    this.compressor.connect(ctx.destination);

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineGain.connect(this.master);
    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = this.volumes.sfx;
    this.sfxGain.connect(this.master);
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.volumes.music;
    this.musicGain.connect(this.master);
    this.musicLevel = ctx.createGain();
    this.musicLevel.gain.value = 0;
    this.musicLevel.connect(this.musicGain);

    this.noiseBuffer = this.makeNoise(2);

    // ---- engine voices ----
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 900;
    this.engineFilter.Q.value = 1.1;
    this.engineFilter.connect(this.engineGain);

    this.osc1 = ctx.createOscillator();
    this.osc1.type = 'sawtooth';
    this.osc1.frequency.value = 60;
    const g1 = ctx.createGain();
    g1.gain.value = 0.5;
    this.osc1.connect(g1).connect(this.engineFilter);

    this.osc2 = ctx.createOscillator();
    this.osc2.type = 'square';
    this.osc2.frequency.value = 30;
    const g2 = ctx.createGain();
    g2.gain.value = 0.22;
    this.osc2.connect(g2).connect(this.engineFilter);

    this.osc3 = ctx.createOscillator();
    this.osc3.type = 'sawtooth';
    this.osc3.frequency.value = 90;
    const g3 = ctx.createGain();
    g3.gain.value = 0.12;
    this.osc3.connect(g3).connect(this.engineFilter);

    this.engineNoise = ctx.createBufferSource();
    this.engineNoise.buffer = this.noiseBuffer;
    this.engineNoise.loop = true;
    this.engineNoiseFilter = ctx.createBiquadFilter();
    this.engineNoiseFilter.type = 'bandpass';
    this.engineNoiseFilter.frequency.value = 400;
    this.engineNoiseFilter.Q.value = 0.8;
    this.engineNoiseGain = ctx.createGain();
    this.engineNoiseGain.gain.value = 0.1;
    this.engineNoise.connect(this.engineNoiseFilter).connect(this.engineNoiseGain).connect(this.engineGain);

    this.turboOsc = ctx.createOscillator();
    this.turboOsc.type = 'sine';
    this.turboOsc.frequency.value = 3000;
    this.turboGain = ctx.createGain();
    this.turboGain.gain.value = 0;
    this.turboOsc.connect(this.turboGain).connect(this.engineGain);

    // ---- tyres ----
    this.tyreNoise = ctx.createBufferSource();
    this.tyreNoise.buffer = this.noiseBuffer;
    this.tyreNoise.loop = true;
    this.tyreFilter = ctx.createBiquadFilter();
    this.tyreFilter.type = 'bandpass';
    this.tyreFilter.frequency.value = 1400;
    this.tyreFilter.Q.value = 7;
    this.tyreGain = ctx.createGain();
    this.tyreGain.gain.value = 0;
    this.tyreNoise.connect(this.tyreFilter).connect(this.tyreGain).connect(this.sfxGain);

    this.surfaceNoise = ctx.createBufferSource();
    this.surfaceNoise.buffer = this.noiseBuffer;
    this.surfaceNoise.loop = true;
    this.surfaceFilter = ctx.createBiquadFilter();
    this.surfaceFilter.type = 'bandpass';
    this.surfaceFilter.frequency.value = 700;
    this.surfaceFilter.Q.value = 0.9;
    this.surfaceGain = ctx.createGain();
    this.surfaceGain.gain.value = 0;
    this.surfaceNoise.connect(this.surfaceFilter).connect(this.surfaceGain).connect(this.sfxGain);

    this.windNoise = ctx.createBufferSource();
    this.windNoise.buffer = this.noiseBuffer;
    this.windNoise.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 700;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.windNoise.connect(this.windFilter).connect(this.windGain).connect(this.sfxGain);

    // ---- sample layers ----
    this.engineSampleFilter = ctx.createBiquadFilter();
    this.engineSampleFilter.type = 'lowpass';
    this.engineSampleFilter.frequency.value = 900;
    this.engineSampleGain = ctx.createGain();
    this.engineSampleGain.gain.value = 0;
    this.engineSampleFilter.connect(this.engineSampleGain).connect(this.engineGain);

    this.skidSampleFilter = ctx.createBiquadFilter();
    this.skidSampleFilter.type = 'bandpass';
    this.skidSampleFilter.frequency.value = 1600;
    this.skidSampleFilter.Q.value = 0.9;
    this.skidSampleGain = ctx.createGain();
    this.skidSampleGain.gain.value = 0;
    this.skidSampleFilter.connect(this.skidSampleGain).connect(this.sfxGain);

    void this.loadSamples();

    try {
      this.osc1.start();
      this.osc2.start();
      this.osc3.start();
      this.turboOsc.start();
      this.engineNoise.start();
      this.tyreNoise.start();
      this.surfaceNoise.start();
      this.windNoise.start();
      this.engineStarted = true;
    } catch (err) {
      console.warn('[audio] could not start voices', err);
    }
  }

  private engineNoiseFilter!: BiquadFilterNode;

  /**
   * Loads the recorded engine, tyre and impact sounds.  They are mixed
   * under the synthesised voices, so the engine keeps its shape but gains
   * the texture of a real recording.
   */
  private async loadSamples() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const load = async (name: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(assetUrl(`audio/${name}`));
        if (!res.ok) return null;
        const raw = await res.arrayBuffer();
        return await ctx.decodeAudioData(raw);
      } catch {
        return null;
      }
    };
    const [engine, skid, impact] = await Promise.all([
      load('engine.ogg'),
      load('skid.ogg'),
      load('impact.ogg'),
    ]);
    if (!this.ctx) return;
    if (engine) {
      const src = ctx.createBufferSource();
      src.buffer = engine;
      src.loop = true;
      src.connect(this.engineSampleFilter);
      src.start();
      this.engineSampleSrc = src;
    }
    if (skid) {
      const src = ctx.createBufferSource();
      src.buffer = skid;
      src.loop = true;
      src.connect(this.skidSampleFilter);
      src.start();
      this.skidSampleSrc = src;
    }
    this.impactBuffer = impact;
  }

  private makeNoise(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = white * 0.7 + last * 3;
    }
    return buffer;
  }

  setVolumes(v: Partial<AudioVolumes>) {
    this.volumes = { ...this.volumes, ...v };
    if (!this.ctx) return;
    // The master bus carries the overall level, the sfx and music buses
    // carry their own sliders.  The engine volume is applied to the engine
    // voices themselves, because their gain is driven by the revs.
    this.master.gain.value = this.volumes.master;
    this.sfxGain.gain.value = this.volumes.sfx;
    this.musicGain.gain.value = this.volumes.music;
  }

  /**
   * @param rpm engine speed
   * @param load 0..1 throttle/load
   * @param boost turbo boost 0..1
   * @param damage engine damage 0..1
   * @param running engine on
   * @param base fundamental frequency of the engine (Hz)
   * @param cylinders
   */
  updateEngine(
    dt: number,
    rpm: number,
    load: number,
    boost: number,
    damage: number,
    running: boolean,
    base = 60,
    cylinders = 4,
  ) {
    if (!this.ctx || !this.engineStarted) return;
    const now = this.ctx.currentTime;
    const fire = base * (cylinders / 2);
    const freq = running ? clamp(fire * (rpm / 60), 12, 4200) : 0;
    const smoothing = 0.06;
    this.osc1.frequency.setTargetAtTime(freq, now, smoothing);
    this.osc2.frequency.setTargetAtTime(freq * 0.5, now, smoothing);
    this.osc3.frequency.setTargetAtTime(freq * 1.5, now, smoothing);
    this.engineFilter.frequency.setTargetAtTime(
      lerp(420, 3400, clamp01(rpm / 7000)) * (0.6 + load * 0.7),
      now,
      0.08,
    );
    this.engineNoiseFilter.frequency.setTargetAtTime(clamp(freq * 3, 120, 3200), now, 0.1);

    const rattle = damage > 0.3 ? (Math.random() < damage * 0.08 ? 1.5 : 1) : 1;
    const vol = running ? (0.1 + load * 0.26 + clamp01(rpm / 8000) * 0.16) * rattle : 0;
    this.engineGain.gain.setTargetAtTime(vol * this.volumes.engine, now, 0.05);
    this.engineNoiseGain.gain.setTargetAtTime(running ? 0.06 + load * 0.1 : 0, now, 0.08);

    // the recorded engine follows the revs, it only carries the texture
    if (this.engineSampleSrc) {
      const rate = clamp(0.55 + (rpm / 3000) * 1.35, 0.5, 2.4);
      this.engineSampleSrc.playbackRate.setTargetAtTime(rate, now, 0.07);
      this.engineSampleFilter.frequency.setTargetAtTime(
        lerp(500, 2600, clamp01(rpm / 7000)) * (0.7 + load * 0.5),
        now,
        0.09,
      );
      this.engineSampleGain.gain.setTargetAtTime(
        running ? (0.05 + load * 0.1 + clamp01(rpm / 8000) * 0.05) : 0,
        now,
        0.07,
      );
    }

    // turbo whine
    this.turboOsc.frequency.setTargetAtTime(2200 + boost * 5200, now, 0.12);
    this.turboGain.gain.setTargetAtTime(running ? boost * 0.055 : 0, now, 0.15);

    // backfire on overrun
    if (running && load < 0.05 && rpm > 2200 && now - this.lastBackfire > 0.4 && Math.random() < 0.35) {
      this.lastBackfire = now;
      this.backfire();
    }
    void dt;
  }

  updateTyres(dt: number, slip: number, speed: number, surface: string, offRoad: boolean) {
    if (!this.ctx || !this.engineStarted) return;
    const now = this.ctx.currentTime;
    const squeal = clamp01(slip) * clamp01(speed / 12);
    this.tyreFilter.frequency.setTargetAtTime(900 + squeal * 1500, now, 0.05);
    this.tyreGain.gain.setTargetAtTime(squeal * 0.24, now, 0.05);

    // the recorded tyre scrub, mixed under the squeal
    if (this.skidSampleSrc) {
      this.skidSampleSrc.playbackRate.setTargetAtTime(clamp(0.7 + speed / 90, 0.6, 2.2), now, 0.08);
      this.skidSampleFilter.frequency.setTargetAtTime(1100 + squeal * 1400, now, 0.06);
      this.skidSampleGain.gain.setTargetAtTime(squeal * 0.2, now, 0.05);
    }

    const rough = offRoad ? clamp01(speed / 30) : 0;
    const freq =
      surface === 'gravel' ? 1400 : surface === 'dirt' ? 900 : surface === 'sand' ? 700 : surface === 'grass' ? 500 : 320;
    this.surfaceFilter.frequency.setTargetAtTime(freq, now, 0.1);
    this.surfaceGain.gain.setTargetAtTime(rough * 0.14, now, 0.1);

    this.windFilter.frequency.setTargetAtTime(300 + speed * 22, now, 0.15);
    this.windGain.gain.setTargetAtTime(clamp01((speed - 8) / 60) * 0.14, now, 0.15);
    void dt;
  }

  private burst(
    duration: number,
    freq: number,
    q: number,
    gain: number,
    position?: { x: number; y: number; z: number },
    type: BiquadFilterType = 'bandpass',
  ) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(filter).connect(g);
    if (position) {
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 6;
      panner.maxDistance = 260;
      panner.positionX.value = position.x;
      panner.positionY.value = position.y;
      panner.positionZ.value = position.z;
      g.connect(panner).connect(this.sfxGain);
    } else {
      g.connect(this.sfxGain);
    }
    src.start(now);
    src.stop(now + duration + 0.05);
  }

  /** Metallic impact - energy scales the loudness and brightness. */
  crash(energy: number, position?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const e = impactSeverity(energy);
    const gain = 0.12 + e * 0.55;

    // the recorded hit, played once and panned to the impact
    if (this.impactBuffer) {
      const ctx = this.ctx;
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.impactBuffer;
      src.playbackRate.value = 0.86 + Math.random() * 0.28 - e * 0.12;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.18 + e * 0.52, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.7 + e * 0.5);
      src.connect(g);
      if (position) {
        const panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = 6;
        panner.maxDistance = 260;
        panner.positionX.value = position.x;
        panner.positionY.value = position.y;
        panner.positionZ.value = position.z;
        g.connect(panner).connect(this.sfxGain);
      } else {
        g.connect(this.sfxGain);
      }
      src.start(now);
      src.stop(now + 1.4);
    }

    this.burst(0.18 + e * 0.4, 220 + e * 900, 1.1, gain, position);
    this.burst(0.1 + e * 0.2, 2400 + e * 2600, 2.4, gain * 0.5, position);
    // ringing metal
    if (e > 0.25 && this.ctx) {
      const ctx = this.ctx;
      const now = ctx.currentTime;
      for (let i = 0; i < 3; i++) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = 180 + i * 340 + Math.random() * 90;
        const g = ctx.createGain();
        g.gain.setValueAtTime(gain * 0.22 * (1 - i * 0.25), now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.5 + e);
        osc.connect(g);
        if (position) {
          const panner = ctx.createPanner();
          panner.positionX.value = position.x;
          panner.positionY.value = position.y;
          panner.positionZ.value = position.z;
          panner.distanceModel = 'inverse';
          panner.refDistance = 8;
          g.connect(panner).connect(this.sfxGain);
        } else {
          g.connect(this.sfxGain);
        }
        osc.start(now);
        osc.stop(now + 0.6 + e);
      }
    }
  }

  glassBreak(position?: { x: number; y: number; z: number }) {
    this.burst(0.45, 5200, 1.2, 0.28, position, 'highpass');
    this.burst(0.2, 2600, 3.2, 0.18, position);
  }

  scrape(intensity: number, position?: { x: number; y: number; z: number }) {
    this.burst(0.14, 3200 + intensity * 2600, 6, 0.06 + intensity * 0.1, position);
  }

  backfire() {
    if (!this.ctx) return;
    this.burst(0.09, 420, 1.4, 0.2);
    this.burst(0.05, 1800, 2, 0.12);
  }

  horn(on: boolean) {
    if (!this.ctx) return;
    if (on && !this.hornOsc) {
      const ctx = this.ctx;
      const g = ctx.createGain();
      g.gain.value = 0.12;
      g.connect(this.sfxGain);
      const o1 = ctx.createOscillator();
      o1.type = 'square';
      o1.frequency.value = 420;
      const o2 = ctx.createOscillator();
      o2.type = 'square';
      o2.frequency.value = 522;
      const g2 = ctx.createGain();
      g2.gain.value = 0.6;
      o1.connect(g);
      o2.connect(g2).connect(g);
      o1.start();
      o2.start();
      this.hornOsc = o1;
      this.hornOsc2 = o2;
    } else if (!on && this.hornOsc) {
      this.hornOsc.stop();
      this.hornOsc2?.stop();
      this.hornOsc = null;
      this.hornOsc2 = null;
    }
  }

  private hornOsc: OscillatorNode | null = null;
  private hornOsc2: OscillatorNode | null = null;

  indicatorTick() {
    this.burst(0.045, 2400, 5, 0.09);
  }

  gearShift() {
    this.burst(0.07, 900, 3, 0.12);
  }

  /** Very simple procedural music bed. */
  updateMusic(dt: number, playing: boolean) {
    if (!this.ctx || !this.engineStarted) return;
    this.musicLevel.gain.setTargetAtTime(playing ? 0.12 : 0, this.ctx.currentTime, 0.4);
    if (!playing) return;
    this.musicTimer -= dt;
    if (this.musicTimer > 0) return;
    this.musicTimer = 0.32;
    const scale = [0, 3, 5, 7, 10];
    const root = 55;
    const step = scale[this.musicStep % scale.length];
    const octave = this.musicStep % 8 < 4 ? 1 : 2;
    this.musicStep++;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = root * octave * Math.pow(2, step / 12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.5, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    osc.connect(g).connect(this.musicLevel);
    osc.start(now);
    osc.stop(now + 0.5);
  }

  /** UI click / beep. */
  beep(freq = 660, duration = 0.06, gain = 0.08) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g).connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  dispose() {
    this.ctx?.close();
    this.ctx = null;
  }
}

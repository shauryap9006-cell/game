import { PERF_FLAGS } from '../core/perfFlags';
import { SurfaceType } from '../core/types';
import { LAKE_CENTER_X, LAKE_CENTER_Z, getStreamCenterX } from '../utils/noise';
import { clamp } from '../utils/random';

/**
 * 100% Procedural Web Audio API Forest Soundscape (zero external audio files):
 * - Continuous wind bed (band-passed pink noise modulated by global wind strength)
 * - Proximity-attenuated babbling stream & waterfall rush
 * - Generative warm pentatonic ambient music pad that shifts chords from dawn -> midday -> sunset -> night
 * - Procedural daytime birdsong chirps & nighttime cricket trills
 * - Surface-aware footsteps (grass, dirt, leaves, stone, water splash)
 * - Jump / cape glide whoosh, tree-shake leaf shower rustle, and Sun-Dew Orb harmonic chime
 */
export class ForestSoundscape {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private waterFilter: BiquadFilterNode | null = null;
  private waterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private initialized = false;
  private birdTimer = 2.0;
  private cricketTimer = 1.2;
  private padTimer = 0.6;
  private padIndex = 0;
  private paramAccum = 0;
  private lastWindMod = -1;
  private lastWaterMod = -1;

  private cleanupAfterEnd(src: AudioScheduledSourceNode, ...nodes: AudioNode[]): void {
    if (!PERF_FLAGS.opt_governor_ui_audio) return;
    src.onended = () => {
      try {
        src.disconnect();
        for (const n of nodes) n.disconnect();
      } catch {
        // Ignore already disconnected audio nodes
      }
    };
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.42;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Create reusable 3-second pink-ish noise buffer for wind, water, leaves & footsteps
      const length = ctx.sampleRate * 3;
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
        b6 = white * 0.115926;
      }
      this.noiseBuffer = buf;

      // Continuous wind breeze layer
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = buf;
      windSrc.loop = true;
      const wFilter = ctx.createBiquadFilter();
      wFilter.type = 'bandpass';
      wFilter.frequency.value = 340;
      wFilter.Q.value = 1.4;
      const wGain = ctx.createGain();
      wGain.gain.value = 0.14;
      windSrc.connect(wFilter);
      wFilter.connect(wGain);
      wGain.connect(master);
      windSrc.start();
      this.windFilter = wFilter;
      this.windGain = wGain;

      // Continuous stream & waterfall layer (volume scales with hero distance to stream/falls)
      const waterSrc = ctx.createBufferSource();
      waterSrc.buffer = buf;
      waterSrc.loop = true;
      const watFilter = ctx.createBiquadFilter();
      watFilter.type = 'bandpass';
      watFilter.frequency.value = 950;
      watFilter.Q.value = 0.7;
      const watGain = ctx.createGain();
      watGain.gain.value = 0.0;
      waterSrc.connect(watFilter);
      watFilter.connect(watGain);
      watGain.connect(master);
      waterSrc.start();
      this.waterFilter = watFilter;
      this.waterGain = watGain;

      this.initialized = true;
    } catch {
      // Headless browser without audio device — degrade gracefully
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.08);
    }
  }

  public setPaused(paused: boolean): void {
    if (!this.ctx) return;
    if (paused && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    } else if (!paused && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public update(
    dt: number,
    windStrength: number,
    nightFactor: number,
    heroX: number,
    heroZ: number
  ): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') {
      return;
    }
    const now = this.ctx.currentTime;
    const useGate = PERF_FLAGS.opt_governor_ui_audio;
    if (useGate) {
      this.paramAccum += dt;
    }
    const updateAudioParams = !useGate || this.paramAccum >= 0.1;
    if (updateAudioParams) {
      this.paramAccum = 0;
      // 1. Modulate wind filter cutoff & gain with live global wind
      if (this.windFilter && this.windGain) {
        if (!useGate || Math.abs(windStrength - this.lastWindMod) > 0.015) {
          this.lastWindMod = windStrength;
          this.windFilter.frequency.setTargetAtTime(240 + windStrength * 290, now, 0.25);
          this.windGain.gain.setTargetAtTime(clamp(0.08 + windStrength * 0.14, 0.05, 0.34), now, 0.25);
        }
      }

      // 2. Attenuate stream, waterfall & Mirror Lake water ambience by proximity
      if (this.waterGain && this.waterFilter) {
        const streamX = getStreamCenterX(heroZ);
        const dStream = Math.abs(heroX - streamX);
        const dFalls = Math.hypot(heroX - 48, heroZ - -24);
        const dLake = Math.hypot(heroX - LAKE_CENTER_X, heroZ - LAKE_CENTER_Z);
        const proximity = Math.max(
          clamp(1 - dStream / 32, 0, 1) * 0.65,
          clamp(1 - dFalls / 42, 0, 1) * 1.0,
          clamp(1 - (dLake - 22) / 48, 0, 1) * 0.52
        );
        if (!useGate || Math.abs(proximity - this.lastWaterMod) > 0.015) {
          this.lastWaterMod = proximity;
          this.waterGain.gain.setTargetAtTime(proximity * 0.32, now, 0.2);
          this.waterFilter.frequency.setTargetAtTime(700 + proximity * 650, now, 0.2);
        }
      }
    }

    // 3. Daytime songbirds
    if (nightFactor < 0.55) {
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        this.birdTimer = 2.6 + Math.random() * 4.5;
        this.playBirdChirp();
      }
    }

    // 4. Dusk & nighttime crickets
    if (nightFactor > 0.35) {
      this.cricketTimer -= dt;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 1.4 + Math.random() * 2.4;
        this.playCricketTrill(nightFactor);
      }
    }

    // 5. Soft generative Ghibli-inspired pentatonic music pad shifting with time of day
    this.padTimer -= dt;
    if (this.padTimer <= 0) {
      this.padTimer = 5.4 + Math.random() * 2.2;
      this.playMusicPadNote(nightFactor);
    }
  }

  public playFootstep(surface: SurfaceType, sprinting: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const pitchJitter = 0.92 + Math.random() * 0.16;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = pitchJitter;

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    let dur = 0.085;
    let vol = sprinting ? 0.18 : 0.11;

    if (surface === 'leaves') {
      filter.type = 'highpass';
      filter.frequency.value = 1800 * pitchJitter;
      dur = 0.12;
      vol *= 1.15;
    } else if (surface === 'stone') {
      filter.type = 'bandpass';
      filter.frequency.value = 1400 * pitchJitter;
      filter.Q.value = 2.4;
      dur = 0.065;
    } else if (surface === 'water') {
      filter.type = 'bandpass';
      filter.frequency.value = 900 * pitchJitter;
      filter.Q.value = 0.9;
      dur = 0.16;
      vol *= 1.35;
    } else if (surface === 'dirt') {
      filter.type = 'bandpass';
      filter.frequency.value = 620 * pitchJitter;
      filter.Q.value = 1.2;
    } else {
      // Soft grass rustle
      filter.type = 'bandpass';
      filter.frequency.value = 1100 * pitchJitter;
      filter.Q.value = 1.1;
      dur = 0.095;
    }

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    this.cleanupAfterEnd(src, filter, gain);
    src.start(now, Math.random() * 1.8, dur + 0.02);
  }

  public playJump(isGlide = false): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isGlide ? 340 : 420, now);
    filter.frequency.exponentialRampToValueAtTime(isGlide ? 680 : 980, now + 0.18);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    this.cleanupAfterEnd(src, filter, gain);
    src.start(now, Math.random(), 0.26);
  }

  public playTreeShake(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1600, now);
    filter.frequency.exponentialRampToValueAtTime(750, now + 0.65);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    this.cleanupAfterEnd(src, filter, gain);
    src.start(now, Math.random(), 0.75);
  }

  public playOrbChime(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      const t = now + idx * 0.065;
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.14, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.95);
      osc.connect(g);
      g.connect(this.masterGain);
      this.cleanupAfterEnd(osc, g);
      osc.start(t);
      osc.stop(t + 1.0);
    });
  }

  private playShortTone(type: OscillatorType, startFreq: number, endFreq: number, dur: number, vol: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0005, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    this.cleanupAfterEnd(osc, g);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  public playAxeChop(): void {
    this.playShortTone('triangle', 190, 68, 0.14, 0.24);
  }

  public playScytheSwish(): void {
    this.playShortTone('sine', 780, 260, 0.16, 0.12);
  }

  public playBoltCast(): void {
    this.playShortTone('sine', 640, 1180, 0.18, 0.14);
  }

  public playBuildHammer(): void {
    this.playShortTone('square', 240, 120, 0.12, 0.11);
  }

  public playPlayerHurt(): void {
    this.playShortTone('sawtooth', 210, 82, 0.22, 0.16);
  }

  public playLandmarkChime(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [293.66, 440.0, 587.33, 880.0];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      const t = now + idx * 0.09;
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 1.5);
      osc.connect(g);
      g.connect(this.masterGain);
      this.cleanupAfterEnd(osc, g);
      osc.start(t);
      osc.stop(t + 1.6);
    });
  }

  private playBirdChirp(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const base = 2100 + Math.random() * 1400;
    const notes = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < notes; i++) {
      const t = now + i * 0.11;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base, t);
      osc.frequency.exponentialRampToValueAtTime(base * (1.22 + Math.random() * 0.25), t + 0.05);
      osc.frequency.exponentialRampToValueAtTime(base * 0.92, t + 0.09);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0005, t);
      g.gain.linearRampToValueAtTime(0.032, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.095);
      osc.connect(g);
      g.connect(this.masterGain);
      this.cleanupAfterEnd(osc, g);
      osc.start(t);
      osc.stop(t + 0.11);
    }
  }

  private playCricketTrill(nightFactor: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const freq = 4100 + Math.random() * 550;
    for (let i = 0; i < 4; i++) {
      const t = now + i * 0.055;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.015 * nightFactor, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.042);
      osc.connect(g);
      g.connect(this.masterGain);
      this.cleanupAfterEnd(osc, g);
      osc.start(t);
      osc.stop(t + 0.045);
    }
  }

  private playMusicPadNote(nightFactor: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    // Warm Lydian/Pentatonic daytime notes vs dreamy minor-9th twilight/night notes
    const dayScale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25];
    const nightScale = [220.0, 261.63, 293.66, 329.63, 392.0, 493.88];
    const scale = nightFactor > 0.5 ? nightScale : dayScale;
    const f1 = scale[this.padIndex % scale.length];
    const f2 = scale[(this.padIndex + 2) % scale.length] * 0.5;
    this.padIndex = (this.padIndex + 1 + Math.floor(Math.random() * 2)) % scale.length;

    for (const freq of [f1, f2]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 650;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0005, now);
      g.gain.linearRampToValueAtTime(0.036, now + 1.8);
      g.gain.exponentialRampToValueAtTime(0.0005, now + 6.4);
      osc.connect(filter);
      filter.connect(g);
      g.connect(this.masterGain);
      this.cleanupAfterEnd(osc, filter, g);
      osc.start(now);
      osc.stop(now + 6.6);
    }
  }

  public dispose(): void {
    this.initialized = false;
    this.masterGain = null;
    this.windFilter = null;
    this.windGain = null;
    this.waterFilter = null;
    this.waterGain = null;
    this.noiseBuffer = null;
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

// Procedural SFX (WebAudio). No external audio files needed.
// One shared AudioContext for the whole game: vehicles.js engine/explosion use it too.

class SFX {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.muted = false;
    this.volume = 0.8;
    this.last = Object.create(null);
    this.unlockAudio = () => {
      const context = this.ensure();
      if (context?.state === 'suspended') {
        context.resume().catch((error) => console.warn('Audio could not be resumed.', error));
      }
    };
    window.addEventListener('pointerdown', this.unlockAudio, { once: true, capture: true });
    window.addEventListener('keydown', this.unlockAudio, { once: true, capture: true });
    window.addEventListener('touchstart', this.unlockAudio, { once: true, capture: true });
  }

  // Call from a user gesture (key / click). Safe to call many times.
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    this.ctx = new AC();
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(comp).connect(this.ctx.destination);
    const length = this.ctx.sampleRate * 2;
    this.noiseBuffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return this.ctx;
  }

  get output() {
    return this.master;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
    return this.muted;
  }

  // Simple per-sound throttle so spammy events cannot stack up.
  ready(name, minGap) {
    const now = performance.now();
    if (now - (this.last[name] ?? -1e9) < minGap) return false;
    this.last[name] = now;
    return true;
  }

  // ---- building blocks --------------------------------------------------
  noise({ dur = 0.2, type = 'lowpass', freq = 1000, freqEnd = null, q = 0.8, gain = 0.3, attack = 0.002, delay = 0, pan = 0 }) {
    const ctx = this.ensure();
    if (!ctx || !this.master) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, t);
    if (freqEnd) filter.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = src.connect(filter).connect(g);
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      node = node.connect(p);
    }
    node.connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  tone({ freq = 440, freqEnd = null, dur = 0.2, type = 'sine', gain = 0.2, attack = 0.005, delay = 0, detune = 0, lowpass = 0 }) {
    const ctx = this.ensure();
    if (!ctx || !this.master) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.detune.value = detune;
    osc.frequency.setValueAtTime(freq, t);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(10, freqEnd), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (lowpass) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lowpass;
      node = osc.connect(f);
    }
    node.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  // ---- player ----------------------------------------------------------
  footstep(running = false, side = 1) {
    if (!this.ready('step', 90)) return;
    const v = running ? 1 : 0.7;
    const jitter = 0.85 + Math.random() * 0.3;
    // heel thud + short scuff (leather school shoes on concrete)
    this.noise({ dur: 0.07, type: 'bandpass', freq: 1500 * jitter, q: 1.2, gain: 0.11 * v, pan: side * 0.15 });
    this.tone({ freq: 130 * jitter, freqEnd: 60, dur: 0.07, type: 'sine', gain: 0.1 * v });
    this.noise({ dur: 0.05, type: 'highpass', freq: 3800, q: 0.6, gain: 0.03 * v, delay: 0.015 });
  }

  jump() {
    if (!this.ready('jump', 120)) return;
    this.noise({ dur: 0.16, type: 'bandpass', freq: 500, freqEnd: 1600, q: 0.9, gain: 0.08 });
    this.tone({ freq: 220, freqEnd: 360, dur: 0.1, type: 'triangle', gain: 0.05 });
  }

  land(strength = 0.5) {
    if (!this.ready('land', 120)) return;
    const s = Math.min(1, 0.4 + strength * 0.6);
    this.noise({ dur: 0.12, type: 'lowpass', freq: 900, q: 0.7, gain: 0.2 * s });
    this.tone({ freq: 110, freqEnd: 45, dur: 0.14, type: 'sine', gain: 0.22 * s });
  }

  hurt() {
    if (!this.ready('hurt', 150)) return;
    this.noise({ dur: 0.14, type: 'lowpass', freq: 1800, freqEnd: 300, q: 0.7, gain: 0.3 });
    this.tone({ freq: 160, freqEnd: 60, dur: 0.18, type: 'sawtooth', gain: 0.14, lowpass: 600 });
  }

  deny() {
    if (!this.ready('deny', 250)) return;
    this.tone({ freq: 210, dur: 0.09, type: 'square', gain: 0.06, lowpass: 900 });
    this.tone({ freq: 150, dur: 0.13, type: 'square', gain: 0.06, lowpass: 900, delay: 0.09 });
  }

  // ---- skills ----------------------------------------------------------
  cast() {
    // short "evoker" style summoning chime used by all three skills
    this.tone({ freq: 880, freqEnd: 1320, dur: 0.18, type: 'sine', gain: 0.07 });
    this.tone({ freq: 1320, freqEnd: 1760, dur: 0.24, type: 'sine', gain: 0.05, delay: 0.05 });
    this.noise({ dur: 0.25, type: 'highpass', freq: 5000, q: 0.5, gain: 0.04 });
  }

  dash() {
    this.noise({ dur: 0.34, type: 'bandpass', freq: 700, freqEnd: 4200, q: 1.1, gain: 0.22 });
    this.tone({ freq: 180, freqEnd: 90, dur: 0.28, type: 'sawtooth', gain: 0.07, lowpass: 700 });
  }

  slash(delay = 0) {
    this.noise({ dur: 0.2, type: 'bandpass', freq: 2200, freqEnd: 6500, q: 1.6, gain: 0.2, delay });
    this.tone({ freq: 1800, freqEnd: 700, dur: 0.18, type: 'triangle', gain: 0.07, delay });
    this.tone({ freq: 2700, freqEnd: 1200, dur: 0.14, type: 'sine', gain: 0.04, delay: delay + 0.01 });
  }

  evokerDraw() {
    // holster click + a rising metallic slide
    this.noise({ dur: 0.05, type: 'bandpass', freq: 3200, q: 3, gain: 0.12 });
    this.tone({ freq: 900, freqEnd: 1500, dur: 0.12, type: 'triangle', gain: 0.04, delay: 0.04 });
  }

  evokerShot() {
    // sharp crack, low thump, then glass shattering
    this.noise({ dur: 0.18, type: 'highpass', freq: 1800, q: 0.6, gain: 0.42 });
    this.noise({ dur: 0.3, type: 'lowpass', freq: 900, freqEnd: 120, q: 0.7, gain: 0.3 });
    this.tone({ freq: 150, freqEnd: 45, dur: 0.35, type: 'triangle', gain: 0.35 });
    for (let i = 0; i < 9; i++) {
      this.tone({ freq: 2200 + Math.random() * 3800, freqEnd: 1600 + Math.random() * 1200, dur: 0.12 + Math.random() * 0.2, type: 'sine', gain: 0.028, delay: 0.04 + i * 0.035 + Math.random() * 0.03, attack: 0.002 });
    }
    this.noise({ dur: 0.5, type: 'bandpass', freq: 5200, q: 1.2, gain: 0.12, delay: 0.05 });
  }

  personaAppear(big = false) {
    const base = big ? 110 : 220;
    for (let i = 0; i < 4; i++) {
      this.tone({ freq: base * (1 + i * 0.5), freqEnd: base * (1 + i * 0.5) * 1.5, dur: 0.55, type: 'sine', gain: 0.045, delay: i * 0.04, attack: 0.15 });
    }
    this.noise({ dur: 0.6, type: 'bandpass', freq: 400, freqEnd: 3000, q: 0.8, gain: 0.1, attack: 0.2 });
  }

  strike(size = 1) {
    if (!this.ready('strike', 60)) return;
    this.noise({ dur: 0.5 * size, type: 'lowpass', freq: 3500, freqEnd: 120, q: 0.6, gain: 0.34 });
    this.tone({ freq: 95, freqEnd: 28, dur: 0.55 * size, type: 'triangle', gain: 0.4, lowpass: 400 });
    this.tone({ freq: 1200, freqEnd: 300, dur: 0.25, type: 'sawtooth', gain: 0.05, lowpass: 3000 });
  }

  blast() {
    this.strike(1.4);
    this.tone({ freq: 440, freqEnd: 110, dur: 0.9, type: 'sine', gain: 0.1, delay: 0.02 });
    this.noise({ dur: 1.0, type: 'lowpass', freq: 1200, freqEnd: 80, q: 0.5, gain: 0.18, delay: 0.1 });
  }

  explosion(size = 1) {
    if (!this.ready('explosion', 75)) return;
    const level = Math.min(1.4, Math.max(0.35, size));
    this.tone({ freq: 72, freqEnd: 24, dur: 0.72, type: 'sine', gain: 0.35 * level });
    this.tone({ freq: 48, freqEnd: 20, dur: 0.9, type: 'triangle', gain: 0.3 * level, delay: 0.025, lowpass: 180 });
    this.noise({ dur: 0.58, type: 'lowpass', freq: 2800, freqEnd: 100, q: 0.65, gain: 0.34 * level, attack: 0.006 });
    this.noise({ dur: 0.34, type: 'highpass', freq: 3600, freqEnd: 900, q: 0.8, gain: 0.09 * level, delay: 0.12 });
    this.noise({ dur: 0.42, type: 'bandpass', freq: 1800, freqEnd: 420, q: 1.4, gain: 0.11 * level, delay: 0.23 });
  }

  dominationCharge() {
    // rising sweep + sub drone while the big Persona manifests
    this.tone({ freq: 60, freqEnd: 140, dur: 3.0, type: 'sawtooth', gain: 0.1, attack: 0.6, lowpass: 380 });
    this.tone({ freq: 220, freqEnd: 1760, dur: 2.4, type: 'sine', gain: 0.07, attack: 0.5 });
    this.noise({ dur: 2.6, type: 'bandpass', freq: 200, freqEnd: 5000, q: 0.9, gain: 0.1, attack: 0.8 });
  }

  lightning() {
    this.strike(1.2);
    this.noise({ dur: 0.9, type: 'bandpass', freq: 900, freqEnd: 140, q: 0.7, gain: 0.2, delay: 0.05 });
  }

  // ---- world -----------------------------------------------------------
  npcHit(killed = false) {
    if (!this.ready('npchit', 70)) return;
    this.noise({ dur: 0.09, type: 'lowpass', freq: 1400, q: 0.8, gain: 0.16 });
    this.tone({ freq: 140, freqEnd: 70, dur: 0.1, type: 'sine', gain: 0.14 });
    if (killed) this.tone({ freq: 90, freqEnd: 40, dur: 0.22, type: 'triangle', gain: 0.12, delay: 0.04 });
  }

  carDoor(open = true) {
    this.noise({ dur: 0.09, type: 'bandpass', freq: open ? 1100 : 800, q: 1.4, gain: 0.18 });
    this.tone({ freq: open ? 150 : 110, freqEnd: 70, dur: 0.12, type: 'square', gain: 0.07, lowpass: 500, delay: 0.02 });
    this.noise({ dur: 0.12, type: 'highpass', freq: 3000, q: 0.5, gain: 0.05, delay: 0.06 });
  }

  hijack() {
    this.carDoor(true);
    this.tone({ freq: 392, dur: 0.08, type: 'square', gain: 0.045, lowpass: 2000, delay: 0.1 });
    this.tone({ freq: 523, dur: 0.12, type: 'square', gain: 0.045, lowpass: 2000, delay: 0.18 });
  }

  crash(strength = 0.5) {
    if (!this.ready('crash', 140)) return;
    const s = Math.min(1, 0.3 + strength);
    this.noise({ dur: 0.28, type: 'bandpass', freq: 1800, freqEnd: 400, q: 0.7, gain: 0.3 * s });
    this.tone({ freq: 120, freqEnd: 50, dur: 0.22, type: 'triangle', gain: 0.25 * s });
    this.noise({ dur: 0.3, type: 'highpass', freq: 4500, q: 0.5, gain: 0.08 * s, delay: 0.03 });
  }

  gunshot(distance = 0) {
    if (!this.ready('gunshot', 38)) return;
    const attenuation = 1 / (1 + Math.max(0, distance) * 0.065);
    this.noise({ dur: 0.075, type: 'highpass', freq: 4400, freqEnd: 1300, q: 0.75, gain: 0.28 * attenuation, attack: 0.001 });
    this.noise({ dur: 0.16, type: 'lowpass', freq: 1100, freqEnd: 180, q: 0.65, gain: 0.13 * attenuation, delay: 0.008 });
    this.tone({ freq: 155, freqEnd: 54, dur: 0.11, type: 'triangle', gain: 0.2 * attenuation });
  }

  bulletHit() {
    if (!this.ready('bullet-hit', 55)) return;
    this.noise({ dur: 0.045, type: 'bandpass', freq: 1900, freqEnd: 700, q: 1.2, gain: 0.1 });
    this.tone({ freq: 260, freqEnd: 110, dur: 0.065, type: 'triangle', gain: 0.08 });
  }

  scream(distance = 0, urgency = 1) {
    if (distance > 42 || !this.ready('scream', 520)) return;
    const attenuation = Math.max(0, 1 - distance / 48) * Math.min(1, Math.max(0.35, urgency));
    const base = 390 + Math.random() * 110;
    this.tone({ freq: base, freqEnd: base * 1.7, dur: 0.24, type: 'triangle', gain: 0.11 * attenuation });
    this.tone({ freq: base * 1.48, freqEnd: base * 1.12, dur: 0.28, type: 'sine', gain: 0.055 * attenuation, delay: 0.06 });
    this.noise({ dur: 0.11, type: 'bandpass', freq: 1250, freqEnd: 2300, q: 1.4, gain: 0.035 * attenuation, delay: 0.025 });
  }

  wantedUp() {
    this.tone({ freq: 660, dur: 0.1, type: 'square', gain: 0.05, lowpass: 2500 });
    this.tone({ freq: 880, dur: 0.16, type: 'square', gain: 0.05, lowpass: 2500, delay: 0.11 });
  }

  ready_ping() {
    this.tone({ freq: 1568, dur: 0.12, type: 'sine', gain: 0.04 });
  }
}

export const sfx = new SFX();

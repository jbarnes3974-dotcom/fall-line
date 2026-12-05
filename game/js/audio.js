// All sound is synthesised live with Web Audio (no sound files): filtered noise for wind and snow,
// resonant noise and tones for rails, short envelopes for thumps, steps, pole plants and chimes.
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export class Sound {
  constructor() { this.ctx = null; this.muted = false; this.prev = {}; }

  init() {
    if (this.ctx) return;
    try {
      const ctx = this.ctx = new AudioContext();
      // master chain: everything through a gentle compressor so stacked sounds never clip
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -16; this.comp.ratio.value = 4; this.comp.attack.value = 0.005; this.comp.release.value = 0.2;
      this.master = ctx.createGain(); this.master.gain.value = 1.4;
      this.comp.connect(this.master).connect(ctx.destination);
      // two seconds of noise: white, and a brown-ish version for rumble
      const len = ctx.sampleRate * 2;
      this.white = ctx.createBuffer(1, len, ctx.sampleRate);
      this.brown = ctx.createBuffer(1, len, ctx.sampleRate);
      const w = this.white.getChannelData(0), b = this.brown.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { w[i] = Math.random() * 2 - 1; last = (last + 0.02 * w[i]) / 1.02; b[i] = last * 3.5; }
      const loop = (buf, type, f, q) => {
        const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = Math.random();
        const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
        const g = ctx.createGain(); g.gain.value = 0;
        s.connect(fl).connect(g).connect(this.comp); s.start(0, Math.random() * 1.5);
        return { g, fl };
      };
      this.L = {
        rumble: loop(this.brown, 'lowpass', 260, 0.5),      // wind buffeting the helmet
        whistle: loop(this.white, 'bandpass', 900, 2.5),    // wind whistle that climbs with speed
        hiss: loop(this.white, 'bandpass', 4200, 0.9),      // skis running on packed snow
        powder: loop(this.brown, 'bandpass', 700, 0.7),     // deep snow: a soft, low whoosh
        edge: loop(this.white, 'bandpass', 2600, 6),        // a carved edge: tighter, buzzier
        scrape: loop(this.white, 'bandpass', 1300, 1.4),    // skidding / hockey stop
        grindRail: loop(this.white, 'bandpass', 3300, 9),   // steel rail: ringing
        grindBox: loop(this.white, 'bandpass', 1600, 2.2),  // plastic box: a duller slide
        lift: loop(this.brown, 'lowpass', 120, 1.2),        // the lift's drive and cable hum
      };
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 1180;
      this.ring = ctx.createGain(); this.ring.gain.value = 0;
      o.connect(this.ring).connect(this.comp); o.start();
      this.gust = 0; this.gustT = 0;
    } catch (e) { this.ctx = null; }
  }
  resume() { this.ctx?.resume?.(); }

  // one-shot burst of filtered noise
  burst(buf, type, f, q, vol, dur, t0 = 0, sweepTo = 0) {
    const ctx = this.ctx, t = ctx.currentTime + t0;
    const s = ctx.createBufferSource(); s.buffer = buf;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t); fl.Q.value = q;
    if (sweepTo) fl.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(fl).connect(g).connect(this.comp); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
  }
  tone(freq, vol, dur, t0 = 0, type = 'sine', toFreq = 0) {
    const ctx = this.ctx, t = ctx.currentTime + t0;
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (toFreq) o.frequency.exponentialRampToValueAtTime(toFreq, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.comp); o.start(t); o.stop(t + dur + 0.05);
  }

  thump(k) {   // landing: chest-felt thud plus a crunch of snow
    if (!this.ctx || this.muted) return;
    this.tone(95, 0.45 * k + 0.06, 0.3, 0, 'sine', 40);
    this.burst(this.white, 'bandpass', 1700, 0.8, 0.3 * k + 0.05, 0.22);
    this.burst(this.brown, 'lowpass', 500, 0.7, 0.4 * k + 0.05, 0.35);
  }
  crash() {   // body hitting snow, then tumbling to a stop
    if (!this.ctx || this.muted) return;
    this.tone(70, 0.5, 0.35, 0, 'sine', 35);
    this.burst(this.brown, 'lowpass', 900, 0.8, 0.6, 0.9, 0, 200);
    for (let i = 0; i < 3; i++) this.burst(this.white, 'bandpass', 1200 + Math.random() * 800, 1, 0.15, 0.15, 0.15 + i * 0.18 + Math.random() * 0.05);
  }
  clack(rail) {   // skis hitting a box or rail
    if (!this.ctx || this.muted) return;
    if (rail) { this.tone(1350, 0.12, 0.35, 0, 'triangle'); this.tone(2210, 0.05, 0.25, 0, 'sine'); }
    this.burst(this.white, 'bandpass', rail ? 3000 : 1400, 3, 0.25, 0.08);
  }
  ding(quality) {   // a little two-note chime for a landed trick; brighter when stomped
    if (!this.ctx || this.muted) return;
    const v = quality === 'stomped' ? 0.09 : 0.05;
    this.tone(880, v, 0.5, 0, 'sine'); this.tone(quality === 'stomped' ? 1320 : 1108, v, 0.6, 0.09, 'sine');
  }
  sheave() {   // a chair's grip rolling through a tower's sheave train: a quick run of metallic knocks
    if (!this.ctx || this.muted) return;
    for (let i = 0; i < 4; i++) { const t = i * 0.11; this.tone(210 - i * 6, 0.05, 0.09, t, 'triangle', 120); this.burst(this.white, 'bandpass', 2400, 3, 0.035, 0.05, t); }
  }
  beep() { if (this.ctx && !this.muted) this.tone(1760, 0.07, 0.18, 0, 'square'); }   // start-wand timing beep
  step(v) { if (this.ctx && !this.muted) this.burst(this.white, 'bandpass', 1500 + Math.random() * 500, 1.1, 0.12 * v + 0.03, 0.09); }
  plant() { if (this.ctx && !this.muted) { this.burst(this.white, 'highpass', 3500, 0.8, 0.06, 0.05); this.burst(this.brown, 'lowpass', 700, 0.7, 0.06, 0.08); } }
  whoosh() { if (this.ctx && !this.muted) this.burst(this.white, 'bandpass', 600, 0.8, 0.08, 0.4, 0, 1800); }

  // continuous layers, every frame: speed, edge angle, slip, powder, rail, distance to the lift
  update(dt, sk, riding, liftDist) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, on = this.muted || !riding ? 0 : 1, L = this.L;
    const sp = sk.speed, ground = sk.mode === 'ground', air = sk.mode === 'air', rail = sk.mode === 'rail';
    const set = (layer, v, tc = 0.08) => layer.g.gain.setTargetAtTime(on * v, t, tc);
    // wind, with slow gusts so it never sounds like a loop
    if ((this.gustT -= dt) < 0) { this.gustT = 1 + Math.random() * 3; this.gustTarget = Math.random(); }
    this.gust += ((this.gustTarget || 0) - this.gust) * Math.min(1, dt * 0.8);
    const w = clamp(sp / 28, 0, 1.3);
    set(L.rumble, (w * w * 0.55 + 0.02 + this.gust * 0.03) * (air ? 1.25 : 1), 0.15);
    set(L.whistle, w ** 2.5 * 0.08 * (0.6 + this.gust * 0.6), 0.2);
    L.whistle.fl.frequency.setTargetAtTime(600 + sp * 28 + this.gust * 200, t, 0.3);
    // snow under the skis
    const pow = sk.powder || 0, glide = ground ? clamp(sp / 14, 0, 1) : 0;
    set(L.hiss, glide * (1 - pow) * 0.12);
    L.hiss.fl.frequency.setTargetAtTime(3000 + sp * 70, t, 0.2);
    set(L.powder, glide * pow * 0.35);
    const edge = ground ? clamp(Math.abs(sk.p.lean) * 1.6, 0, 1) * clamp(sp / 12, 0, 1) * (1 - pow) : 0;
    set(L.edge, edge * 0.1);
    L.edge.fl.frequency.setTargetAtTime(2200 + Math.abs(sk.p.lean) * 1400, t, 0.1);
    const scrape = ground ? clamp(sk.slip * 1.6 + sk.p.brake * 1.2 + sk.p.pizza * 0.3, 0, 1.2) * clamp(sp / 8, 0, 1) : 0;
    set(L.scrape, scrape * 0.22 * (1 - pow * 0.6), 0.05);
    // rails
    const onRail = rail && sk.jib?.type === 'rail', onBox = rail && sk.jib?.type === 'box';
    set(L.grindRail, onRail ? 0.18 : 0, 0.03);
    set(L.grindBox, onBox ? 0.2 : 0, 0.03);
    this.ring.gain.setTargetAtTime(on * (onRail ? 0.03 + 0.02 * Math.sin(t * 31) : 0), t, 0.03);
    // the lift hums when you're near it
    set(L.lift, clamp(1 - liftDist / 70, 0, 1) * 0.25, 0.4);

    // one-shots from changes in the skier's state
    const P = this.prev;
    if (ground && sk.skating) { const n = Math.floor(sk.strideT); if (P.stride !== undefined && n !== P.stride) this.step(0.8); P.stride = n; } else P.stride = undefined;
    if (ground && sk.poling) { const ph = sk.poleT % 1; if (P.pole !== undefined && ph < P.pole) this.plant(); P.pole = ph; } else P.pole = undefined;
    for (const s of ['L', 'R']) { const v = sk.p['plant' + s]; if (v > 0.95 && !(P['pl' + s] > 0.95)) this.plant(); P['pl' + s] = v; }
    if (ground && sk.p.compV > 2.2 && !(P.compV > 2.2)) this.burst(this.brown, 'lowpass', 600, 0.7, 0.12, 0.15);   // bumps and moguls
    P.compV = sk.p.compV;
    if (air && P.mode === 'ground' && sp > 8) this.whoosh();
    P.mode = sk.mode;
  }
}

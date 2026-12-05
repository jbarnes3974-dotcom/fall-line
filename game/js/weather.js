// Three kinds of day (late day is described below). Bluebird: the default, hard sun and a deep blue sky. Snowing: low cloud, flat light
// (the sun is a pale disc, shadows almost gone, the snow loses its sparkle and contrast, which is exactly
// why skiing in a storm is hard to read), close fog, and snow falling around you.
// The change is blended over a few seconds rather than switched.
import * as THREE from 'three';
import { snowFx } from './world.js';

const BOX = 50, HALF = BOX / 2, COUNT = 6000;

function flakes() {
  const pos = new Float32Array(COUNT * 3), seed = new Float32Array(COUNT);
  for (let i = 0; i < COUNT; i++) { pos.set([Math.random() * BOX, Math.random() * BOX * 0.6, Math.random() * BOX], i * 3); seed[i] = Math.random(); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uWind: { value: new THREE.Vector2(1.2, 0.4) }, uAmt: { value: 0 }, uScale: { value: 300 } }]),
    vertexShader: `
      #include <fog_pars_vertex>
      attribute float seed; uniform float uTime, uAmt, uScale; uniform vec3 uCenter; uniform vec2 uWind; varying float vA;
      void main() {
        // each flake falls at its own speed and wobbles; the box of flakes wraps around the camera
        vec3 p = position;
        p.y -= uTime * (0.9 + seed * 0.7);
        p.x += uTime * uWind.x + sin(uTime * (0.7 + seed) + seed * 40.0) * 0.6;
        p.z += uTime * uWind.y + cos(uTime * (0.6 + seed) + seed * 23.0) * 0.6;
        vec3 box = vec3(${BOX.toFixed(1)}, ${(BOX * 0.6).toFixed(1)}, ${BOX.toFixed(1)});
        vec3 lo = uCenter - box * vec3(0.5, 0.35, 0.5);
        p = lo + mod(p - lo, box);
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        float d = -mvPosition.z;
        gl_PointSize = max(1.5, uScale * (0.06 + seed * 0.06) / d);
        vA = uAmt * step(seed, uAmt) * smoothstep(0.3, 1.5, d) * (1.0 - smoothstep(${(HALF * 0.7).toFixed(1)}, ${HALF.toFixed(1)}, d));
        #include <fog_vertex>
      }`,
    fragmentShader: `
      #include <fog_pars_fragment>
      varying float vA;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        if (r > 0.5) discard;
        gl_FragColor = vec4(1.0, 1.0, 1.0, vA * (1.0 - smoothstep(0.2, 0.5, r)) * 0.9);
        #include <fog_fragment>
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return pts;
}

const C = (h) => new THREE.Color(h), D = (x, y, z) => new THREE.Vector3(x, y, z).normalize();
// Late day: the sun low in the west, warm light, long blue shadows across the runs, a peach horizon.
// It comes from the side rather than from up the hill, or the slope would sit in its own shadow.
const DAY = {
  bluebird: { top: C(0x2f62a8), mid: C(0x8db6e0), bot: C(0xdce8f3), fog: C(0xd3e2f0), sunCol: C(0xfff0da), dir: D(-0.45, 0.42, -0.78), near: 120, far: 2600, sun: 2.6, hemi: 1.35, glow: 1, glint: 1, env: 0.55, exp: 1.12, snow: 0 },
  snowing: { top: C(0xb3bbc6), mid: C(0xc9cfd8), bot: C(0xcbd1da), fog: C(0xcbd1da), sunCol: C(0xf0f2f5), dir: D(-0.45, 0.42, -0.78), near: 12, far: 360, sun: 0.55, hemi: 2.1, glow: 0.08, glint: 0.1, env: 0.4, exp: 1.05, snow: 1 },
  lateday: { top: C(0x2a4f93), mid: C(0xa9b3d2), bot: C(0xf6e4d6), fog: C(0xe4d0c3), sunCol: C(0xffcc9c), dir: D(-0.93, 0.24, 0.28), near: 150, far: 2600, sun: 2.2, hemi: 0.8, glow: 1.5, glint: 1.4, env: 0.35, exp: 1.12, snow: 0 },
};
const COLS = ['top', 'mid', 'bot', 'fog', 'sunCol'], NUMS = ['sun', 'hemi', 'glow', 'glint', 'env', 'exp', 'snow'], LOGS = ['near', 'far'];
const copyDay = (d) => { const o = { dir: d.dir.clone() }; for (const k of COLS) o[k] = d[k].clone(); for (const k of [...NUMS, ...LOGS]) o[k] = d[k]; return o; };

export class Weather {
  constructor({ scene, sky, sun, hemi, renderer, sunDir, far = 2600 }) {
    Object.assign(this, { scene, sky, sun, hemi, renderer, sunDir });
    DAY.bluebird.far = DAY.lateday.far = far;   // the real mountain shows the peaks around it, kilometres away
    this.pts = flakes(); scene.add(this.pts);
    this.t = 0;
    let saved = 'bluebird';
    try { saved = localStorage.getItem('fall-line-weather') || 'bluebird'; } catch (e) {}
    this.kind = DAY[saved] ? saved : 'bluebird';
    this.cur = copyDay(DAY[this.kind]); this.from = copyDay(this.cur); this.k = 1;
    this.apply();
  }
  set(kind) {
    if (!DAY[kind]) return;
    this.kind = kind; this.from = copyDay(this.cur); this.k = 0;   // blend from wherever it is now
    try { localStorage.setItem('fall-line-weather', kind); } catch (e) {}
  }
  blend() {
    const a = this.from, b = DAY[this.kind], c = this.cur, k = this.k;
    for (const n of COLS) c[n].copy(a[n]).lerp(b[n], k);
    for (const n of NUMS) c[n] = a[n] + (b[n] - a[n]) * k;
    // fog distance blends on a log scale so the cloud rolls in gradually instead of all at the end
    for (const n of LOGS) c[n] = Math.exp(Math.log(a[n]) + (Math.log(b[n]) - Math.log(a[n])) * k);
    c.dir.copy(a.dir).lerp(b.dir, k).normalize();
  }
  apply() {
    const c = this.cur, u = this.sky.material.uniforms;
    u.top.value.copy(c.top); u.mid.value.copy(c.mid); u.bot.value.copy(c.bot); u.glow.value = c.glow;
    u.match.value = c.snow;   // in cloud the sky goes through the same tone curve as the fog, so they meet seamlessly
    if (u.sun) u.sun.value.copy(c.dir);
    if (this.sunDir) this.sunDir.copy(c.dir);
    const f = this.scene.fog; f.color.copy(c.fog); f.near = c.near; f.far = c.far;
    this.sun.intensity = c.sun; this.sun.color.copy(c.sunCol); this.hemi.intensity = c.hemi;
    this.scene.environmentIntensity = c.env;
    this.renderer.toneMappingExposure = c.exp;
    snowFx.glint.value = c.glint;
    this.pts.material.uniforms.uAmt.value = Math.max(0, c.snow * 1.25 - 0.25);
    this.pts.visible = c.snow > 0.01;
  }
  update(dt, camera) {
    if (this.k < 1) { this.k = Math.min(1, this.k + dt / 4); this.blend(); this.apply(); }
    this.t += dt;
    const u = this.pts.material.uniforms;
    u.uTime.value = this.t; u.uCenter.value.copy(camera.position);
    u.uScale.value = this.renderer.domElement.height * 0.8;
    // gusts push the snow sideways now and then
    u.uWind.value.set(1.2 + Math.sin(this.t * 0.21) * 1.6 + Math.sin(this.t * 0.73) * 0.6, 0.4 + Math.cos(this.t * 0.17) * 0.8);
  }
}

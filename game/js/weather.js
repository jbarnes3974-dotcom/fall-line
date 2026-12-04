// Two kinds of day. Bluebird: the default, hard sun and a deep blue sky. Snowing: low cloud, flat light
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

const C = (h) => new THREE.Color(h);
const DAY = {
  bluebird: { top: C(0x2f62a8), mid: C(0x8db6e0), bot: C(0xdce8f3), fog: C(0xd3e2f0), near: 120, far: 2600, sun: 2.6, hemi: 1.35, glow: 1, glint: 1, env: 0.55, exp: 1.12, snow: 0 },
  snowing: { top: C(0xb3bbc6), mid: C(0xc9cfd8), bot: C(0xcbd1da), fog: C(0xcbd1da), near: 12, far: 360, sun: 0.55, hemi: 2.1, glow: 0.08, glint: 0.1, env: 0.4, exp: 1.05, snow: 1 },
};

export class Weather {
  constructor({ scene, sky, sun, hemi, renderer, far = 2600 }) {
    Object.assign(this, { scene, sky, sun, hemi, renderer });
    DAY.bluebird.far = far;   // the real mountain shows the peaks around it, kilometres away
    this.pts = flakes(); scene.add(this.pts);
    this.t = 0; this.k = 0;
    let saved = 'bluebird';
    try { saved = localStorage.getItem('fall-line-weather') || 'bluebird'; } catch (e) {}
    this.kind = DAY[saved] ? saved : 'bluebird';
    this.k = this.kind === 'snowing' ? 1 : 0;
    this.apply();
  }
  set(kind) { this.kind = kind; try { localStorage.setItem('fall-line-weather', kind); } catch (e) {} }
  apply() {
    const a = DAY.bluebird, b = DAY.snowing, k = this.k, L = (x, y) => x + (y - x) * k;
    const u = this.sky.material.uniforms;
    u.top.value.copy(a.top).lerp(b.top, k); u.mid.value.copy(a.mid).lerp(b.mid, k); u.bot.value.copy(a.bot).lerp(b.bot, k); u.glow.value = L(a.glow, b.glow); u.match.value = k;   // in cloud the sky goes through the same tone curve as the fog, so they meet seamlessly
    const f = this.scene.fog; f.color.copy(a.fog).lerp(b.fog, k);
    // fog distance blends on a log scale so the cloud rolls in gradually instead of all at the end
    f.near = Math.exp(L(Math.log(a.near), Math.log(b.near))); f.far = Math.exp(L(Math.log(a.far), Math.log(b.far)));
    this.sun.intensity = L(a.sun, b.sun); this.hemi.intensity = L(a.hemi, b.hemi);
    this.scene.environmentIntensity = L(a.env, b.env);
    this.renderer.toneMappingExposure = L(a.exp, b.exp);
    snowFx.glint.value = L(a.glint, b.glint);
    this.pts.material.uniforms.uAmt.value = Math.max(0, k * 1.25 - 0.25);
    this.pts.visible = k > 0.01;
  }
  update(dt, camera) {
    const goal = this.kind === 'snowing' ? 1 : 0;
    if (this.k !== goal) { this.k += Math.sign(goal - this.k) * Math.min(Math.abs(goal - this.k), dt / 4); this.apply(); }
    this.t += dt;
    const u = this.pts.material.uniforms;
    u.uTime.value = this.t; u.uCenter.value.copy(camera.position);
    u.uScale.value = this.renderer.domElement.height * 0.8;
    // gusts push the snow sideways now and then
    u.uWind.value.set(1.2 + Math.sin(this.t * 0.21) * 1.6 + Math.sin(this.t * 0.73) * 0.6, 0.4 + Math.cos(this.t * 0.17) * 0.8);
  }
}

// The practice hill: terrain heightfield, kickers, trees, sky.
// Physics and rendering read the exact same height grid, so what you see is what you ski on.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const PAL = { mustard: 0xd9971f, rust: 0xb4442a, navy: 0x1f2c45, cream: 0xefe4cc };

const X0 = -260, X1 = 260, Z0 = -60, Z1 = 1640, CELL = 2.5;
export const RUN_HALF = 34;
export const START_Z = 8, END_Z = 1580;

// ---------- noise
function hash(i, j) {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, z) {
  const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}
function fbm(x, z, oct = 4) {
  let s = 0, a = 1, f = 1, t = 0;
  for (let o = 0; o < oct; o++) { s += a * vnoise(x * f + o * 17.3, z * f); t += a; a *= 0.5; f *= 2.03; }
  return s / t;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const runCenter = z => 30 * Math.sin(z / 170) + 12 * Math.sin(z / 61 + 1.3);

// Fall-line profile: gentle start, steeper pitch in the middle, flat run-out at the bottom.
const PROFILE = new Float32Array(Z1 - Z0 + 2);
{
  let h = 0;
  for (let k = 0; k < PROFILE.length; k++) {
    const z = Z0 + k;
    let s = 0.07 + 0.21 * smooth(-10, 70, z) + 0.07 * smooth(380, 520, z) - 0.07 * smooth(860, 980, z);
    s += 0.035 * Math.sin(z / 47);
    s -= 0.24 * smooth(1480, 1600, z);
    PROFILE[k] = h; h -= s;
  }
}
function profile(z) {
  const k = Math.min(PROFILE.length - 2, Math.max(0, z - Z0)), i = Math.floor(k), f = k - i;
  return PROFILE[i] * (1 - f) + PROFILE[i + 1] * f;
}

function rawHeight(x, z) {
  const dx = x - runCenter(z), ad = Math.abs(dx);
  let h = profile(z);
  h += 0.0016 * dx * dx * (ad < RUN_HALF ? 1 : 0) + (ad >= RUN_HALF ? 0.0016 * RUN_HALF * RUN_HALF + 0.11 * (ad - RUN_HALF) + 0.0028 * (ad - RUN_HALF) ** 2 : 0);
  const wild = smooth(RUN_HALF - 6, RUN_HALF + 14, ad);
  h += 1.3 * Math.sin(z / 24 + Math.sin(x / 40)) * (0.4 + 0.6 * wild);           // rollers
  h += (fbm(x / 22, z / 22) - 0.5) * 7 * wild;                                      // off-piste lumps
  h += (fbm(x / 5, z / 5, 2) - 0.5) * (0.25 + 0.9 * wild);                          // surface texture
  return h;
}

// ---------- height grid
const NX = Math.round((X1 - X0) / CELL) + 1, NZ = Math.round((Z1 - Z0) / CELL) + 1;
const H = new Float32Array(NX * NZ);
for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) H[j * NX + i] = rawHeight(X0 + i * CELL, Z0 + j * CELL);

function terrainHeight(x, z) {
  let gx = (x - X0) / CELL, gz = (z - Z0) / CELL;
  gx = Math.min(NX - 1.001, Math.max(0, gx)); gz = Math.min(NZ - 1.001, Math.max(0, gz));
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
  const a = H[j * NX + i], b = H[j * NX + i + 1], c = H[(j + 1) * NX + i], d = H[(j + 1) * NX + i + 1];
  // same triangle split as the rendered mesh
  return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
}

// ---------- kickers (terrain park)
export const kickers = [];
function addKicker(z, off, L, Wd, Hh) {
  const cx = runCenter(z) + off, e = 2;
  const dirx = (runCenter(z + e) - runCenter(z - e)) / (2 * e), len = Math.hypot(dirx, 1);
  kickers.push({ x: cx, z, ux: dirx / len, uz: 1 / len, L, W: Wd, H: Hh });
}
addKicker(470, -9, 7, 6, 1.0);
addKicker(470, 10, 9, 6, 1.6);
addKicker(560, 0, 11, 7, 2.2);
addKicker(650, -8, 9, 6, 1.6);
addKicker(650, 11, 13, 8, 2.9);
addKicker(760, 0, 12, 7, 2.5);
addKicker(1120, -14, 8, 6, 1.4);   // side hit further down

function kickerLocal(k, x, z) {
  const rx = x - k.x, rz = z - k.z;
  return [rx * k.ux + rz * k.uz, -rx * k.uz + rz * k.ux];   // u along the run, v across
}
const kickerProfile = (k, u) => k.H * (u / k.L) ** 2;

// height of the snow and its slope; kickers use their exact ramp slope so the lip never reads as a wall
function kickerAt(x, z) {
  let best = null, bh = 0;
  for (const k of kickers) {
    if (Math.abs(z - k.z) > 20) continue;
    const [u, v] = kickerLocal(k, x, z);
    if (u >= 0 && u <= k.L && Math.abs(v) <= k.W / 2) { const h = kickerProfile(k, u); if (h > bh) { bh = h; best = [k, u]; } }
  }
  return best;
}
export const onKicker = (x, z) => !!kickerAt(x, z);
export function ground(x, z) {
  const k = kickerAt(x, z);
  return terrainHeight(x, z) + (k ? kickerProfile(k[0], k[1]) : 0);
}
const _n = new THREE.Vector3();
export function normal(x, z, out = _n) {
  const e = 0.6;
  let gx = (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e);
  let gz = (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
  const k = kickerAt(x, z);
  if (k) { const [kk, u] = k, d = 2 * kk.H * u / (kk.L * kk.L); gx += d * kk.ux; gz += d * kk.uz; }
  return out.set(-gx, 1, -gz).normalize();
}
export function downhillYaw(x, z) {
  const n = normal(x, z, new THREE.Vector3());
  return Math.atan2(n.x, n.z);
}

// ---------- trees (instanced) + collision grid
export const trees = [];
const TGRID = 8, tgrid = new Map();
function placeTrees() {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 9000 && trees.length < 2600; n++) {
    const z = Z0 + 40 + rnd() * (Z1 - Z0 - 80), x = X0 + 10 + rnd() * (X1 - X0 - 20);
    const ad = Math.abs(x - runCenter(z));
    const glade = fbm(x / 60, z / 60, 2);
    let p = smooth(RUN_HALF + 2, RUN_HALF + 22, ad) * (0.35 + 0.65 * glade);
    if (ad < RUN_HALF && glade > 0.72 && (z < 420 || z > 820)) p = 0.08;  // a few lone trees on the run edge
    if (rnd() > p) continue;
    if (kickers.some(k => Math.hypot(k.x - x, k.z - z) < 25)) continue;
    const s = 0.65 + rnd() * 0.9;
    trees.push({ x, z, s, r: 0.55 * s, rot: rnd() * 6.28, lean: (rnd() - 0.5) * 0.08 });
  }
  for (const t of trees) {
    const key = Math.floor(t.x / TGRID) + ',' + Math.floor(t.z / TGRID);
    if (!tgrid.has(key)) tgrid.set(key, []);
    tgrid.get(key).push(t);
  }
}
placeTrees();
export function treeHit(x, z, rad = 0.35) {
  const gx = Math.floor(x / TGRID), gz = Math.floor(z / TGRID);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const list = tgrid.get((gx + a) + ',' + (gz + b));
    if (list) for (const t of list) { if (Math.hypot(t.x - x, t.z - z) < t.r + rad) return t; }
  }
  return null;
}

// ---------- scene building
function snowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), img = g.createImageData(256, 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const n = fbm(x / 9, y / 9, 3) * 0.6 + Math.random() * 0.4, v = 228 + n * 27, o = (y * 256 + x) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function buildTerrain() {
  const pos = new Float32Array(NX * NZ * 3), col = new Float32Array(NX * NZ * 3), uv = new Float32Array(NX * NZ * 2);
  const groom = new THREE.Color(0.97, 0.975, 1.0), powder = new THREE.Color(0.86, 0.9, 0.97), c = new THREE.Color();
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i, x = X0 + i * CELL, z = Z0 + j * CELL;
    pos.set([x, H[k], z], k * 3);
    uv.set([x / 6, z / 6], k * 2);
    const ad = Math.abs(x - runCenter(z));
    c.copy(groom).lerp(powder, smooth(RUN_HALF - 4, RUN_HALF + 8, ad));
    col.set([c.r, c.g, c.b], k * 3);
  }
  const idx = new Uint32Array((NX - 1) * (NZ - 1) * 6);
  let p = 0;
  for (let j = 0; j < NZ - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const a = j * NX + i, b = a + 1, cc = a + NX, d = cc + 1;
    idx.set([a, cc, b, b, cc, d], p); p += 6;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const tex = snowTexture();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, bumpMap: tex, bumpScale: 0.6, map: tex });
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  return mesh;
}

function buildKickers() {
  const group = new THREE.Group();
  const snow = new THREE.MeshStandardMaterial({ color: 0xf4f6fb, roughness: 0.85, side: THREE.DoubleSide });
  const lipMat = new THREE.MeshStandardMaterial({ color: PAL.rust, roughness: 0.8 });
  for (const k of kickers) {
    const NU = 18, pts = [], idx = [];
    const P = (u, v, top) => {
      const x = k.x + u * k.ux - v * k.uz, z = k.z + u * k.uz + v * k.ux;
      return [x, terrainHeight(x, z) + (top ? kickerProfile(k, u) : -0.6), z];
    };
    const ring = [];
    for (let s = 0; s <= NU; s++) {
      const u = (s / NU) * k.L, b = pts.length / 3;
      ring.push(b);
      for (const [v, top] of [[-k.W / 2, 0], [-k.W / 2, 1], [k.W / 2, 1], [k.W / 2, 0]]) pts.push(...P(u, v, top));
    }
    for (let s = 0; s < NU; s++) {
      const a = ring[s], b = ring[s + 1];
      for (let e = 0; e < 3; e++) idx.push(a + e, b + e, a + e + 1, a + e + 1, b + e, b + e + 1);
    }
    const last = ring[NU];
    idx.push(last, last + 1, last + 2, last, last + 2, last + 3);   // vertical lip wall
    const g0 = new THREE.BufferGeometry();
    g0.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g0.setIndex(idx);
    const g = g0.toNonIndexed(); g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, snow);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    // painted lip line, like real park crews use so riders can read the takeoff
    const lip = new THREE.Mesh(new THREE.BoxGeometry(k.W, 0.04, 0.35), lipMat);
    const [lx, ly, lz] = P(k.L - 0.2, 0, 1);
    lip.position.set(lx, ly + 0.01, lz);
    lip.rotation.set(-Math.atan(2 * k.H / k.L), Math.atan2(k.ux, k.uz), 0, 'YXZ');
    group.add(lip);
  }
  return group;
}

function treeGeometry() {
  const parts = [];
  const green = new THREE.Color(0x1f3b2e), dark = new THREE.Color(0x15291f), snowC = new THREE.Color(0xeef3fa), bark = new THREE.Color(0x4a3428);
  const paint = (g, fn) => {
    g = g.toNonIndexed(); g.computeVertexNormals();
    const n = g.attributes.normal, p = g.attributes.position, cols = [];
    for (let i = 0; i < n.count; i++) { const c = fn(n.getY(i), p.getY(i)); cols.push(c.r, c.g, c.b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    g.deleteAttribute('uv');
    return g;
  };
  const trunk = new THREE.CylinderGeometry(0.16, 0.22, 2.0, 6); trunk.translate(0, 1.0, 0);
  parts.push(paint(trunk, () => bark));
  const tiers = [[2.4, 1.2, 3.0], [2.0, 2.6, 2.6], [1.55, 3.9, 2.3], [1.05, 5.1, 2.0], [0.6, 6.2, 1.6]];
  tiers.forEach(([r, y, h], t) => {
    const g = new THREE.ConeGeometry(r, h, 7, 1, true); g.translate(0, y + h / 2, 0);
    g.rotateY(t * 0.9);
    parts.push(paint(g, (ny, py) => (ny > 0.55 && (py - y) / h < 0.75 ? snowC : (t % 2 ? dark : green))));
  });
  return mergeGeometries(parts);
}

function buildTrees() {
  const g = treeGeometry();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
  const mesh = new THREE.InstancedMesh(g, m, trees.length);
  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  trees.forEach((t, i) => {
    q.setFromEuler(e.set(t.lean, t.rot, t.lean * 0.5));
    M.compose(new THREE.Vector3(t.x, terrainHeight(t.x, t.z) - 0.3, t.z), q, new THREE.Vector3(t.s, t.s * (0.9 + (t.rot % 0.4)), t.s));
    mesh.setMatrixAt(i, M);
  });
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}

function buildMountains() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true });
  const rock = new THREE.Color(0x5a6a80), snowC = new THREE.Color(0xf2f5fa);
  let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + rnd() * 0.2, R = 3600 + rnd() * 2200, h = 800 + rnd() * 900;
    const base = new THREE.ConeGeometry(h * (1.1 + rnd() * 0.6), h, 28, 10);
    const bp = base.attributes.position, ph = rnd() * 10;
    for (let k = 0; k < bp.count; k++) {   // ridges and shoulders instead of a perfect cone
      const x = bp.getX(k), z = bp.getZ(k), y = bp.getY(k) / h + 0.5, ang = Math.atan2(z, x);
      if (y > 0.98) { bp.setX(k, x + (rnd() - 0.5) * 120); continue; }
      const r = 1 + 0.16 * Math.sin(ang * 3 + ph) + 0.08 * Math.sin(ang * 7 + ph * 2) + (rnd() - 0.5) * 0.1;
      bp.setXYZ(k, x * r, bp.getY(k) * (0.92 + rnd() * 0.12), z * r);
    }
    const geo = base.toNonIndexed();
    const p = geo.attributes.position, cols = [];
    for (let k = 0; k < p.count; k += 3) {
      const y = (p.getY(k) + p.getY(k + 1) + p.getY(k + 2)) / 3 / h + 0.5;
      const c = y > 0.42 + rnd() * 0.25 ? snowC : rock;
      for (let v = 0; v < 3; v++) cols.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.position.set(Math.sin(a) * R, -420 + h / 2 - 120, 800 + Math.cos(a) * R);
    g.add(m);
  }
  return g;
}

export function buildSky() {
  const geo = new THREE.SphereGeometry(9000, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x2f62a8) }, mid: { value: new THREE.Color(0x8db6e0) }, bot: { value: new THREE.Color(0xdce8f3) }, sun: { value: new THREE.Vector3(-0.45, 0.42, -0.78).normalize() } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform vec3 top, mid, bot, sun; varying vec3 vP;
      void main(){ float y = vP.y; vec3 c = mix(bot, mid, smoothstep(-0.02, 0.18, y)); c = mix(c, top, smoothstep(0.18, 0.75, y));
        float s = max(dot(vP, sun), 0.); c += vec3(1., .86, .65) * (pow(s, 600.) * 2. + pow(s, 12.) * .18);
        gl_FragColor = vec4(c, 1.); }`,
  });
  return new THREE.Mesh(geo, mat);
}

export const debug = { kickers, runCenter };
export function buildWorld(scene) {
  scene.add(buildTerrain(), buildKickers(), buildTrees(), buildMountains());
}
export const SUN_DIR = new THREE.Vector3(-0.45, 0.42, -0.78).normalize();

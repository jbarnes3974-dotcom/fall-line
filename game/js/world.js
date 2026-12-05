// The practice hill: terrain heightfield, kickers, trees, sky.
// Physics and rendering read the exact same height grid, so what you see is what you ski on.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// which mountain: the practice hill (default) or a real resort (?map=cb, ?map=aspen). A real resort's data
// loads here, before anything else runs, and the physics functions below hand off to it. (The name CB stuck
// from when Crested Butte was the only one: it means "the real resort", whichever it is.)
export const RESORTS = {
  kestrel: { id: 'kestrel', name: 'Kestrel Ridge', where: 'Kestrel Ridge · an original mountain', start: /kestrel/i,
    parks: 'Ptarmigan Park, halfway down Ptarmigan off the top of the gondola, has jumps, boxes and rails: drop in from the pause menu.' },
  cb: { id: 'cb', name: 'Crested Butte', where: 'Crested Butte, Colorado', start: /silver queen/i,
    parks: 'The three real terrain parks (Smith Hill, Ten Peaks, Lower Keystone) have jumps, boxes and rails: drop in from the pause menu.' },
  aspen: { id: 'aspen', name: 'Aspen Mountain', where: 'Aspen Mountain (Ajax), Colorado', start: /silver queen/i,
    parks: 'Aspen Mountain has no terrain park; it is all trails, bumps and trees, straight above town.' },
};
const _m = new URLSearchParams(location.search).get('map');
export const MAP = RESORTS[_m] ? _m : 'practice';
export const RESORT = RESORTS[MAP] || null;
export const CB = RESORT ? await import('./cb.js').then(m => m.loadCB(p => { const b = document.getElementById('loadbar'); if (b) b.style.width = Math.round(p * 60) + '%'; }, RESORT.id)) : null;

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

export const PARK_Z0 = 420, PARK_Z1 = 880;
const parkMask = z => smooth(PARK_Z0 - 50, PARK_Z0, z) * (1 - smooth(PARK_Z1, PARK_Z1 + 50, z));
// Fall-line profile: gentle start, steeper pitch in the middle, flat run-out at the bottom.
const PROFILE = new Float32Array(Z1 - Z0 + 2);
{
  let h = 0;
  for (let k = 0; k < PROFILE.length; k++) {
    const z = Z0 + k;
    let s = 0.07 + 0.21 * smooth(-10, 70, z) + 0.07 * smooth(380, 520, z) - 0.07 * smooth(860, 980, z);
    s += 0.035 * Math.sin(z / 47);
    s += (0.30 - s) * parkMask(z);          // the park is one even 16.7 degree pitch, like the slopes jump research uses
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
  const groomed = 1 - parkMask(z) * (1 - wild);                                     // park lanes are smooth
  h += 1.3 * Math.sin(z / 24 + Math.sin(x / 40)) * (0.4 + 0.6 * wild) * groomed;   // rollers
  h += (fbm(x / 22, z / 22) - 0.5) * 7 * wild;                                      // off-piste lumps
  h += (fbm(x / 5, z / 5, 2) - 0.5) * (0.25 + 0.9 * wild) * (0.25 + 0.75 * groomed); // surface texture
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

// the snow under any park feature: the practice hill's heightfield, or the real mountain
const baseH = (x, z) => CB ? CB.ground(x, z) : terrainHeight(x, z);

// ---------- park jumps (tabletops)
// Each jump is a takeoff ramp, a flat table, a rounded knuckle and a landing slope steeper than the hill.
// Sizes were picked by simulating flights so that a wide band of approach speeds lands on the landing
// with an "equivalent fall height" under about 1.2 m (riders' legs can absorb about 1.5 m).
// They're sized like a real resort park's small, medium and large line (lips 1.2-2 m, gaps 2-5.5 m).
export const kickers = [];
const SIZES = {
  S: { H: 1.2, alpha: 16, D: 2, land: 24, W: 7 },
  M: { H: 1.6, alpha: 16, D: 3.5, land: 24, W: 8 },
  L: { H: 2.0, alpha: 16, D: 5.5, land: 24, W: 9 },
};
const PARK_SLOPE = 0.30, KNUCKLE = 1.5;
function addKickerAt(x, z, ux, uz, size, slope) {
  // the landing is cut steeper than the hill it sits on, by the same angle whatever that hill's pitch
  const S = SIZES[size], ta = Math.tan(S.alpha * D2R), r = Math.tan(S.land * D2R) - slope;
  const Lt = 2 * S.H / ta, Ll = S.H / r + KNUCKLE / 2;
  const k = { x, z, ux, uz, size, ...S, ta, r, Lt, Ll, L: Lt + S.D + Ll };
  kickers.push(k); return k;
}
function addKicker(z, off, size) {
  const e = 2, dirx = (runCenter(z + e) - runCenter(z - e)) / (2 * e), len = Math.hypot(dirx, 1);
  addKickerAt(runCenter(z) + off, z, dirx / len, 1 / len, size, PARK_SLOPE);
}
const D2R = Math.PI / 180;
// three lanes: smalls on the left, mediums on the right, the large jump in the middle at the end
addKicker(445, -12, 'S'); addKicker(445, 12, 'M');
addKicker(560, -12, 'S'); addKicker(560, 12, 'M');
addKicker(675, -12, 'S'); addKicker(675, 12, 'M');
addKicker(790, 0, 'L');

function kickerLocal(k, x, z) {
  const rx = x - k.x, rz = z - k.z;
  return [rx * k.ux + rz * k.uz, -rx * k.uz + rz * k.ux];   // u along the run (horizontal metres), v across
}
// height above the hill at distance u along the jump, and its slope d/du
function jumpShape(k, u) {
  if (u < 0) return [0, 0];
  if (u < k.Lt) return [k.ta * u * u / (2 * k.Lt), k.ta * u / k.Lt];
  if (u < k.Lt + k.D) return [k.H, 0];
  const w = u - k.Lt - k.D;
  if (w < KNUCKLE) return [k.H - k.r * w * w / (2 * KNUCKLE), -k.r * w / KNUCKLE];
  const o = k.H - k.r * (w - KNUCKLE / 2);
  return o > 0 ? [o, -k.r] : [0, 0];
}
export function jumpZone(k, u) {
  if (u < k.Lt) return 'takeoff';
  if (u < k.Lt + k.D) return 'table';
  if (u < k.L) return 'landing';
  return 'beyond';
}

function kickerAt(x, z) {
  for (const k of kickers) {
    if (Math.abs(z - k.z) > k.L + 20) continue;
    const [u, v] = kickerLocal(k, x, z);
    if (u >= 0 && u <= k.L && Math.abs(v) <= k.W / 2) return [k, u];
  }
  return null;
}
// which jump (if any) a point is on or just past, for landing feedback
export function jumpInfo(x, z) {
  for (const k of kickers) {
    const [u, v] = kickerLocal(k, x, z);
    if (Math.abs(v) <= k.W / 2 + 3 && u >= -2 && u <= k.L + 25) return { k, u, zone: jumpZone(k, u) };
  }
  return null;
}
export const onKicker = (x, z) => { const k = kickerAt(x, z); return !!k && k[1] <= k[0].Lt + 0.5; };

// ---------- jibs: a ride-on box and a rail in the middle lane
// Real park features: boxes ~0.5 m wide, rails a ~5 cm tube, both 0.4-0.6 m off the snow, with a snow
// on-ramp built up to the start so you can ride straight on. They run parallel to the slope.
export const jibs = [];
export const JIB_RAMP = 2.6;
function addJibAt(cx, z, ux, uz, type, len, h) {
  const y0 = baseH(cx, z) + h, x1 = cx + ux * len, z1 = z + uz * len, y1 = baseH(x1, z1) + h;
  const d = new THREE.Vector3(x1 - cx, y1 - y0, z1 - z).normalize();
  const j = { type, x: cx, z, ux, uz, len, h, y0, y1, dir: d, half: type === 'box' ? 0.25 : 0.03, name: type === 'box' ? 'box' : 'rail' };
  jibs.push(j); return j;
}
function addJib(z, off, type, len, h) {
  const e = 2, dirx = (runCenter(z + e) - runCenter(z - e)) / (2 * e), l = Math.hypot(dirx, 1);
  addJibAt(runCenter(z) + off, z, dirx / l, 1 / l, type, len, h);
}
addJib(492, 0, 'box', 8, 0.45);
addJib(606, 0, 'rail', 9, 0.55);
addJib(712, 0, 'box', 12, 0.45);
// ---------- the real mountain's terrain parks: OSM gives each park's outline; the features are laid out
// down its fall line in one or two lanes (the real park's exact layout changes every season anyway)
export const parkStarts = [];
if (CB) {
  kickers.length = 0; jibs.length = 0;
  const inPoly = (p, x, z) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > z) !== (p[j][1] > z) && x < (p[j][0] - p[i][0]) * (z - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
  const n = new THREE.Vector3();
  for (const P of CB.meta.parks || []) {
    const poly = P.p, cx = poly.reduce((a, q) => a + q[0], 0) / poly.length, cz = poly.reduce((a, q) => a + q[1], 0) / poly.length;
    // the fall line, averaged over the park
    let fx = 0, fz = 0;
    for (const q of [...poly, [cx, cz]]) { CB.normal((q[0] + cx) / 2, (q[1] + cz) / 2, n); fx += n.x; fz += n.z; }
    const fl = Math.hypot(fx, fz) || 1, ux = fx / fl, uz = fz / fl;
    const us = poly.map(q => (q[0] - cx) * ux + (q[1] - cz) * uz), vs = poly.map(q => -(q[0] - cx) * uz + (q[1] - cz) * ux);
    const u0 = Math.min(...us), u1 = Math.max(...us), width = Math.max(...vs) - Math.min(...vs), vmid = (Math.max(...vs) + Math.min(...vs)) / 2;
    const jibOnly = /jib/i.test(P.name), small = /progression/i.test(P.name);
    const lanes = width > 34 ? [-9, 9] : [0];
    const at = (u, v) => [cx + u * ux - (vmid + v) * uz, cz + u * uz + (vmid + v) * ux];
    const fits = (u, v, len, w) => { for (const du of [0, len]) for (const dv of [-w / 2 - 2, w / 2 + 2]) { const [x, z] = at(u + du, v + dv); if (!inPoly(poly, x, z)) return false; } return true; };
    const slopeAt = (u, v) => { const [x, z] = at(u, v), [x2, z2] = at(u + 20, v); return (CB.ground(x, z) - CB.ground(x2, z2)) / 20; };
    let placed = 0;
    lanes.forEach((v, li) => {
      let u = u0 + 22, i = li;
      while (u < u1 - 10) {
        const sl = slopeAt(u, v);
        // what goes here: jib park = boxes and rails; progression = small jumps and boxes; main park = medium and large jumps, rails between
        const kind = jibOnly ? (i % 2 ? 'rail' : 'box') : small ? (i % 2 ? 'box' : 'S') : (i % 3 === 2 ? 'rail' : li ? 'L' : 'M');
        const isJump = kind.length === 1;
        const len = isJump ? (() => { const S = SIZES[kind], r = Math.tan(S.land * D2R) - sl; return 2 * S.H / Math.tan(S.alpha * D2R) + S.D + S.H / Math.max(0.05, r) + KNUCKLE / 2; })() : kind === 'rail' ? 9 : 10;
        const w = isJump ? SIZES[kind].W : 2;
        if (sl > 0.08 && sl < 0.36 && fits(u, v, len + (isJump ? 0 : 3), w)) {
          const [x, z] = at(u, v);
          if (isJump) addKickerAt(x, z, ux, uz, kind, Math.max(0.05, sl));
          else addJibAt(x, z, ux, uz, kind, len, kind === 'box' ? 0.45 : 0.55);
          if (!placed++) { const [sx, sz] = at(u - 26, 0); parkStarts.push({ name: P.name, x: sx, z: sz, yaw: Math.atan2(ux, uz) }); }
          u += len + (isJump ? 28 : 22); i++;
        } else u += 6;
      }
    });
  }
}
export function jibLocal(j, x, z) {
  const rx = x - j.x, rz = z - j.z;
  return [rx * j.ux + rz * j.uz, -rx * j.uz + rz * j.ux];
}
export const jibTop = (j, u) => j.y0 + (j.y1 - j.y0) * (u / j.len);
// the snow on-ramp in front of each jib (wider than the feature so it's easy to hit)
function rampAt(x, z) {
  for (const j of jibs) {
    if (Math.abs(z - j.z) > 6) continue;
    const [u, v] = jibLocal(j, x, z);
    if (u > -JIB_RAMP && u < 0 && Math.abs(v) < 0.9) { const t = (u + JIB_RAMP) / JIB_RAMP; return [j.h * t * 0.92, j.h * 0.92 / JIB_RAMP, j]; }
  }
  return null;
}
// ---------- mogul field: on the skier's left of the run below the park
// Real moguls are ~0.6-1 m tall, 3-5 m apart, in staggered lines skiers carve into them.
export const MOGULS = { z0: 1010, z1: 1170, v0: 3, v1: 31, A: 0.75, L: 4.2 };
function mogulAt(x, z) {
  const M = MOGULS;
  if (z < M.z0 - 1 || z > M.z1 + 1) return null;
  const v = x - runCenter(z);
  if (v < M.v0 - 1 || v > M.v1 + 1) return null;
  const fade = smooth(M.z0, M.z0 + 6, z) * (1 - smooth(M.z1 - 6, M.z1, z)) * smooth(M.v0, M.v0 + 3, v) * (1 - smooth(M.v1 - 3, M.v1, v));
  if (fade <= 0) return null;
  const w = 2 * Math.PI / (M.L * Math.SQRT2);
  const a = (v + z) * w, b = (v - z) * w;            // diagonal, staggered lines of bumps
  const ca = 0.5 + 0.5 * Math.cos(a), cb = 0.5 + 0.5 * Math.cos(b);
  const vary = 0.7 + 0.6 * fbm(v / 6 + 3, z / 6, 2);   // no two bumps quite the same
  const h = M.A * fade * vary * ca * cb;
  // slope (fade treated as constant: it changes over metres, the bumps over centimetres)
  const da = -0.5 * Math.sin(a) * w * cb, db = -0.5 * Math.sin(b) * w * ca;
  return [h, M.A * fade * vary * (da + db), M.A * fade * vary * (da - db)];   // [height, d/dv, d/dz]
}
export const mogulHeight = (x, z) => { const m = mogulAt(x, z); return m ? m[0] : 0; };
// how deep and soft the snow is: 0 on the groomed run, 1 in the untracked powder off the sides
export function powderAt(x, z) {
  if (CB) return CB.powderAt(x, z);
  const ad = Math.abs(x - runCenter(z));
  return smooth(RUN_HALF - 1, RUN_HALF + 7, ad);
}
export function ground(x, z) {
  if (CB) {   // the real mountain, plus its park features
    const k = kickerAt(x, z), r = k ? null : rampAt(x, z), m = k || r ? null : CB.bumpAt(x, z);
    return CB.ground(x, z) + (k ? jumpShape(k[0], k[1])[0] : 0) + (r ? r[0] : 0) + (m ? m[0] : 0);
  }
  const k = kickerAt(x, z);
  const r = k ? null : rampAt(x, z);
  const m = k ? null : mogulAt(x, z);
  return terrainHeight(x, z) + (k ? jumpShape(k[0], k[1])[0] : 0) + (r ? r[0] : 0) + (m ? m[0] : 0);
}
const _n = new THREE.Vector3();
export function normal(x, z, out = _n) {
  if (CB) {
    CB.normal(x, z, out);
    const k = kickerAt(x, z), r = k ? null : rampAt(x, z), m = k || r ? null : CB.bumpAt(x, z);
    if (!k && !r && !m) return out;
    let gx = -out.x / out.y, gz = -out.z / out.y;
    if (k) { const d = jumpShape(k[0], k[1])[1]; gx += d * k[0].ux; gz += d * k[0].uz; }
    else if (r) { gx += r[1] * r[2].ux; gz += r[1] * r[2].uz; }
    else { gx += m[1]; gz += m[2]; }
    return out.set(-gx, 1, -gz).normalize();
  }
  const e = 0.6;
  let gx = (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e);
  let gz = (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
  const k = kickerAt(x, z);
  if (k) { const d = jumpShape(k[0], k[1])[1]; gx += d * k[0].ux; gz += d * k[0].uz; }
  else {
    const r = rampAt(x, z); if (r) { gx += r[1] * r[2].ux; gz += r[1] * r[2].uz; }
    const m = mogulAt(x, z); if (m) { gx += m[1]; gz += m[2] - m[1] * (runCenter(z + 0.5) - runCenter(z - 0.5)); }
  }
  return out.set(-gx, 1, -gz).normalize();
}
export function downhillYaw(x, z) {
  const n = normal(x, z, new THREE.Vector3());
  return Math.atan2(n.x, n.z);
}

// ---------- trees (instanced) + collision grid
export const trees = [];
export const LIFT_X = 92;   // the chairlift runs straight up the skier's right of the run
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
    if (z > 1000 && z < 1180 && ad < RUN_HALF + 2) continue;   // keep the mogul field clear
    if (rnd() > p) continue;
    if (z > PARK_Z0 - 30 && z < PARK_Z1 + 30 && ad < RUN_HALF + 4) continue;
    if (Math.abs(x - LIFT_X) < 10) continue;   // the lift line is cut through the trees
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
// other things you can hit (lift towers, rocks): { x, z, r, top (height above snow), kind }
export function addObstacle(o) {
  const key = Math.floor(o.x / TGRID) + ',' + Math.floor(o.z / TGRID);
  if (!tgrid.has(key)) tgrid.set(key, []);
  tgrid.get(key).push(o);
}
export function treeHit(x, z, rad = 0.35) {
  if (CB) return CB.treeHit(x, z, rad);
  const gx = Math.floor(x / TGRID), gz = Math.floor(z / TGRID);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const list = tgrid.get((gx + a) + ',' + (gz + b));
    if (list) for (const t of list) { if (Math.hypot(t.x - x, t.z - z) < t.r + rad) return t; }
  }
  return null;
}

// ---------- scene building
export function snowTexture() {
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

// Snow detail in the shader: groomer corduroy (fine ridges down the fall line, a seam between each
// ~4.5 m groomer pass), and ice-crystal glints that twinkle as you move, the way real snow does in sun.
export const snowFx = { glint: { value: 1 } };   // weather turns the sparkle down under cloud
export function snowShader(m) {
  m.onBeforeCompile = sh => {
    sh.uniforms.uGlint = snowFx.glint;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 piste; attribute float canopy; varying vec2 vPiste; varying vec3 vWorld; varying float vCanopy;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPiste = piste; vCanopy = canopy; vWorld = (modelMatrix * vec4(position, 1.)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vPiste; varying vec3 vWorld; varying float vCanopy; uniform float uGlint;
float h21(vec2 p) { p = mod(p, 512.0); vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float u = vPiste.y;
  float fw = fwidth(u * 14.0);                                  // fade the ridges out before they alias
  float ridge = 0.5 + 0.5 * sin(u * 6.2832 * 14.0);
  float cord = mix(ridge, 0.5, clamp(fw * 1.6, 0.0, 1.0));
  float pass = abs(fract(u / 4.5 + 0.5) - 0.5) * 4.5;            // distance to the nearest seam in metres
  float seam = 1.0 - smoothstep(0.05, 0.22, pass);
  float g = vPiste.x;
  diffuseColor.rgb *= 1.0 - g * (0.045 * cord + 0.05 * seam);
  // forest seen from a distance: the canopy, not the snow under it (up close the real trees are drawn instead)
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.09, 0.13, 0.11), vCanopy * smoothstep(150.0, 600.0, length(cameraPosition - vWorld)) * 0.85);
}`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
{
  vec2 cell = floor(vWorld.xz * 30.0);
  float r = h21(cell);
  vec3 toCam = normalize(cameraPosition - vWorld);
  float tw = fract(r * 17.0 + dot(toCam, vec3(9.0, 5.0, 7.0)) * 2.0);
  float near = 1.0 - smoothstep(3.0, 11.0, length(cameraPosition - vWorld));
  float glint = step(0.982, r) * smoothstep(0.85, 1.0, tw) * near;
  gl_FragColor.rgb += vec3(1.0, 0.97, 0.9) * glint * 0.9 * uGlint;
}`);
  };
}

function buildTerrain() {
  const pos = new Float32Array(NX * NZ * 3), col = new Float32Array(NX * NZ * 3), uv = new Float32Array(NX * NZ * 2);
  const piste = new Float32Array(NX * NZ * 2);
  const groom = new THREE.Color(0.97, 0.975, 1.0), powder = new THREE.Color(0.86, 0.9, 0.97), c = new THREE.Color();
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i, x = X0 + i * CELL, z = Z0 + j * CELL;
    pos.set([x, H[k], z], k * 3);
    uv.set([x / 6, z / 6], k * 2);
    const ad = Math.abs(x - runCenter(z));
    c.copy(groom).lerp(powder, smooth(RUN_HALF - 4, RUN_HALF + 8, ad));
    col.set([c.r, c.g, c.b], k * 3);
    // groomed amount, and the across-the-run coordinate the groomer's passes follow
    piste.set([1 - smooth(RUN_HALF - 3, RUN_HALF + 3, ad), x - runCenter(z)], k * 2);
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
  g.setAttribute('piste', new THREE.BufferAttribute(piste, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const tex = snowTexture();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, bumpMap: tex, bumpScale: 0.6, map: tex });
  snowShader(m);
  // split into strips down the hill so the GPU skips the parts behind the camera; they share one vertex buffer
  const group = new THREE.Group(); group.material = m;
  const ROWS = 24;
  for (let j0 = 0; j0 < NZ - 1; j0 += ROWS) {
    const j1 = Math.min(NZ - 1, j0 + ROWS);
    const cg = new THREE.BufferGeometry();
    for (const k in g.attributes) cg.setAttribute(k, g.attributes[k]);
    cg.setIndex(new THREE.BufferAttribute(idx.slice(j0 * (NX - 1) * 6, j1 * (NX - 1) * 6), 1));
    let lo = Infinity, hi = -Infinity;
    for (let k = j0 * NX; k < (j1 + 1) * NX; k++) { lo = Math.min(lo, pos[k * 3 + 1]); hi = Math.max(hi, pos[k * 3 + 1]); }
    cg.boundingBox = new THREE.Box3(new THREE.Vector3(X0, lo, Z0 + j0 * CELL), new THREE.Vector3(X1, hi, Z0 + j1 * CELL));
    cg.boundingSphere = cg.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(cg, m);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

function buildKickers() {
  const group = new THREE.Group();
  const snow = new THREE.MeshStandardMaterial({ color: 0xeef3fa, roughness: 0.85, side: THREE.DoubleSide });
  const wall = new THREE.MeshStandardMaterial({ color: 0xb3c3d9, roughness: 0.95, side: THREE.DoubleSide });   // cut snow walls read darker
  const dye = { lip: new THREE.MeshStandardMaterial({ color: PAL.rust, roughness: 0.9 }), knuckle: new THREE.MeshStandardMaterial({ color: 0x2f5fa8, roughness: 0.9 }),
    edge: new THREE.MeshStandardMaterial({ color: 0x4d79bd, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }) };
  for (const k of kickers) {
    const P = (u, v, top) => {
      const x = k.x + u * k.ux - v * k.uz, z = k.z + u * k.uz + v * k.ux;
      return [x, baseH(x, z) + (top ? jumpShape(k, u)[0] : -0.6), z];
    };
    // sample densely on the curved parts
    const us = [];
    for (let u = 0; u < k.Lt; u += 0.5) us.push(u);
    us.push(k.Lt, k.Lt + k.D / 2);
    for (let w = 0; w <= KNUCKLE; w += 0.25) us.push(k.Lt + k.D + w);
    for (let u = k.Lt + k.D + KNUCKLE + 1; u < k.L; u += 1) us.push(u);
    us.push(k.L);
    const pts = [], top = [], sides = [];
    us.forEach((u, s) => {
      for (const [v, up] of [[-k.W / 2, 0], [-k.W / 2, 1], [k.W / 2, 1], [k.W / 2, 0]]) pts.push(...P(u, v, up));
      if (s) {
        const a = (s - 1) * 4, b = s * 4;
        for (let e = 0; e < 3; e++) (e === 1 ? top : sides).push(a + e, b + e, a + e + 1, a + e + 1, b + e, b + e + 1);
      }
    });
    const n = us.length - 1, end = [n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3];
    const g0 = new THREE.BufferGeometry();
    g0.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g0.setIndex([...top, ...sides, ...end]);
    g0.addGroup(0, top.length, 0); g0.addGroup(top.length, sides.length + end.length, 1);
    const g = g0.toNonIndexed(); g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, [snow, wall]);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    // dye down both edges of the takeoff and table, following the shape, so the jump's outline reads from far up the run-in
    for (const side of [-1, 1]) {
      const v = side * (k.W / 2 - 0.25), E = [];
      const ue = us.filter(u => u <= k.Lt + k.D + KNUCKLE);
      ue.forEach((u, i) => {
        for (const dv of [-0.18, 0.18]) { const q = P(u, v + dv, 1); E.push(q[0], q[1] + 0.025, q[2]); }
      });
      const ei = [];
      for (let i = 0; i < ue.length - 1; i++) { const a = i * 2; ei.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(E, 3)); eg.setIndex(ei); eg.computeVertexNormals();
      const edgeMesh = new THREE.Mesh(eg, dye.edge); edgeMesh.receiveShadow = true; group.add(edgeMesh);
    }
    // dye lines like real park crews paint: lip edge and knuckle, so you can read the jump from the run-in
    for (const [u, mat, slope] of [[k.Lt - 0.15, dye.lip, k.ta], [k.Lt + k.D, dye.knuckle, 0]]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(k.W, 0.03, 0.3), mat);
      const [lx, ly, lz] = P(u, 0, 1);
      line.position.set(lx, ly + 0.01, lz);
      line.rotation.set(-Math.atan(slope - PARK_SLOPE), Math.atan2(k.ux, k.uz), 0, 'YXZ');
      group.add(line);
    }
  }
  return group;
}

export function treeGeometry() {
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
  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  // one instanced batch per 120 m of hill, so batches off screen aren't drawn
  const group = new THREE.Group(), BAND = 120;
  for (let z0 = Z0; z0 < Z1; z0 += BAND) {
    const list = trees.filter(t => t.z >= z0 && t.z < z0 + BAND);
    if (!list.length) continue;
    const mesh = new THREE.InstancedMesh(g, m, list.length);
    list.forEach((t, i) => {
      q.setFromEuler(e.set(t.lean, t.rot, t.lean * 0.5));
      M.compose(new THREE.Vector3(t.x, terrainHeight(t.x, t.z) - 0.3, t.z), q, new THREE.Vector3(t.s, t.s * (0.9 + (t.rot % 0.4)), t.s));
      mesh.setMatrixAt(i, M);
    });
    mesh.computeBoundingSphere();
    mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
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
    uniforms: { top: { value: new THREE.Color(0x2f62a8) }, mid: { value: new THREE.Color(0x8db6e0) }, bot: { value: new THREE.Color(0xdce8f3) }, sun: { value: new THREE.Vector3(-0.45, 0.42, -0.78).normalize() }, glow: { value: 1 }, match: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform vec3 top, mid, bot, sun; uniform float glow, match; varying vec3 vP;
      void main(){ float y = vP.y; vec3 c = mix(bot, mid, smoothstep(-0.02, 0.18, y)); c = mix(c, top, smoothstep(0.18, 0.75, y));
        float s = max(dot(vP, sun), 0.); c += vec3(1., .86, .65) * (pow(s, 600.) * 2. + pow(s, 12.) * .18) * glow;
        // match = 1: encode like the fog, which three.js adds after tone mapping, so in cloud sky and fog meet exactly
        gl_FragColor = vec4(mix(c, sRGBTransferOETF(vec4(c, 1.)).rgb, match), 1.); }`,
  });
  return new THREE.Mesh(geo, mat);
}

function buildJibs() {
  const group = new THREE.Group();
  const snow = new THREE.MeshStandardMaterial({ color: 0xf2f5fb, roughness: 0.9 });
  const top = new THREE.MeshStandardMaterial({ color: 0x2b2d33, roughness: 0.35, metalness: 0.2 });
  const side = new THREE.MeshStandardMaterial({ color: PAL.mustard, roughness: 0.6 });
  const edge = new THREE.MeshStandardMaterial({ color: 0xc9ccd2, roughness: 0.3, metalness: 0.9 });
  const steel = new THREE.MeshStandardMaterial({ color: 0xb4442a, roughness: 0.4, metalness: 0.6 });
  for (const j of jibs) {
    const yaw = Math.atan2(j.ux, j.uz), pitch = Math.asin(-j.dir.y);
    const mid = new THREE.Vector3(j.x + j.ux * j.len / 2, (j.y0 + j.y1) / 2, j.z + j.uz * j.len / 2);
    const place = (m, dy = 0) => { m.position.copy(mid); m.position.y += dy; m.rotation.set(pitch, yaw, 0, 'YXZ'); m.castShadow = m.receiveShadow = true; group.add(m); return m; };
    const L = j.len / Math.cos(pitch);
    if (j.type === 'box') {
      place(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, L), top), -0.015);
      place(new THREE.Mesh(new THREE.BoxGeometry(0.52, j.h + 0.3, L), side), -0.03 - (j.h + 0.3) / 2);
      for (const s of [-1, 1]) { const e = place(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.04, L), edge), -0.01); e.translateX(s * 0.255); }
    } else {
      const tube = place(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, L, 12), steel), -0.03);
      tube.rotateX(Math.PI / 2);
      for (let u = 0.6; u < j.len; u += (j.len - 1.2) / 2) {   // legs down to base plates in the snow
        const x = j.x + j.ux * u, z = j.z + j.uz * u, y = jibTop(j, u);
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, j.h + 0.3, 8), steel);
        leg.position.set(x, y - 0.06 - (j.h + 0.3) / 2, z); leg.castShadow = true; group.add(leg);
      }
    }
    // snow on-ramp
    const rg = new THREE.BufferGeometry(), P = [];
    const corner = (u, v, up) => { const x = j.x + u * j.ux - v * j.uz, z = j.z + u * j.uz + v * j.ux; return [x, baseH(x, z) + (up ? j.h * 0.92 * (u + JIB_RAMP) / JIB_RAMP : -0.2), z]; };
    const A = corner(-JIB_RAMP, -0.9, 1), B = corner(-JIB_RAMP, 0.9, 1), C = corner(0, -0.9, 1), D = corner(0, 0.9, 1), C0 = corner(0, -0.9, 0), D0 = corner(0, 0.9, 0);
    P.push(...A, ...C, ...B, ...B, ...C, ...D, ...C0, ...C, ...A, ...D0, ...B, ...D, ...C0, ...D0, ...C, ...C, ...D0, ...D);
    rg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); rg.computeVertexNormals();
    const ramp = new THREE.Mesh(rg, snow); ramp.receiveShadow = true; group.add(ramp);
    snow.side = THREE.DoubleSide;
  }
  return group;
}

function buildMoguls(mat) {
  const M = MOGULS, step = 0.35;
  const nv = Math.round((M.v1 - M.v0 + 2) / step) + 1, nz = Math.round((M.z1 - M.z0 + 2) / step) + 1;
  const pos = new Float32Array(nv * nz * 3), col = new Float32Array(nv * nz * 3), uv = new Float32Array(nv * nz * 2), pis = new Float32Array(nv * nz * 2);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nv; i++) {
    const z = M.z0 - 1 + j * step, x = runCenter(z) + M.v0 - 1 + i * step, k = j * nv + i;
    const m = mogulAt(x, z);
    pos.set([x, baseH(x, z) + (m ? m[0] : 0), z], k * 3);
    const shade = m ? 1 - 0.05 * (1 - m[0] / M.A) : 1;    // scraped troughs read a touch greyer
    col.set([0.95 * shade, 0.96 * shade, 0.99 * shade], k * 3);
    uv.set([x / 6, z / 6], k * 2);
    pis.set([0, x], k * 2);
  }
  const idx = [];
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nv - 1; i++) { const a = j * nv + i, b = a + 1, c = a + nv, d = c + 1; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('piste', new THREE.BufferAttribute(pis, 2));
  g.setIndex(idx); g.computeVertexNormals();
  const m2 = mat.clone(); m2.polygonOffset = true; m2.polygonOffsetFactor = -1; m2.polygonOffsetUnits = -1;
  m2.onBeforeCompile = mat.onBeforeCompile;
  const mesh = new THREE.Mesh(g, m2); mesh.receiveShadow = true; mesh.castShadow = true;
  return mesh;
}

export const debug = { kickers, runCenter, jibs };
export { terrainHeight, smooth, fbm, X0, X1, Z0, Z1 };
// the park features alone, for the real mountain (cbscene.js builds everything else there)
export function buildPark(scene) { if (kickers.length || jibs.length) scene.add(buildKickers(), buildJibs()); }
export function buildWorld(scene) {
  if (CB) return;   // cbscene.js builds the real mountain
  const terrain = buildTerrain();
  scene.add(terrain, buildMoguls(terrain.material), buildKickers(), buildJibs(), buildTrees(), buildMountains());
}
export const SUN_DIR = new THREE.Vector3(-0.45, 0.42, -0.78).normalize();

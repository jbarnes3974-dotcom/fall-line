// Resort furniture: the chairlift (towers, cable, moving chairs with riders), trail signs,
// piste-edge poles and rocks. Everything here sits on the same height grid the skier rides on.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { terrainHeight, runCenter, RUN_HALF, LIFT_X, kickers, PARK_Z0, PARK_Z1, START_Z, addObstacle, smooth, fbm, X0, X1, Z0, Z1, PAL, MOGULS } from './world.js';

let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// paint a geometry one flat colour (as a vertex colour) so many parts can share one material
export function tint(g, hex) {
  g = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  if (g.attributes.uv) g.deleteAttribute('uv');
  return g;
}
export const painted = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 });

// ---------------------------------------------------------------- chairlift
// A fixed-grip quad like most of the lifts at Crested Butte: steel towers every ~55 m, the uphill
// cable on the side nearest the run, chairs every ~22 m moving at 2.3 m/s (a typical fixed-grip speed).
const TOP_Z = -36, BOT_Z = 1612, GAUGE = 2.7, HANG = 2.5, CHAIR_GAP = 22, LIFT_SPEED = 2.3;
const towers = [];
function planTowers() {
  const n = Math.ceil((BOT_Z - TOP_Z) / 55);
  for (let i = 0; i <= n; i++) {
    const z = TOP_Z + (BOT_Z - TOP_Z) * i / n;
    const g = Math.max(terrainHeight(LIFT_X - GAUGE, z), terrainHeight(LIFT_X + GAUGE, z));
    towers.push({ z, g, top: g + (i === 0 || i === n ? 6 : 9.5) });
  }
  // raise towers until the chairs clear the snow by at least 3 m everywhere along each span
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < towers.length - 1; i++) {
      let worst = 0;
      for (let t = 0.05; t < 1; t += 0.05) {
        const z = towers[i].z + (towers[i + 1].z - towers[i].z) * t;
        const clear = cableY(z) - HANG - Math.max(terrainHeight(LIFT_X - GAUGE, z), terrainHeight(LIFT_X + GAUGE, z));
        worst = Math.min(worst, clear - 3);
      }
      if (worst < 0) { towers[i].top -= worst * 0.6; towers[i + 1].top -= worst * 0.6; }
    }
  }
}
function cableY(z) {
  let i = 0;
  while (i < towers.length - 2 && towers[i + 1].z < z) i++;
  const a = towers[i], b = towers[i + 1];
  const t = Math.min(1, Math.max(0, (z - a.z) / (b.z - a.z)));
  return a.top + (b.top - a.top) * t - 4 * (b.z - a.z) * 0.012 * t * (1 - t);   // the cable sags between towers
}

export function towerGeometry(h) {
  const steel = 0x7d8794, dark = 0x3b4049;
  const parts = [];
  const col = new THREE.CylinderGeometry(0.32, 0.42, h, 10); col.translate(0, h / 2, 0); parts.push(tint(col, steel));
  const base = new THREE.CylinderGeometry(0.7, 0.8, 0.5, 10); base.translate(0, 0.25, 0); parts.push(tint(base, 0x9a9a96));
  const arm = new THREE.BoxGeometry(GAUGE * 2 + 1.2, 0.35, 0.35); arm.translate(0, h - 0.3, 0); parts.push(tint(arm, steel));
  for (const s of [-1, 1]) {
    const sheave = new THREE.BoxGeometry(0.3, 0.35, 2.6); sheave.translate(s * GAUGE, h + 0.05, 0); parts.push(tint(sheave, dark));
  }
  const ladder = new THREE.BoxGeometry(0.06, h - 1, 0.35); ladder.translate(0.38, h / 2, 0); parts.push(tint(ladder, dark));
  return mergeGeometries(parts);
}

export function chairGeometry() {
  // built facing +z: the rider's back is toward -z
  const frame = 0x3b4049, seat = 0x2f5fa8;
  const parts = [];
  const hanger = new THREE.CylinderGeometry(0.05, 0.05, HANG, 6); hanger.translate(0, -HANG / 2, -0.1); parts.push(tint(hanger, frame));
  const grip = new THREE.BoxGeometry(0.25, 0.3, 0.5); grip.translate(0, 0, -0.1); parts.push(tint(grip, frame));
  const bench = new THREE.BoxGeometry(2.2, 0.12, 0.6); bench.translate(0, -HANG, 0.15); parts.push(tint(bench, seat));
  const back = new THREE.BoxGeometry(2.2, 0.6, 0.08); back.rotateX(-0.2); back.translate(0, -HANG + 0.38, -0.18); parts.push(tint(back, seat));
  const rail = new THREE.BoxGeometry(2.3, 0.06, 0.06); rail.translate(0, -HANG - 0.05, 0.45); parts.push(tint(rail, frame));
  for (const s of [-1, 1]) {
    const arm = new THREE.BoxGeometry(0.05, 0.05, 0.6); arm.translate(s * 1.12, -HANG + 0.32, 0.12); parts.push(tint(arm, frame));
  }
  // safety bar, lowered, with the footrest under the skis
  const bar = new THREE.BoxGeometry(2.0, 0.05, 0.05); bar.translate(0, -HANG + 0.45, 0.75); parts.push(tint(bar, frame));
  const foot = new THREE.BoxGeometry(2.0, 0.05, 0.25); foot.translate(0, -HANG - 0.55, 0.9); parts.push(tint(foot, frame));
  return mergeGeometries(parts);
}

export function gondolaGeometry() {
  // an enclosed six-seat cabin, chamfered and slightly tapered like modern ones, hanging from its arm;
  // same origin (the cable grip) as a chair
  const body = 0xc3c8cf, glass = 0x3a4a5e, stripe = 0x1f2c45, metal = 0x3b4049, parts = [];
  const oct = (rt, rb, h, y, col) => { const g = new THREE.CylinderGeometry(rt, rb, h, 8, 1); g.rotateY(Math.PI / 8); g.translate(0, y, 0); parts.push(tint(g, col)); };
  const grip = new THREE.BoxGeometry(0.22, 0.28, 0.55); grip.translate(0, 0.05, 0); parts.push(tint(grip, metal));
  const arm = new THREE.CylinderGeometry(0.05, 0.05, 1.5, 6); arm.translate(0, -0.75, 0); parts.push(tint(arm, metal));
  const hub = new THREE.CylinderGeometry(0.18, 0.18, 0.1, 8); hub.translate(0, -1.47, 0); parts.push(tint(hub, metal));
  oct(0.85, 0.98, 0.22, -1.62, body);          // roof
  oct(0.98, 1.06, 0.95, -2.2, glass);          // the window band
  for (let k = 0; k < 8; k++) {                // pillars between the panes
    const a = (k / 8 + 1 / 16) * Math.PI * 2, p = new THREE.BoxGeometry(0.1, 0.95, 0.1);
    p.translate(Math.sin(a) * 1.0, -2.2, Math.cos(a) * 1.0); parts.push(tint(p, body));
  }
  oct(1.08, 1.08, 0.14, -2.73, stripe);
  oct(1.08, 0.9, 0.75, -3.17, body);           // lower body, tucked in at the floor
  return mergeGeometries(parts);
}

export function riderGeometry() {
  // a seated figure (one per instance, coloured per instance), skis dangling forward
  const parts = [];
  const torso = new THREE.BoxGeometry(0.42, 0.55, 0.28); torso.translate(0, -HANG + 0.38, -0.02); parts.push(tint(torso, 0xffffff));
  const head = new THREE.SphereGeometry(0.13, 10, 8); head.translate(0, -HANG + 0.8, 0); parts.push(tint(head, 0xeeeeee));
  const thighs = new THREE.BoxGeometry(0.38, 0.16, 0.5); thighs.translate(0, -HANG + 0.12, 0.3); parts.push(tint(thighs, 0x26324a));
  const shins = new THREE.BoxGeometry(0.34, 0.5, 0.15); shins.translate(0, -HANG - 0.18, 0.55); parts.push(tint(shins, 0x26324a));
  for (const s of [-1, 1]) {
    const ski = new THREE.BoxGeometry(0.09, 0.03, 1.7); ski.translate(s * 0.1, -HANG - 0.48, 0.75); ski.rotateX(0); parts.push(tint(ski, 0xd9d4c5));
  }
  return mergeGeometries(parts);
}

export function stationGeometry(top) {
  // a drive terminal: the bullwheel inside a painted housing on an A-frame, a liftie hut beside it
  const parts = [];
  const hut = new THREE.BoxGeometry(4, 3, 3.6); hut.translate(9, 1.5, 0); parts.push(tint(hut, 0x7a5236));
  const roof = new THREE.CylinderGeometry(0.01, 3.4, 1.5, 4, 1); roof.rotateY(Math.PI / 4); roof.scale(1, 1, 0.85); roof.translate(9, 3.75, 0); parts.push(tint(roof, 0x40332c));
  const win = new THREE.BoxGeometry(2.6, 1, 0.05); win.translate(9, 1.9, 1.82); parts.push(tint(win, 0x9fc3e0));
  const housing = new THREE.BoxGeometry(GAUGE * 2 + 1.6, 1.6, GAUGE * 2 + 1.6); housing.translate(0, top + 0.5, 0); parts.push(tint(housing, 0x2f5fa8));
  const cap = new THREE.BoxGeometry(GAUGE * 2 + 1.9, 0.25, GAUGE * 2 + 1.9); cap.translate(0, top + 1.4, 0); parts.push(tint(cap, 0xefe4cc));
  for (const s of [-1, 1]) {
    const leg = new THREE.BoxGeometry(0.45, top + 0.4, 0.45); leg.rotateZ(s * 0.18); leg.translate(s * (0.4 + (top / 2) * 0.18), (top - 0.2) / 2, 0); parts.push(tint(leg, 0x7d8794));
  }
  const wheel = new THREE.TorusGeometry(GAUGE, 0.12, 6, 28); wheel.rotateX(Math.PI / 2); wheel.translate(0, top - 0.35, 0); parts.push(tint(wheel, 0x3b4049));
  const pad = new THREE.BoxGeometry(GAUGE * 2 + 4, 0.3, 6); pad.translate(0, 0.15, 0); parts.push(tint(pad, 0xdfe6ef));
  return mergeGeometries(parts);
}

let chairs, riders, chairCount, chairT = 0;
const loopLen = () => 2 * (BOT_Z - TOP_Z);
const _M = new THREE.Matrix4(), _Q = new THREE.Quaternion(), _P = new THREE.Vector3(), _S = new THREE.Vector3(1, 1, 1), _Z = new THREE.Vector3(0, 0, 0), UP = new THREE.Vector3(0, 1, 0);
const riderOn = [];

function buildLift(group) {
  planTowers();
  towers.forEach((t, i) => {
    if (i === 0 || i === towers.length - 1) return;
    const m = new THREE.Mesh(towerGeometry(t.top - t.g + 0.6), painted);
    m.position.set(LIFT_X, t.g - 0.5, t.z); m.castShadow = true;
    group.add(m);
    addObstacle({ x: LIFT_X, z: t.z, r: 0.5, top: t.top - t.g, kind: 'Lift tower' });
  });
  for (const [i, top] of [[0, true], [towers.length - 1, false]]) {
    const t = towers[i], h = t.top - t.g;
    const m = new THREE.Mesh(stationGeometry(h), painted);
    m.position.set(LIFT_X, t.g, t.z); if (!top) m.rotation.y = Math.PI;
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    addObstacle({ x: LIFT_X, z: t.z, r: GAUGE + 1, top: h, kind: 'Lift tower' });
    addObstacle({ x: LIFT_X + (top ? 9 : -9), z: t.z, r: 3, top: 4, kind: 'Lift tower' });
  }
  // cables
  const mat = new THREE.LineBasicMaterial({ color: 0x2b2f36 });
  for (const s of [-1, 1]) {
    const pts = [];
    for (let z = TOP_Z; z <= BOT_Z; z += 4) pts.push(new THREE.Vector3(LIFT_X + s * GAUGE, cableY(z) + 0.05, z));
    pts.push(new THREE.Vector3(LIFT_X + s * GAUGE, cableY(BOT_Z) + 0.05, BOT_Z));
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
  }
  chairCount = Math.floor(loopLen() / CHAIR_GAP);
  chairs = new THREE.InstancedMesh(chairGeometry(), painted, chairCount);
  chairs.castShadow = true; chairs.frustumCulled = false;
  const riderMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  riders = new THREE.InstancedMesh(riderGeometry(), riderMat, chairCount * 2);
  riders.castShadow = true; riders.frustumCulled = false;
  const jackets = [0xc8432b, 0x2f6fb5, 0x2a8a6a, 0xe0b341, 0x6b3fa0, 0x1d2433, 0xe6e1d6, 0xd0602a, 0x3aa0c8];
  for (let i = 0; i < chairCount * 2; i++) {
    riderOn.push(rnd() < 0.45);
    riders.setColorAt(i, new THREE.Color(jackets[Math.floor(rnd() * jackets.length)]));
  }
  group.add(chairs, riders);
  updateLift(0);
}

function updateLift(dt) {
  chairT = (chairT + dt * LIFT_SPEED) % loopLen();
  const len = BOT_Z - TOP_Z;
  for (let i = 0; i < chairCount; i++) {
    const d = (i * CHAIR_GAP + chairT) % loopLen();
    const goingUp = d < len;
    const z = goingUp ? BOT_Z - d : TOP_Z + (d - len);
    const x = LIFT_X + (goingUp ? -GAUGE : GAUGE);
    _P.set(x, cableY(z), z);
    // swing a little, as chairs do when they cross a tower
    _Q.setFromAxisAngle(UP, goingUp ? Math.PI : 0);
    _M.compose(_P, _Q, _S);
    chairs.setMatrixAt(i, _M);
    for (let k = 0; k < 2; k++) {
      const on = goingUp && riderOn[i * 2 + k];
      const off = (k ? 0.5 : -0.5) * (goingUp ? -1 : 1);
      _P.set(x + off, cableY(z), z);
      _M.compose(_P, _Q, on ? _S : _Z);
      riders.setMatrixAt(i * 2 + k, _M);
    }
  }
  chairs.instanceMatrix.needsUpdate = true;
  riders.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------- signs
export function signTexture(draw, w = 512, h = 256) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const paint = () => { const g = c.getContext('2d'); g.clearRect(0, 0, w, h); draw(g, w, h); t.needsUpdate = true; };
  paint();
  if (document.fonts) document.fonts.ready.then(paint);   // redraw once the poster font has loaded
  return t;
}
export const FONT = '"Big Shoulders Display", Impact, sans-serif';

function signBoard(tex, w, h, postH, x, z, faceYaw, posts = 2) {
  const g = new THREE.Group();
  const board = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 }));
  board.position.y = postH + h / 2;
  const backing = new THREE.Mesh(tint(new THREE.BoxGeometry(w + 0.1, h + 0.1, 0.06), 0x5c4030), painted);
  backing.position.set(0, postH + h / 2, -0.04);
  g.add(board, backing);
  const offs = posts === 1 ? [0] : [-w / 2 + 0.15, w / 2 - 0.15];
  for (const o of offs) {
    const p = new THREE.Mesh(tint(new THREE.CylinderGeometry(0.06, 0.06, postH + h, 6), 0x5c4030), painted);
    p.position.set(o, (postH + h) / 2, -0.09);
    g.add(p);
  }
  g.position.set(x, terrainHeight(x, z) - 0.1, z);
  g.rotation.y = faceYaw;
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

function buildSigns(group) {
  // facing uphill (toward -z) means rotation PI
  const top = signTexture((g, w, h) => {
    g.fillStyle = '#efe4cc'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1f2c45'; g.fillRect(0, 0, w, 14); g.fillRect(0, h - 14, w, 14);
    g.fillStyle = '#2f5fa8'; g.fillRect(34, 70, 116, 116);                   // blue square: intermediate
    g.fillStyle = '#1f2c45'; g.font = `900 92px ${FONT}`; g.textBaseline = 'middle';
    g.fillText('PRACTICE', 180, 100); g.font = `700 60px ${FONT}`; g.fillText('HILL  ·  PARK ↓', 180, 172);
  });
  const zTop = START_Z + 14;
  group.add(signBoard(top, 2.6, 1.3, 1.2, runCenter(zTop) + 9, zTop, Math.PI));

  const park = signTexture((g, w, h) => {
    g.fillStyle = '#1f2c45'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#d9971f'; g.fillRect(0, h - 40, w, 20); g.fillStyle = '#b4442a'; g.fillRect(0, h - 20, w, 20);
    g.fillStyle = '#efe4cc'; g.font = `900 104px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('TERRAIN PARK', w / 2, 86);
    g.font = `700 40px ${FONT}`; g.fillText('SMALL LEFT · MEDIUM RIGHT · LARGE CENTRE', w / 2, 166);
  }, 1024, 256);
  const zP = PARK_Z0 - 40;
  group.add(signBoard(park, 6, 1.5, 1.6, runCenter(zP) - RUN_HALF + 4, zP, Math.PI));

  const bumps = signTexture((g, w, h) => {
    g.fillStyle = '#efe4cc'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1b1b1b'; g.save(); g.translate(110, h / 2); g.rotate(Math.PI / 4); g.fillRect(-52, -52, 104, 104); g.restore();   // black diamond
    g.font = `900 104px ${FONT}`; g.textBaseline = 'middle'; g.fillText('MOGULS', 200, h / 2 + 6);
  });
  const zM = MOGULS.z0 - 14;
  group.add(signBoard(bumps, 2.4, 1.2, 1.2, runCenter(zM) + MOGULS.v1 + 1, zM, Math.PI));

  // a size marker beside the run-in of every jump, like park crews put up
  const sizeTex = {};
  for (const [s, col] of [['S', '#2a8a6a'], ['M', '#2f5fa8'], ['L', '#1f2c45']]) {
    sizeTex[s] = signTexture((g, w, h) => {
      g.fillStyle = '#efe4cc'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#d0602a'; g.beginPath(); g.ellipse(w / 2, h / 2, w / 2 - 10, h / 2 - 10, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = `900 170px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, w / 2, h / 2 + 8);
    }, 256, 256);
  }
  for (const k of kickers) {
    const u = -26, v = k.W / 2 + 1.5;
    const x = k.x + u * k.ux - v * k.uz, z = k.z + u * k.uz + v * k.ux;
    group.add(signBoard(sizeTex[k.size], 0.7, 0.7, 1.0, x, z, Math.atan2(k.ux, k.uz) + Math.PI, 1));
  }
}

// ---------------------------------------------------------------- piste-edge poles and rocks
function buildPoles(group) {
  const parts = [];
  const lower = new THREE.CylinderGeometry(0.025, 0.03, 1.3, 5); lower.translate(0, 0.65, 0); parts.push(tint(lower, 0xe8761f));
  const tip = new THREE.CylinderGeometry(0.025, 0.025, 0.3, 5); tip.translate(0, 1.45, 0); parts.push(tint(tip, 0x1b1b1b));
  const geo = mergeGeometries(parts);
  const spots = [];
  for (let z = START_Z + 30; z < 1570; z += 16) {
    if (z > PARK_Z0 - 20 && z < PARK_Z1 + 20) continue;
    for (const s of [-1, 1]) spots.push([runCenter(z) + s * (RUN_HALF + 1.5), z]);
  }
  const mesh = new THREE.InstancedMesh(geo, painted, spots.length);
  spots.forEach(([x, z], i) => { _M.compose(_P.set(x, terrainHeight(x, z) - 0.15, z), _Q.identity(), _S); mesh.setMatrixAt(i, _M); });
  mesh.castShadow = true;
  group.add(mesh);
}

function buildRocks(group) {
  const base = new THREE.IcosahedronGeometry(1, 1);   // already one vertex per corner
  const p = base.attributes.position;
  for (let i = 0; i < p.count; i++) {   // lumpy, flat-bottomed
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), n = 0.8 + 0.4 * Math.abs(Math.sin(x * 3.1 + z * 2.3 + y));
    p.setXYZ(i, x * n, y * n * 0.7, z * n);
  }
  base.computeVertexNormals();
  const n = base.attributes.normal, cols = [];
  const rock = new THREE.Color(0x4f4a47), snow = new THREE.Color(0xeef3fa);
  for (let i = 0; i < n.count; i += 3) {
    const ny = (n.getY(i) + n.getY(i + 1) + n.getY(i + 2)) / 3;
    const c = ny > 0.55 ? snow : rock;
    for (let k = 0; k < 3; k++) cols.push(c.r, c.g, c.b);
  }
  base.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const list = [];
  for (let tries = 0; tries < 2000 && list.length < 90; tries++) {
    const z = Z0 + 60 + rnd() * (Z1 - Z0 - 120), x = X0 + 20 + rnd() * (X1 - X0 - 40);
    const ad = Math.abs(x - runCenter(z));
    if (ad < RUN_HALF + 8 || Math.abs(x - LIFT_X) < 9) continue;
    if (fbm(x / 40 + 7, z / 40, 2) < 0.5) continue;    // rocks show in clusters where wind scours the snow
    const s = 0.5 + rnd() * 1.3;
    list.push({ x, z, s, rot: rnd() * 6.28 });
  }
  const mesh = new THREE.InstancedMesh(base, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }), list.length);
  list.forEach((r, i) => {
    _M.compose(_P.set(r.x, terrainHeight(r.x, r.z) - r.s * 0.25, r.z), _Q.setFromAxisAngle(UP, r.rot), new THREE.Vector3(r.s, r.s, r.s * 1.2));
    mesh.setMatrixAt(i, _M);
    addObstacle({ x: r.x, z: r.z, r: r.s * 0.9, top: r.s * 0.45, kind: 'Rock' });
  });
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
}

export function buildProps(scene) {
  const group = new THREE.Group();
  buildLift(group); buildSigns(group); buildPoles(group); buildRocks(group);
  scene.add(group);
  return { update: updateLift };
}

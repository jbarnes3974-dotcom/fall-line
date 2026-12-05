// Meshes for the real Crested Butte: terrain in 256 m chunks (full 8 m detail near you, a coarser copy
// far away), the wide backdrop of the surrounding peaks, the forest, and the nine chairlifts with moving chairs.
import * as THREE from 'three';
import { snowShader, snowTexture, treeGeometry } from './world.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tint, painted, towerGeometry, chairGeometry, gondolaGeometry, riderGeometry, stationGeometry, FONT } from './props.js';

const CH = 32, FAR_STRIDE = 4, LOD_DIST = 650;
const GAUGE = 2.7, HANG = 2.5;
const _M = new THREE.Matrix4(), _Q = new THREE.Quaternion(), _P = new THREE.Vector3(), _S = new THREE.Vector3(1, 1, 1), _Z = new THREE.Vector3(0, 0, 0), _E = new THREE.Euler();
const UP = new THREE.Vector3(0, 1, 0);

export function buildCB(scene, R) {
  const group = new THREE.Group(); scene.add(group);
  const d = R.d, H = R.H, nx = d.nx, nz = d.nz, c = d.cell;
  const h = (i, j) => H[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];

  // ---------------------------------------------- terrain material (the practice hill's snow shader)
  const tex = snowTexture();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, bumpMap: tex, bumpScale: 0.6, map: tex });
  snowShader(mat);

  // per-vertex look, shared by both detail levels
  const groomC = new THREE.Color(0.97, 0.975, 1.0), softC = new THREE.Color(0.87, 0.9, 0.965), rockC = new THREE.Color(0.16, 0.16, 0.18), forestC = new THREE.Color(0.09, 0.13, 0.11), col = new THREE.Color();
  // tree density for the far-away canopy tint: the 8 m forest map box-blurred over ~56 m, so from a distance the
  // forest reads as stands thinning out at their edges instead of hard 8 m blocks (which looked like camouflage)
  const FB = (() => {
    const r = 3, a = new Float32Array(nx * nz), b = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let t = 0, n = 0; for (let q = Math.max(0, i - r); q <= Math.min(nx - 1, i + r); q++) { t += R.forest[j * nx + q]; n++; }
      a[j * nx + i] = t / n / 255;
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let t = 0, n = 0; for (let q = Math.max(0, j - r); q <= Math.min(nz - 1, j + r); q++) { t += a[q * nx + i]; n++; }
      b[j * nx + i] = t / n;
    }
    return b;
  })();
  function vertex(i, j, out, k, farLod) {
    const x = d.x0 + i * c, z = d.z0 + j * c, y = h(i, j), idx = j * nx + i;
    out.pos.set([x, y, z], k * 3);
    // normal from the grid (central differences), so chunk edges match exactly
    const gx = (h(i + 1, j) - h(i - 1, j)) / (2 * c), gz = (h(i, j + 1) - h(i, j - 1)) / (2 * c), inv = 1 / Math.hypot(gx, 1, gz);
    out.nrm.set([-gx * inv, inv, -gz * inv], k * 3);
    const g = R.groom[idx], ny = inv;
    col.copy(softC).lerp(groomC, g);
    // cliffs and rock bands: anything too steep to hold snow, off the groomed trails
    const rock = Math.min(1, Math.max(0, (0.8 - ny) / 0.18)) * (1 - g);
    col.lerp(rockC, rock * 0.8);
    // under the canopy: a little shade up close; from far away (where only simple trees or none are drawn) the forest reads dark
    const f = R.forest[idx] / 255;
    if (f) col.multiplyScalar(1 - 0.1 * f);
    out.can[k] = FB[idx];
    out.col.set([col.r, col.g, col.b], k * 3);
    out.uv.set([x / 6, z / 6], k * 2);
    // groomer corduroy runs down the fall line: the ridge coordinate is the position across it (slope averaged over ~48 m)
    const sx = (h(i + 3, j) - h(i - 3, j)), sz = (h(i, j + 3) - h(i, j - 3)), sl = Math.hypot(sx, sz) || 1;
    out.pis.set([g, (x * -sz + z * sx) / sl], k * 2);
  }
  function chunkGeo(i0, j0, stride) {
    const n = CH / stride + 1, cnt = n * n;
    const out = { pos: new Float32Array(cnt * 3), nrm: new Float32Array(cnt * 3), col: new Float32Array(cnt * 3), uv: new Float32Array(cnt * 2), pis: new Float32Array(cnt * 2), can: new Float32Array(cnt) };
    let lo = Infinity, hi = -Infinity;
    for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
      const i = Math.min(nx - 1, i0 + a * stride), j = Math.min(nz - 1, j0 + b * stride);
      vertex(i, j, out, b * n + a, stride > 1);
      const y = h(i, j); lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    const idx = [];
    for (let b = 0; b < n - 1; b++) for (let a = 0; a < n - 1; a++) { const p = b * n + a, q = p + 1, r = p + n, s = r + 1; idx.push(p, r, q, q, r, s); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(out.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(out.nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(out.col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(out.uv, 2));
    g.setAttribute('piste', new THREE.BufferAttribute(out.pis, 2));
    g.setAttribute('canopy', new THREE.BufferAttribute(out.can, 1));
    g.setIndex(idx);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(d.x0 + i0 * c, lo, d.z0 + j0 * c), new THREE.Vector3(d.x0 + (i0 + CH) * c, hi, d.z0 + (j0 + CH) * c));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    return g;
  }
  const chunks = [];
  for (let j0 = 0; j0 < nz - 1; j0 += CH) for (let i0 = 0; i0 < nx - 1; i0 += CH) {
    const near = new THREE.Mesh(chunkGeo(i0, j0, 1), mat), far = new THREE.Mesh(chunkGeo(i0, j0, FAR_STRIDE), mat);
    near.receiveShadow = true; far.receiveShadow = true; far.visible = false;
    group.add(near, far);
    chunks.push({ near, far, cx: d.x0 + (i0 + CH / 2) * c, cz: d.z0 + (j0 + CH / 2) * c });
  }

  // ---------------------------------------------- backdrop: 26 km of the real surrounding mountains
  {
    const b = R.b, n = b.nx * b.nz, pos = new Float32Array(n * 3), cols = new Float32Array(n * 3);
    let seed = 99; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const snowB = new THREE.Color(0.93, 0.95, 0.99), forestB = new THREE.Color(0.11, 0.15, 0.13), rockB = new THREE.Color(0.2, 0.2, 0.23);
    for (let j = 0; j < b.nz; j++) for (let i = 0; i < b.nx; i++) {
      const k = j * b.nx + i, x = b.x0 + i * b.cell, z = b.z0 + j * b.cell;
      let y = R.B[k];
      // under the detailed terrain, sink the backdrop out of the way
      // (well inside, sink it far: on steep convex slopes the coarse 60 m surface rises metres above the 8 m one)
      if (R.inside(x, z, b.cell * 1.05)) y -= 80; else if (R.inside(x, z, -b.cell)) y -= 2.5;
      pos.set([x, y, z], k * 3);
      const gx = (R.B[Math.min(k + 1, n - 1)] - R.B[Math.max(k - 1, 0)]) / (2 * b.cell), gz = (R.B[Math.min(k + b.nx, n - 1)] - R.B[Math.max(k - b.nx, 0)]) / (2 * b.cell);
      const ny = 1 / Math.hypot(gx, 1, gz), elev = R.B[k] + d.hmin;
      col.copy(snowB);
      // dense conifer below about 3,450 m on gentler slopes, thinning toward treeline; bare rock on the steepest faces
      const treeline = 1 - Math.min(1, Math.max(0, (elev - 3250) / 250));
      const patch = 0.5 + 0.25 * Math.sin(x / 410 + Math.sin(z / 530) * 2) + 0.25 * Math.sin(z / 290 + Math.sin(x / 370) * 2);   // smooth stands and meadows, not speckle
      const known = R.backForest ? R.backForest[k] : 128;   // the real tree cover (ESA WorldCover / OpenStreetMap)
      const forest = known !== 128 ? Math.min(1, known / 254) * treeline * 1.1 : treeline * (ny > 0.8 ? 1 : ny > 0.7 ? 0.6 : 0.2) * (0.35 + 0.75 * patch);
      if (forest > 0.45) col.lerp(forestB, Math.min(1, forest));
      col.lerp(rockB, Math.min(1, Math.max(0, (0.66 - ny) / 0.15)) * 0.8);
      cols.set([col.r, col.g, col.b], k * 3);
    }
    const idx = new Uint32Array((b.nx - 1) * (b.nz - 1) * 6); let p = 0;
    for (let j = 0; j < b.nz - 1; j++) for (let i = 0; i < b.nx - 1; i++) { const a = j * b.nx + i; idx.set([a, a + b.nx, a + 1, a + 1, a + b.nx, a + b.nx + 1], p); p += 6; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, polygonOffset: true, polygonOffsetFactor: 6, polygonOffsetUnits: 6 }));
    m.receiveShadow = false;
    group.add(m);
  }

  // ---------------------------------------------- forest
  const treeNear = treeGeometry();
  const treeFar = (() => {   // a single snowy cone for trees further than a few hundred metres
    const g = new THREE.ConeGeometry(2.3, 6.4, 6, 1, true); g.translate(0, 3.9, 0);   // open: the base is never seen
    const ng = g.toNonIndexed(); ng.computeVertexNormals();
    const cl = [], dark = new THREE.Color(0x1d3529), sn = new THREE.Color(0xdfe6ee), p = ng.attributes.position;
    for (let i = 0; i < p.count; i++) { const cc = p.getY(i) > 6.5 ? sn : dark; cl.push(cc.r, cc.g, cc.b); }
    ng.setAttribute('color', new THREE.Float32BufferAttribute(cl, 3)); ng.deleteAttribute('uv');
    return ng;
  })();
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
  const TB = 256, tchunks = new Map();
  for (const t of R.trees) {
    const k = Math.floor(t.x / TB) + ',' + Math.floor(t.z / TB);
    if (!tchunks.has(k)) tchunks.set(k, []);
    tchunks.get(k).push(t);
  }
  const forest = [];
  for (const list of tchunks.values()) {
    const mk = geo => { const m = new THREE.InstancedMesh(geo, treeMat, list.length); m.visible = false; return m; };
    const near = mk(treeNear), far = mk(treeFar);
    let cx = 0, cz = 0;
    list.forEach((t, i) => {
      _Q.setFromEuler(_E.set(t.lean, t.rot, t.lean * 0.5));
      _M.compose(_P.set(t.x, R.ground(t.x, t.z) - 0.3, t.z), _Q, _S.set(t.s, t.s * (0.9 + (t.rot % 0.4)), t.s));
      near.setMatrixAt(i, _M); far.setMatrixAt(i, _M);
      cx += t.x; cz += t.z;
    });
    _S.set(1, 1, 1);
    near.computeBoundingSphere(); far.computeBoundingSphere();
    near.castShadow = true; near.receiveShadow = true;
    group.add(near, far);
    forest.push({ near, far, bx: (Math.floor(list[0].x / TB) + 0.5) * TB, bz: (Math.floor(list[0].z / TB) + 0.5) * TB });
  }

  // ---------------------------------------------- lifts
  const lifts = [];
  const liftGroup = new THREE.Group(); group.add(liftGroup);
  for (const L of R.lifts) {
    // supports: bottom terminal, each pylon, top terminal; towers raised wherever the cable would sag below ~5 m
    const sup = [{ p: L.bot, h: 4.6, station: true }];
    for (const k of L.pylons) if (k > 0 && k < L.p.length - 1) sup.push({ p: L.p[k], h: 9 });
    sup.push({ p: L.top, h: 4.6, station: true });
    const sag = (a, b, t) => -Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z) * 0.012 * 4 * t * (1 - t);
    for (let pass = 0; pass < 4; pass++) for (let s = 0; s < sup.length - 1; s++) {
      const a = sup[s], b = sup[s + 1], span = Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z);
      for (let t = 0.1; t < 1; t += 0.1) {
        const x = a.p.x + (b.p.x - a.p.x) * t, z = a.p.z + (b.p.z - a.p.z) * t;
        const cy = a.p.y + a.h + (b.p.y + b.h - a.p.y - a.h) * t + sag(a, b, t), gy = R.ground(x, z);
        if (cy - gy < 5.5 && span > 1) { const need = 5.5 - (cy - gy); if (!a.station) a.h += need; if (!b.station) b.h += need; if (a.station && b.station) a.h += need; }
      }
    }
    for (const s of sup) s.h = Math.min(s.h, 22);
    // cumulative distance along the line, and the cable height at any distance
    let acc = 0; sup.forEach((s, i) => { if (i) acc += Math.hypot(s.p.x - sup[i - 1].p.x, s.p.z - sup[i - 1].p.z); s.d = acc; });
    const length = acc;
    const at = (dist, out) => {
      let i = 0; while (i < sup.length - 2 && sup[i + 1].d < dist) i++;
      const a = sup[i], b = sup[i + 1], t = Math.min(1, Math.max(0, (dist - a.d) / Math.max(1e-3, b.d - a.d)));
      return out.set(a.p.x + (b.p.x - a.p.x) * t, a.p.y + a.h + (b.p.y + b.h - a.p.y - a.h) * t + sag(a, b, t), a.p.z + (b.p.z - a.p.z) * t);
    };
    const yaw = Math.atan2(L.dir.x, L.dir.z), side = new THREE.Vector3(L.dir.z, 0, -L.dir.x);   // side: perpendicular to the line
    // towers and terminals
    for (const s of sup) {
      const m = new THREE.Mesh(s.station ? stationGeometry(4) : towerGeometry(s.h), painted);
      m.position.set(s.p.x, s.p.y - (s.station ? 0.1 : 0.3), s.p.z); m.rotation.y = yaw; m.castShadow = true;
      liftGroup.add(m);
      if (s.station) R.addObstacle({ x: s.p.x, z: s.p.z, r: GAUGE + 1, top: 6, kind: 'Lift tower' });
    }
    // cables
    const cm = new THREE.LineBasicMaterial({ color: 0x2b2f36 });
    for (const sd of [-1, 1]) {
      const pts = [];
      for (let dd = 0; dd <= length; dd += 6) pts.push(at(dd, new THREE.Vector3()).addScaledVector(side, sd * GAUGE));
      pts.push(at(length, new THREE.Vector3()).addScaledVector(side, sd * GAUGE));
      liftGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), cm));
    }
    // chairs: detachable expresses run at 5 m/s with chairs ~35 m apart; fixed-grips at 2.3 m/s, 22 m apart
    // (gondola cabins ~45 m apart; their riders are inside, so none are drawn)
    const gondola = L.kind === 'gondola';
    const gap = gondola ? 45 : L.express ? 35 : 22, speed = L.express ? 5 : 2.3, count = Math.max(2, Math.floor(2 * length / gap));
    const chairs = new THREE.InstancedMesh(gondola ? gondolaGeometry() : chairGeometry(), painted, count);
    const riders = new THREE.InstancedMesh(riderGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), count * 2);
    chairs.frustumCulled = false; riders.frustumCulled = false; chairs.castShadow = true;
    let seed = L.name.length * 77 + 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const on = [], jackets = [0xc8432b, 0x2f6fb5, 0x2a8a6a, 0xe0b341, 0x6b3fa0, 0x1d2433, 0xe6e1d6, 0xd0602a, 0x3aa0c8];
    for (let i = 0; i < count * 2; i++) { on.push(!gondola && rnd() < 0.45); riders.setColorAt(i, new THREE.Color(jackets[Math.floor(rnd() * jackets.length)])); }
    liftGroup.add(chairs, riders);
    lifts.push({ L, gauge: GAUGE, hang: HANG, towers: sup.filter(s => !s.station).map(s => s.d), length, at, yaw, side, chairs, riders, on, gap, speed, count, t: rnd() * 100, mid: L.bot.clone().lerp(L.top, 0.5) });
  }
  const qUp = new THREE.Quaternion(), qDown = new THREE.Quaternion(), cp = new THREE.Vector3();
  function updateLifts(dt, cam) {
    for (const l of lifts) {
      l.t += dt * l.speed;
      if (cam.distanceTo(l.mid) > l.length / 2 + 1500) continue;   // too far to see the chairs move
      qUp.setFromAxisAngle(UP, l.yaw + Math.PI); qDown.setFromAxisAngle(UP, l.yaw);
      for (let i = 0; i < l.count; i++) {
        const s = (i * l.gap + l.t) % (2 * l.length), up = s < l.length, dist = up ? s : 2 * l.length - s;
        l.at(dist, cp).addScaledVector(l.side, up ? -GAUGE : GAUGE);
        const q = up ? qDown : qUp;   // the chair geometry faces +z; uphill chairs face up the line
        _M.compose(cp, q, _S); l.chairs.setMatrixAt(i, _M);
        for (let k = 0; k < 2; k++) {
          const o = (k ? 0.5 : -0.5);
          _P.copy(cp).addScaledVector(l.side, o);
          _M.compose(_P, q, up && l.on[i * 2 + k] ? _S : _Z); l.riders.setMatrixAt(i * 2 + k, _M);
        }
      }
      l.chairs.instanceMatrix.needsUpdate = true; l.riders.instanceMatrix.needsUpdate = true;
    }
  }

  // ---------------------------------------------- trail signs: one at the top of every named trail
  const signs = [];
  {
    const byName = new Map();
    for (const P of R.meta.pistes) if (P.name) { if (!byName.has(P.name)) byName.set(P.name, []); byName.get(P.name).push(P); }
    const COLS = 8, ROWS = 24, CW = 256, CHh = 85, cv = document.createElement('canvas'); cv.width = COLS * CW; cv.height = ROWS * CHh;
    const atlas = new THREE.CanvasTexture(cv); atlas.colorSpace = THREE.SRGBColorSpace; atlas.anisotropy = 4;
    for (const [name, list] of byName) {
      if (signs.length >= COLS * ROWS) break;
      // the highest end of any piece of this trail is where you'd meet the sign
      let best = null;
      for (const P of list) for (const [k, nb] of [[0, 1], [P.p.length - 1, P.p.length - 2]]) {
        const [x, z] = P.p[k], y = R.ground(x, z);
        if (!best || y > best.y) best = { x, z, y, nx: P.p[nb][0], nz: P.p[nb][1], P };
      }
      const dx = best.nx - best.x, dz = best.nz - best.z, dl = Math.hypot(dx, dz) || 1;
      const half = best.P.area ? 6 : ({ 1: 17, 2: 19, 3: 15, 4: 12, 5: 9 }[best.P.d] || 15);
      const sx = best.x + (-dz / dl) * (half + 2), sz = best.z + (dx / dl) * (half + 2);
      if (!R.inside(sx, sz, 10)) continue;
      signs.push({ name, d: best.P.d, x: sx, z: sz, yaw: Math.atan2(-dx / dl, -dz / dl), cell: signs.length });
    }
    // and a bigger board beside every lift's loading area, facing skiers arriving from up the hill
    for (const L of R.lifts) {
      if (signs.length >= COLS * ROWS) break;
      const sd = new THREE.Vector3(-L.dir.z, 0, L.dir.x), x = L.bot.x + L.dir.x * 6 + sd.x * 10, z = L.bot.z + L.dir.z * 6 + sd.z * 10;   // the side away from the liftie hut
      signs.push({ name: L.name, lift: true, x, z, yaw: Math.atan2(L.dir.x, L.dir.z), cell: signs.length, w: 3.0 });
    }
    const paint = () => {
      const g = cv.getContext('2d');
      for (const sg of signs) {
        const x0 = (sg.cell % COLS) * CW, y0 = Math.floor(sg.cell / COLS) * CHh;
        if (sg.lift) {   // lift boards: navy, the name big, a chair pictogram
          g.fillStyle = '#1f2c45'; g.fillRect(x0, y0, CW, CHh);
          g.fillStyle = '#d9971f'; g.fillRect(x0, y0 + CHh - 7, CW, 7);
          g.strokeStyle = '#efe4cc'; g.lineWidth = 4; g.beginPath();
          g.moveTo(x0 + 12, y0 + 16); g.lineTo(x0 + 56, y0 + 10); g.moveTo(x0 + 34, y0 + 13); g.lineTo(x0 + 34, y0 + 40);
          g.moveTo(x0 + 20, y0 + 40); g.lineTo(x0 + 48, y0 + 40); g.lineTo(x0 + 48, y0 + 56); g.moveTo(x0 + 20, y0 + 40); g.lineTo(x0 + 20, y0 + 28); g.stroke();
          g.fillStyle = '#efe4cc'; g.textBaseline = 'middle';
          const nm = sg.name.toUpperCase(); let size = 38; g.font = `900 ${size}px ${FONT}`;
          while (g.measureText(nm).width > CW - 80 && size > 16) { size -= 2; g.font = `900 ${size}px ${FONT}`; }
          g.fillText(nm, x0 + 68, y0 + CHh / 2);
          continue;
        }
        g.fillStyle = '#efe4cc'; g.fillRect(x0, y0, CW, CHh);
        g.fillStyle = '#1f2c45'; g.fillRect(x0, y0, CW, 6); g.fillRect(x0, y0 + CHh - 6, CW, 6);
        // the standard North American difficulty symbols
        const cx = x0 + 34, cy = y0 + CHh / 2;
        if (sg.d === 1) { g.fillStyle = '#2f9a55'; g.beginPath(); g.arc(cx, cy, 20, 0, 7); g.fill(); }
        else if (sg.d === 2) { g.fillStyle = '#2f5fa8'; g.fillRect(cx - 19, cy - 19, 38, 38); }
        else { g.fillStyle = '#111'; const n = sg.d >= 4 ? 2 : 1, r = n === 2 ? 13 : 19;
          for (let k = 0; k < n; k++) { const ox = cx + (n === 2 ? (k ? 13 : -13) : 0); g.beginPath(); g.moveTo(ox, cy - r - 4); g.lineTo(ox + r, cy); g.lineTo(ox, cy + r + 4); g.lineTo(ox - r, cy); g.fill(); } }
        g.fillStyle = '#1f2c45'; g.textBaseline = 'middle';
        let size = 40; g.font = `900 ${size}px ${FONT}`;
        while (g.measureText(sg.name.toUpperCase()).width > CW - 80 && size > 18) { size -= 2; g.font = `900 ${size}px ${FONT}`; }
        g.fillText(sg.name.toUpperCase(), x0 + 66, cy + 2);
        if (sg.d === 5) { g.fillStyle = '#b4442a'; g.font = `700 14px ${FONT}`; g.fillText('EXTREME TERRAIN', x0 + 66, y0 + CHh - 16); }
      }
      atlas.needsUpdate = true;
    };
    paint(); if (document.fonts) document.fonts.ready.then(paint);
    const boards = [], posts = [];
    for (const sg of signs) {
      const gy = R.ground(sg.x, sg.z), W = sg.w || 1.8, Hh = W / 3, POST = sg.lift ? 1.8 : 1.5;
      const b = new THREE.PlaneGeometry(W, Hh);
      const u0 = (sg.cell % COLS) / COLS, v1 = 1 - Math.floor(sg.cell / COLS) / ROWS, du = 1 / COLS, dv = 1 / ROWS, uv = b.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * du, v1 - dv + uv.getY(i) * dv);
      b.translate(0, POST + Hh / 2, 0); b.rotateY(sg.yaw); b.translate(sg.x, gy, sg.z); boards.push(b);
      const back = new THREE.BoxGeometry(W + 0.08, Hh + 0.08, 0.05); back.translate(0, POST + Hh / 2, -0.04); back.rotateY(sg.yaw); back.translate(sg.x, gy, sg.z); posts.push(tint(back, 0x5c4030));
      for (const o of [-W / 2 + 0.15, W / 2 - 0.15]) { const p = new THREE.CylinderGeometry(0.05, 0.05, POST + Hh, 5); p.translate(o, (POST + Hh) / 2 - 0.2, -0.08); p.rotateY(sg.yaw); p.translate(sg.x, gy, sg.z); posts.push(tint(p, 0x5c4030)); }
      R.addObstacle({ x: sg.x, z: sg.z, r: 0.9, top: 2, kind: 'Sign' });
    }
    if (signs.length) {
      const bm = new THREE.Mesh(mergeGeometries(boards), new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.8 }));
      const pm = new THREE.Mesh(mergeGeometries(posts), painted);
      bm.castShadow = pm.castShadow = true;
      group.add(bm, pm);
    }
  }

  let treeNearD = 180, treeFarD = 2000;
  function lowDetail() { treeNearD = 110; treeFarD = 1100; }   // for slow devices: the forest stops sooner
  // ---------------------------------------------- moguls: a fine (0.5 m) mesh of the bumps around you, rebuilt
  // as you move; drawn only over the bumps, just above the terrain (which runs flat underneath)
  const BS = 0.5, BH = 48, bn = Math.round(2 * BH / BS) + 1;
  const bgeo = new THREE.BufferGeometry();
  const battr = (name, size) => { const a = new THREE.BufferAttribute(new Float32Array(bn * bn * size), size); a.setUsage(THREE.DynamicDrawUsage); bgeo.setAttribute(name, a); return a; };
  const bP = battr('position', 3), bN = battr('normal', 3), bC = battr('color', 3), bU = battr('uv', 2), bPi = battr('piste', 2); battr('canopy', 1);
  const bIdx = new THREE.BufferAttribute(new Uint32Array((bn - 1) * (bn - 1) * 6), 1); bIdx.setUsage(THREE.DynamicDrawUsage); bgeo.setIndex(bIdx);
  const bmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, bumpMap: tex, bumpScale: 0.6, map: tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  snowShader(bmat);
  const bmesh = new THREE.Mesh(bgeo, bmat); bmesh.receiveShadow = true; bmesh.frustumCulled = false; bmesh.visible = false;
  group.add(bmesh);
  let bcx = 1e9, bcz = 1e9;
  const bamp = new Float32Array(bn * bn);
  function updateBumps(cam) {
    if (!R.bumps || Math.hypot(cam.x - bcx, cam.z - bcz) < 10) return;
    bcx = Math.round(cam.x / BS) * BS; bcz = Math.round(cam.z / BS) * BS;
    let any = false;
    for (let j = 0; j < bn; j++) for (let i = 0; i < bn; i++) {
      const k = j * bn + i, x = bcx - BH + i * BS, z = bcz - BH + j * BS;
      const m = R.bumpAt(x, z), y = R.ground(x, z) + (m ? m[0] : 0);
      bamp[k] = m ? 1 : 0; if (m) any = true;
      bP.setXYZ(k, x, y, z);
      // the terrain's own slope over 3 m plus the bump's
      const e = 3, gx = (R.ground(x + e, z) - R.ground(x - e, z)) / (2 * e) + (m ? m[1] : 0), gz = (R.ground(x, z + e) - R.ground(x, z - e)) / (2 * e) + (m ? m[2] : 0);
      const inv = 1 / Math.hypot(gx, 1, gz); bN.setXYZ(k, -gx * inv, inv, -gz * inv);
      const g = R.sample(R.groom, x, z), sh = m ? 1 - 0.06 * (1 - Math.min(1, m[0] / 0.6)) : 1;   // scraped troughs a touch greyer
      col.copy(softC).lerp(groomC, g).multiplyScalar(sh); bC.setXYZ(k, col.r, col.g, col.b);
      bU.setXY(k, x / 6, z / 6); bPi.setXY(k, 0, x);
    }
    let p = 0;
    if (any) for (let j = 0; j < bn - 1; j++) for (let i = 0; i < bn - 1; i++) {
      const a = j * bn + i;
      if (!(bamp[a] || bamp[a + 1] || bamp[a + bn] || bamp[a + bn + 1])) continue;
      bIdx.array[p++] = a; bIdx.array[p++] = a + bn; bIdx.array[p++] = a + 1;
      bIdx.array[p++] = a + 1; bIdx.array[p++] = a + bn; bIdx.array[p++] = a + bn + 1;
    }
    bgeo.setDrawRange(0, p); bmesh.visible = p > 0;
    for (const a of [bP, bN, bC, bU, bPi]) a.needsUpdate = true;
    bIdx.needsUpdate = true;
  }
  function update(dt, cam) {
    updateBumps(cam);
    // distance from the camera to the nearest edge of a chunk, so things right beside you are never the coarse version
    const edge = (cx, cz, half) => Math.hypot(Math.max(0, Math.abs(cam.x - cx) - half), Math.max(0, Math.abs(cam.z - cz) - half));
    for (const ch of chunks) {
      const far = edge(ch.cx, ch.cz, CH * c / 2) > LOD_DIST - 128;
      ch.near.visible = !far; ch.far.visible = far;
    }
    for (const f of forest) {
      const dd = edge(f.bx, f.bz, TB / 2);
      f.near.visible = dd < treeNearD; f.far.visible = dd >= treeNearD && dd < treeFarD;
    }
    updateLifts(dt, cam);
  }
  // ---------------------------------------------- the base village: OSM building footprints, snow on the roofs
  {
    const pos = [], col = [], win = [];   // win: position on a wall (along, up, wall height) for the window pattern; -1 = not a wall
    const WALL = [0x6e4a30, 0x8a6a4a, 0x5a4330, 0xa08868, 0x66735f, 0x8a3e30, 0x4b5a6b, 0xb9a47f, 0x7d6b5a];
    const SNOW = new THREE.Color(0xe9edf2), c = new THREE.Color();
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3(), T = new THREE.Vector3();
    const NOW = [-1, -1, 0];
    const tri = (a, b, cc, hint, colr, wa = NOW, wb = NOW, wc = NOW) => {   // add a triangle, wound so it faces along hint
      A.fromArray(a); B.fromArray(b); C.fromArray(cc);
      N.subVectors(B, A).cross(T.subVectors(C, A));
      if (N.dot(hint) < 0) { let t = b; b = cc; cc = t; t = wb; wb = wc; wc = t; }
      pos.push(...a, ...b, ...cc); win.push(...wa, ...wb, ...wc); for (let k = 0; k < 3; k++) col.push(colr.r, colr.g, colr.b);
    };
    const quad = (a, b, cc, d, hint, colr) => { tri(a, b, cc, hint, colr); tri(a, cc, d, hint, colr); };
    const wall = (a, b, base, top, hint, colr) => {   // a wall from a to b (x,z), with window coordinates
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), h = top - base;
      const A0 = [a[0], base, a[1]], B0 = [b[0], base, b[1]], B1 = [b[0], top, b[1]], A1 = [a[0], top, a[1]];
      tri(A0, B0, B1, hint, colr, [0, 0, h], [len, 0, h], [len, h, h]);
      tri(A0, B1, A1, hint, colr, [0, 0, h], [len, h, h], [0, h, h]);
    };
    const H = new THREE.Vector3(), UPV = new THREE.Vector3(0, 1, 0);
    let n = 0;
    for (const b of R.buildings) {
      let gmin = 1e9, gmax = -1e9;
      for (const q of b.p) { const g = R.ground(q.x, q.z); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); }
      const base = gmin - 1.5, top = gmin + (gmax - gmin) * 0.35 + b.h;   // set into the slope: the downhill side shows a storey more
      c.setHex(WALL[(((n++ * 7 + Math.round(b.x0)) % WALL.length) + WALL.length) % WALL.length]);
      if (b.r) {   // a pitched roof along the long side, eaves overhanging, the gable ends filled in
        const [cx, cz, w, l, a] = b.r, long = w >= l;
        const e = long ? [Math.cos(a), Math.sin(a)] : [-Math.sin(a), Math.cos(a)], f = [-e[1], e[0]];
        const L = Math.max(w, l) / 2, S = Math.min(w, l) / 2, ridge = top + Math.min(S * 0.62, 7), o = 0.7;
        const P = (se, sf, y, ex = 0, fx = 0) => [cx + e[0] * se * (L + ex) + f[0] * sf * (S + fx), y, cz + e[1] * se * (L + ex) + f[1] * sf * (S + fx)];
        for (const [se, sf, hx, hz] of [[1, 0, e[0], e[1]], [-1, 0, -e[0], -e[1]], [0, 1, f[0], f[1]], [0, -1, -f[0], -f[1]]]) {
          H.set(hx, 0, hz);
          const p1 = se ? P(se, -1, 0) : P(-1, sf, 0), p2 = se ? P(se, 1, 0) : P(1, sf, 0);
          wall([p1[0], p1[2]], [p2[0], p2[2]], base, top, H, c);
          if (se) tri([p1[0], top, p1[2]], [p2[0], top, p2[2]], P(se, 0, ridge), H, c);   // gable end
        }
        for (const sf of [1, -1]) {   // the two roof planes, overhanging the walls
          H.set(f[0] * sf, 1.6, f[1] * sf);
          quad(P(-1, sf, top - o * 0.6, o, o), P(1, sf, top - o * 0.6, o, o), P(1, 0, ridge, o), P(-1, 0, ridge, o), H, SNOW);
          H.set(-f[0] * sf, -1, -f[1] * sf);   // underside of the eaves, dark
          quad(P(-1, sf, top - o * 0.6 - 0.05, o, o), P(1, sf, top - o * 0.6 - 0.05, o, o), P(1, 0, ridge - 0.05, o), P(-1, 0, ridge - 0.05, o), H, c.clone().multiplyScalar(0.5));
        }
      } else {     // any other shape: straight walls and a flat, snow-covered roof
        const p = b.p; let ar = 0;
        for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; ar += q.x * r.z - r.x * q.z; }
        const sg = ar > 0 ? 1 : -1;
        for (let i = 0; i < p.length; i++) {
          const q = p[i], r = p[(i + 1) % p.length], dx = r.x - q.x, dz = r.z - q.z;
          H.set(dz * sg, 0, -dx * sg);
          wall([q.x, q.z], [r.x, r.z], base, top, H, c);
        }
        const shape = p.map(q => new THREE.Vector2(q.x, q.z));
        for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(shape, [])) tri([p[i].x, top + 0.3, p[i].z], [p[j].x, top + 0.3, p[j].z], [p[k].x, top + 0.3, p[k].z], UPV, SNOW);
        for (let i = 0; i < p.length; i++) {   // the snow's edge on the roof
          const q = p[i], r = p[(i + 1) % p.length], dx = r.x - q.x, dz = r.z - q.z;
          H.set(dz * sg, 0, -dx * sg);
          quad([q.x, top, q.z], [r.x, top, r.z], [r.x, top + 0.3, r.z], [q.x, top + 0.3, q.z], H, SNOW);
        }
      }
    }
    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('win', new THREE.Float32BufferAttribute(win, 3));
      g.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
      mat.onBeforeCompile = (sh) => {   // windows: a grid of dark glass, one per storey, kept off the corners and eaves
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 win; varying vec3 vWin;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWin = win;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWin;')
          .replace('#include <color_fragment>', `#include <color_fragment>
            float wnd = 0.0;
            if (vWin.x >= 0.0) {
              vec2 g = vec2(fract(vWin.x / 4.0), fract((vWin.y - 1.5) / 3.0));
              wnd = step(0.3, g.x) * step(g.x, 0.7) * step(0.32, g.y) * step(g.y, 0.8) * step(2.4, vWin.y) * step(vWin.y, vWin.z - 0.9);
              float trim = (step(0.26, g.x) * step(g.x, 0.74) * step(0.28, g.y) * step(g.y, 0.84) * step(2.4, vWin.y) * step(vWin.y, vWin.z - 0.9)) - wnd;
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.84, 0.78), trim);
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.07, 0.10), wnd);
            }`)
          .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.12, wnd);');
      };
      const m = new THREE.Mesh(g, mat);
      m.castShadow = true; m.receiveShadow = true;
      scene.add(m);
    }
  }

  return { update, lifts, signs, lowDetail };
}

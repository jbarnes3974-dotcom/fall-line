// Crested Butte: the real mountain. Loads the heights, trail raster, forest raster and the lift and trail
// lines built by tools/build_cb.py, and answers the same questions the practice hill does: how high is
// the snow here, which way is downhill, is this groomed, is there a tree. No meshes here (see cbscene.js),
// so world.js can load it before anything else without a module cycle.
import * as THREE from 'three';

const TG = 8;   // collision grid cell, metres

export async function loadCB(onProgress, id = 'cb') {
  const base = new URL('../data/', import.meta.url);
  const meta = await fetch(new URL(id + '.json', base)).then(r => r.json());
  const res = await fetch(new URL(id + '-rasters.json', base));
  // stream the download so the loading bar moves, then inflate the zlib data
  const total = +res.headers.get('content-length') || 0, reader = res.body.getReader(), chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; if (total && onProgress) onProgress(got / total); }
  const text = new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
  const { zlib } = JSON.parse(text);
  const bytes = Uint8Array.from(atob(zlib), ch => ch.charCodeAt(0));
  const buf = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  return new Resort(meta, buf.buffer);
}

const MW = 2 * Math.PI / (4.5 * Math.SQRT2);
function mogul(x, z) {   // 0..1
  const wx = x + 1.6 * Math.sin(z * 0.043 + Math.sin(x * 0.031)), wz = z + 1.6 * Math.sin(x * 0.047 + Math.sin(z * 0.029));
  const a = (wx + wz) * MW, b = (wx - wz) * MW;
  const vary = 0.78 + 0.22 * Math.sin(x * 0.21 + z * 0.13) * Math.sin(z * 0.17 - x * 0.07);
  return (0.5 + 0.5 * Math.cos(a)) * (0.5 + 0.5 * Math.cos(b)) * vary;
}

class Resort {
  constructor(meta, buf) {
    this.meta = meta;
    const d = this.d = meta.detail, n = d.nx * d.nz;
    const hq = new Uint16Array(buf, meta.offsets.height, n);
    this.H = new Float32Array(n); for (let i = 0; i < n; i++) this.H[i] = hq[i] / 10;   // metres above the lowest point (d.hmin)
    const pr = new Uint8Array(buf, meta.offsets.piste, n * 2);
    this.groom = new Float32Array(n); this.diff = new Uint8Array(n);
    for (let i = 0; i < n; i++) { this.groom[i] = pr[i * 2] / 255; this.diff[i] = pr[i * 2 + 1]; }
    this.forest = new Uint8Array(buf, meta.offsets.forest, n);
    this.bumps = meta.offsets.bumps != null ? new Uint8Array(buf, meta.offsets.bumps, n) : null;   // mogul amplitude
    const b = this.b = meta.back, bq = new Uint16Array(buf, meta.offsets.back, b.nx * b.nz);
    this.backForest = meta.offsets.backForest != null ? new Uint8Array(buf, meta.offsets.backForest, b.nx * b.nz) : null;
    this.B = new Float32Array(b.nx * b.nz); for (let i = 0; i < this.B.length; i++) this.B[i] = bq[i] / 10 + b.bmin - d.hmin;
    this.x0 = d.x0; this.z0 = d.z0; this.x1 = d.x0 + (d.nx - 1) * d.cell; this.z1 = d.z0 + (d.nz - 1) * d.cell;
    this.grid = new Map();
    this.prepLifts(); this.prepBuildings(); this.placeTrees(); this.prepTrails(); this.prepRoutes();
  }

  // ------------------------------------------------ terrain
  // exactly the triangles the mesh draws (each 8 m cell split from its +x corner to its +z corner),
  // so skis sit on the drawn snow, not a smoothed version of it
  ground(x, z) {
    const d = this.d, c = d.cell;
    const fx = Math.min(Math.max((x - d.x0) / c, 0), d.nx - 1.001), fz = Math.min(Math.max((z - d.z0) / c, 0), d.nz - 1.001);
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * d.nx + i, H = this.H;
    if (u + v <= 1) return H[k] + (H[k + 1] - H[k]) * u + (H[k + d.nx] - H[k]) * v;
    const hd = H[k + d.nx + 1];
    return hd + (H[k + d.nx] - hd) * (1 - u) + (H[k + 1] - hd) * (1 - v);
  }
  // the slope used for steering and lean is averaged over a few metres, so it doesn't jump at triangle edges
  normal(x, z, out) {
    const e = 3;
    const gx = (this.ground(x + e, z) - this.ground(x - e, z)) / (2 * e), gz = (this.ground(x, z + e) - this.ground(x, z - e)) / (2 * e);
    return out.set(-gx, 1, -gz).normalize();
  }
  backHeight(x, z) {   // the wide, coarse terrain around the resort (scenery only)
    const b = this.b, fx = Math.min(Math.max((x - b.x0) / b.cell, 0), b.nx - 1.001), fz = Math.min(Math.max((z - b.z0) / b.cell, 0), b.nz - 1.001);
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * b.nx + i, B = this.B;
    return (B[k] * (1 - u) + B[k + 1] * u) * (1 - v) + (B[k + b.nx] * (1 - u) + B[k + b.nx + 1] * u) * v;
  }
  sample(arr, x, z) {   // bilinear lookup in any detail-grid raster
    const d = this.d, fx = Math.min(Math.max((x - d.x0) / d.cell, 0), d.nx - 1.001), fz = Math.min(Math.max((z - d.z0) / d.cell, 0), d.nz - 1.001);
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * d.nx + i;
    return (arr[k] * (1 - u) + arr[k + 1] * u) * (1 - v) + (arr[k + d.nx] * (1 - u) + arr[k + d.nx + 1] * u) * v;
  }
  // groomed trails are firm; everything else is ungroomed snow that slows and sinks you (less than the
  // bottomless powder off the practice hill, because in-bounds snow is skied in)
  // (a bump run is skied-in snow: firm, barely any sink)
  powderAt(x, z) { return (1 - this.sample(this.groom, x, z)) * 0.75 * (this.bumps ? 1 - 0.75 * this.sample(this.bumps, x, z) / 255 : 1); }
  // moguls on bump runs and ungroomed steeps: staggered bumps ~4.5 m apart and up to ~0.9 m tall, the lattice
  // gently warped so the lines wander like real ones. [height, dh/dx, dh/dz], or null where there are none.
  bumpAt(x, z) {
    if (!this.bumps) return null;
    const amp = this.sample(this.bumps, x, z) / 255;
    if (amp < 0.01) return null;
    const A = 0.9 * amp, e = 0.12;
    return [A * mogul(x, z), A * (mogul(x + e, z) - mogul(x - e, z)) / (2 * e), A * (mogul(x, z + e) - mogul(x, z - e)) / (2 * e)];
  }
  inside(x, z, m = 0) { return x > this.x0 + m && x < this.x1 - m && z > this.z0 + m && z < this.z1 - m; }

  // ------------------------------------------------ lifts
  prepLifts() {
    this.lifts = [];
    for (const L of this.meta.lifts) {
      if (L.kind !== 'chair_lift' && L.kind !== 'gondola') continue;
      let p = L.p.map(([x, z]) => new THREE.Vector3(x, this.ground(x, z), z));
      let pyl = L.pylons.slice();
      if (p[0].y > p[p.length - 1].y) { p = p.reverse(); pyl = pyl.map(k => L.p.length - 1 - k).reverse(); }   // bottom first
      const bot = p[0], top = p[p.length - 1];
      const dir = new THREE.Vector3().subVectors(top, bot).setY(0).normalize();
      const express = /express/i.test(L.name) || L.kind === 'gondola';
      this.lifts.push({ name: L.name.replace(/ Lift$/, ''), kind: L.kind, p, pylons: pyl, bot, top, dir, express, rise: top.y - bot.y });
      for (const k of pyl) this.addObstacle({ x: p[k].x, z: p[k].z, r: 0.6, top: 12, kind: 'Lift tower' });
    }
  }
  liftDist(x, z) {
    let best = 1e9;
    for (const L of this.lifts) for (let i = 0; i < L.p.length - 1; i++) {
      const a = L.p[i], b = L.p[i + 1], vx = b.x - a.x, vz = b.z - a.z, l2 = vx * vx + vz * vz || 1;
      const t = Math.min(1, Math.max(0, ((x - a.x) * vx + (z - a.z) * vz) / l2));
      best = Math.min(best, Math.hypot(x - a.x - vx * t, z - a.z - vz * t));
    }
    return best;
  }
  // where you appear after riding a lift: a little past the top terminal, facing downhill
  spawn(L) {
    // start on the nearest groomed trail just below the top terminal, where people actually push off
    const rt = this.routeTarget(L.top.x + L.dir.x * 10, L.top.z + L.dir.z * 10, 12);
    if (rt && rt.dist < 110 && !this.treeHit(rt.x, rt.z, 2.5) && this.inside(rt.x, rt.z, 60)) return { x: rt.x, z: rt.z };
    // otherwise step off to the side of the terminal, onto whichever side falls away, clear of trees
    const sx = L.dir.z, sz = -L.dir.x;
    let best = null;
    for (const side of [-1, 1]) for (const r of [16, 24, 32]) for (const f of [6, 14, 0]) {
      const x = L.top.x + L.dir.x * f + sx * side * r, z = L.top.z + L.dir.z * f + sz * side * r;
      if (!this.inside(x, z, 60) || this.treeHit(x, z, 3)) continue;
      // prefer a spot with room to ski: lower ground 20 m further out
      const fall = this.ground(x, z) - this.ground(x + sx * side * 20, z + sz * side * 20);
      if (!best || fall > best.fall) best = { x, z, fall };
    }
    return best || { x: L.top.x + L.dir.x * 18, z: L.top.z + L.dir.z * 18 };
  }

  // ------------------------------------------------ buildings: the base village, from OSM footprints
  prepBuildings() {
    this.buildings = (this.meta.buildings || []).map(b => {
      const p = b.p.map(([x, z]) => ({ x, z }));
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (const q of p) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); z0 = Math.min(z0, q.z); z1 = Math.max(z1, q.z); }
      return { ...b, p, x0, x1, z0, z1 };
    });
    this.bgrid = new Map(); const G = 64;
    for (const b of this.buildings) {
      for (let gx = Math.floor(b.x0 / G); gx <= Math.floor(b.x1 / G); gx++) for (let gz = Math.floor(b.z0 / G); gz <= Math.floor(b.z1 / G); gz++) {
        const k = gx + ',' + gz; if (!this.bgrid.has(k)) this.bgrid.set(k, []); this.bgrid.get(k).push(b);
      }
      // solid: a lattice of round obstacles fills the footprint
      const top = b.h + 2;
      for (let x = b.x0 + 1.2; x <= b.x1 - 1.2 + 0.01; x += 2.6) for (let z = b.z0 + 1.2; z <= b.z1 - 1.2 + 0.01; z += 2.6)
        if (this.inPoly(b.p, x, z)) this.addObstacle({ x, z, r: 1.9, top: top + (this.ground(x, z) - this.ground(b.p[0].x, b.p[0].z)), kind: 'Building' });
    }
  }
  inPoly(p, x, z) {
    let c = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if ((p[i].z > z) !== (p[j].z > z) && x < (p[j].x - p[i].x) * (z - p[i].z) / (p[j].z - p[i].z) + p[i].x) c = !c;
    return c;
  }
  nearBuilding(x, z, m = 3) {
    const list = this.bgrid.get(Math.floor(x / 64) + ',' + Math.floor(z / 64));
    if (list) for (const b of list) if (x > b.x0 - m && x < b.x1 + m && z > b.z0 - m && z < b.z1 + m) return true;
    return false;
  }
  // ------------------------------------------------ trees: from the real forest outlines
  placeTrees() {
    const d = this.d, c = d.cell; let seed = 12345;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    this.trees = [];
    const nearLift = (x, z) => { for (const L of this.lifts) { if (this.segDist(L.p, x, z) < 11) return true; } return false; };
    for (let j = 1; j < d.nz - 1; j++) for (let i = 1; i < d.nx - 1; i++) {
      const f = this.forest[j * d.nx + i] / 255;
      if (f <= 0 || rnd() > f * 0.5) continue;
      const x = d.x0 + (i + rnd() - 0.5) * c, z = d.z0 + (j + rnd() - 0.5) * c;
      if (this.sample(this.groom, x, z) > 0.08 || nearLift(x, z) || this.nearBuilding(x, z)) continue;
      const s = 1.1 + rnd() * 1.3;   // real spruce and fir here stand 10-25 m
      const t = { x, z, s, r: 0.5 * s, rot: rnd() * 6.28, lean: (rnd() - 0.5) * 0.08, top: 7 * s, kind: 'Tree' };
      this.trees.push(t); this.addObstacle(t);
    }
  }
  segDist(p, x, z) {
    let best = 1e9;
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1], vx = b.x - a.x, vz = b.z - a.z, l2 = vx * vx + vz * vz || 1;
      const t = Math.min(1, Math.max(0, ((x - a.x) * vx + (z - a.z) * vz) / l2));
      best = Math.min(best, Math.hypot(x - a.x - vx * t, z - a.z - vz * t));
    }
    return best;
  }
  addObstacle(o) {
    const key = Math.floor(o.x / TG) + ',' + Math.floor(o.z / TG);
    if (!this.grid.has(key)) this.grid.set(key, []);
    this.grid.get(key).push(o);
  }
  treeHit(x, z, rad = 0.35) {
    const gx = Math.floor(x / TG), gz = Math.floor(z / TG);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const list = this.grid.get((gx + a) + ',' + (gz + b));
      if (list) for (const t of list) if (Math.hypot(t.x - x, t.z - z) < t.r + rad) return t;
    }
    return null;
  }

  // ------------------------------------------------ trail names
  prepTrails() {
    this.tgrid = new Map(); const G = 64;
    for (const P of this.meta.pistes) {
      if (!P.name) continue;
      for (let i = 0; i < P.p.length - 1; i++) {
        const [ax, az] = P.p[i], [bx, bz] = P.p[i + 1];
        const seg = { ax, az, bx, bz, P };
        for (let gx = Math.floor((Math.min(ax, bx) - 30) / G); gx <= Math.floor((Math.max(ax, bx) + 30) / G); gx++)
          for (let gz = Math.floor((Math.min(az, bz) - 30) / G); gz <= Math.floor((Math.max(az, bz) + 30) / G); gz++) {
            const k = gx + ',' + gz; if (!this.tgrid.has(k)) this.tgrid.set(k, []); this.tgrid.get(k).push(seg);
          }
      }
    }
  }
  // groomed trail centre lines, for the other skiers to follow down the mountain
  prepRoutes() {
    this.rgrid = new Map(); const G = 64;
    this.routes = this.meta.pistes.filter(P => P.groomed && !P.area && P.p.length > 1).map(P => {
      const pts = P.p.map(([x, z]) => ({ x, z, y: this.ground(x, z) }));
      if (pts[0].y < pts[pts.length - 1].y) pts.reverse();   // top first
      return { pts, d: P.d };
    });
    this.routes.forEach((R, ri) => R.pts.forEach((a, i) => {
      if (i === R.pts.length - 1) return;
      const b = R.pts[i + 1];
      for (let gx = Math.floor(Math.min(a.x, b.x) / G); gx <= Math.floor(Math.max(a.x, b.x) / G); gx++)
        for (let gz = Math.floor(Math.min(a.z, b.z) / G); gz <= Math.floor(Math.max(a.z, b.z) / G); gz++) {
          const k = gx + ',' + gz; if (!this.rgrid.has(k)) this.rgrid.set(k, []); this.rgrid.get(k).push([ri, i]);
        }
    }));
  }
  // a point `ahead` metres further down the nearest groomed trail (within ~130 m), or null
  routeTarget(x, z, ahead = 25, maxDiff = 5) {
    let best = null, bd = 1e9; const G = 64, gx = Math.floor(x / G), gz = Math.floor(z / G);
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {
      const list = this.rgrid.get((gx + a) + ',' + (gz + b)); if (!list) continue;
      for (const [ri, i] of list) {
        const R = this.routes[ri]; if (R.d > maxDiff) continue;
        const p = R.pts[i], q = R.pts[i + 1], vx = q.x - p.x, vz = q.z - p.z, l2 = vx * vx + vz * vz || 1;
        const t = Math.min(1, Math.max(0, ((x - p.x) * vx + (z - p.z) * vz) / l2));
        const dd = Math.hypot(x - p.x - vx * t, z - p.z - vz * t);
        if (dd < bd) { bd = dd; best = { ri, i, t }; }
      }
    }
    if (!best || bd > 130) return null;
    const pts = this.routes[best.ri].pts; let i = best.i, t = best.t, left = ahead;
    let cx = pts[i].x + (pts[i + 1].x - pts[i].x) * t, cz = pts[i].z + (pts[i + 1].z - pts[i].z) * t;
    while (left > 0) {
      const nx = pts[i + 1].x, nz = pts[i + 1].z, seg = Math.hypot(nx - cx, nz - cz);
      if (seg >= left) { cx += (nx - cx) * left / seg; cz += (nz - cz) * left / seg; break; }
      left -= seg; cx = nx; cz = nz; i++;
      if (i >= pts.length - 1) break;
    }
    return { x: cx, z: cz, dist: bd };
  }

  // the named trail you're on (nearest centre line within ~its half width), or null
  trailAt(x, z) {
    const list = this.tgrid.get(Math.floor(x / 64) + ',' + Math.floor(z / 64));
    if (!list) return null;
    let best = null, bd = 1e9;
    for (const s of list) {
      const vx = s.bx - s.ax, vz = s.bz - s.az, l2 = vx * vx + vz * vz || 1;
      const t = Math.min(1, Math.max(0, ((x - s.ax) * vx + (z - s.az) * vz) / l2));
      const dd = Math.hypot(x - s.ax - vx * t, z - s.az - vz * t);
      if (dd < bd) { bd = dd; best = s.P; }
    }
    return bd < (best.area ? 60 : 24) ? best : null;
  }
}

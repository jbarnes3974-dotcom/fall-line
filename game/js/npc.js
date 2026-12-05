// Other people on the hill. Each one is a full Skier (same physics, same animation as you) with a
// simple brain that presses the same buttons you do: carve a rhythm of turns down the run, keep its
// own comfortable speed by turning across the hill (and braking if that isn't enough), stay out of the
// park unless it's a park skier, and ride the lift back up from the bottom.
import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { Skier } from './skier.js';
import { runCenter, RUN_HALF, START_Z, END_Z, PARK_Z0, PARK_Z1, kickers, ground, treeHit, MOGULS, CB, normal } from './world.js';
const _n = new THREE.Vector3();

export const OUTFITS = [
  { Jacket: 0x2f6fb5, StripeRust: 0xefe4cc, StripeCream: 0x1f2c45, Pants: 0x1b1b1f, Helmet: 0x1b1b1f, Lens: 0x6fb7e0 },
  { Jacket: 0xc8432b, StripeRust: 0x1f2c45, StripeCream: 0xefe4cc, Pants: 0x2b2b30, Helmet: 0xefe4cc, Lens: 0xe0b341 },
  { Jacket: 0x2a8a6a, StripeRust: 0xe0b341, StripeCream: 0xefe4cc, Pants: 0x5a4a3a, Helmet: 0x2a8a6a, Lens: 0xd36aa0 },
  { Jacket: 0x6b3fa0, StripeRust: 0x3aa0c8, StripeCream: 0xefe4cc, Pants: 0x1f2c45, Helmet: 0xd9d4c5, Lens: 0x8fe0b0 },
  { Jacket: 0xe6e1d6, StripeRust: 0xc8432b, StripeCream: 0x2f6fb5, Pants: 0x8a2a2a, Helmet: 0xc8432b, Lens: 0xe07a55 },
  { Jacket: 0x1d2433, StripeRust: 0xd0602a, StripeCream: 0xd0602a, Pants: 0x3a5a3a, Helmet: 0x3a3a40, Lens: 0xe0b341 },
];

// the kits a player can pick: the model's own colours (mustard jacket), then the crowd's
export const KITS = [{ Jacket: 0xd9971f, StripeRust: 0xb4442a, StripeCream: 0xefe4cc, Pants: 0x1f2c45, Helmet: 0xeee7d8, Lens: 0xe07a55 }, ...OUTFITS];
export const KIT_SWATCH = KITS.map(k => k.Jacket);
export function dress(model, outfit) {
  model.traverse(o => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const re = mats.map(m => { const c = outfit[m.name]; if (c === undefined) return m; const n = m.clone(); n.color.setHex(c); return n; });
    o.material = Array.isArray(o.material) ? re : re[0];
  });
}

// how each kind of skier rides: comfortable speed (m/s), turn width (m), turn rhythm (m of run per turn)
const STYLES = {
  cruiser: { speed: 11, amp: 12, period: 46, brake: 'hockey' },
  carver: { speed: 16, amp: 16, period: 60, brake: 'hockey' },
  beginner: { speed: 4.2, amp: 9, period: 34, brake: 'pizza' },
  park: { speed: 12.5, amp: 5, period: 40, brake: 'hockey' },
};

export class Crowd {
  constructor(scene, gltfScene, count = 7) {
    this.list = [];
    const kinds = ['cruiser', 'carver', 'beginner', 'park', 'cruiser', 'carver', 'park', 'beginner'];
    for (let i = 0; i < count; i++) {
      const model = clone(gltfScene);
      const outfit = OUTFITS[i % OUTFITS.length];
      dress(model, outfit);
      const s = new Skier(model);
      const style = STYLES[kinds[i % kinds.length]];
      const npc = { s, kind: kinds[i % kinds.length], style, phase: Math.random() * 6.28, side: Math.random() < 0.5 ? -1 : 1, wait: 0, spinGoal: 0, lastTrack: null };
      scene.add(s.obj);
      if (CB) { if (npc.kind === 'park') { npc.kind = 'cruiser'; npc.style = STYLES.cruiser; } this.placeCB(npc, null); }
      else this.place(npc, START_Z + 30 + (END_Z - START_Z - 80) * (i + 0.5) / count);
      this.list.push(npc);
    }
  }

  place(npc, z) {
    const off = (npc.kind === 'park' ? 0 : npc.side * 14) + (Math.random() - 0.5) * 8;
    npc.s.reset(runCenter(z) + off, z);
    npc.s.vel.copy(npc.s.forward).multiplyScalar(npc.style.speed * 0.6);
    npc.s.obj.visible = true;
    npc.useJibs = npc.kind === 'park' && Math.random() < 0.45;   // some laps through the rails instead of the jumps
  }

  // Crested Butte: start below the top of a lift near you (people unloading and pushing off)
  placeCB(npc, playerPos) {
    const lifts = CB.lifts.filter(L => !playerPos || Math.hypot(L.top.x - playerPos.x, L.top.z - playerPos.z) < 1400);
    const L = (lifts.length ? lifts : CB.lifts)[Math.floor(Math.random() * (lifts.length || CB.lifts.length))];
    const sp = CB.spawn(L), a = Math.random() * 6.28, r = 6 + Math.random() * 25;
    npc.s.reset(sp.x + Math.cos(a) * r, sp.z + Math.sin(a) * r);
    npc.s.vel.copy(npc.s.forward).multiplyScalar(2);
    npc.s.obj.visible = true; npc.useJibs = false;
  }
  // on the real mountain: follow the fall line in a rhythm of turns, drift toward groomed snow, avoid trees
  thinkCB(npc, inp) {
    const s = npc.s, st = npc.style, sp = s.speed;
    normal(s.pos.x, s.pos.z, _n);
    const down = Math.atan2(_n.x, _n.z), travel = sp > 1 ? Math.atan2(s.vel.x, s.vel.z) : s.yaw;
    // follow the nearest groomed trail down the mountain (beginners stick to greens and blues); off it, head down the fall line
    npc.phase += (sp / st.period) * Math.PI * (1 / 60) * 1.4;
    const fast = sp > st.speed;
    const rt = CB.routeTarget(s.pos.x, s.pos.z, 22 + sp, npc.kind === 'beginner' ? 2 : 3);
    const aim = rt ? Math.atan2(rt.x - s.pos.x, rt.z - s.pos.z) : down;
    // turns across the trail to hold speed, narrower when well off the centre line so they come back to it
    const want = aim + Math.sin(npc.phase) * (fast ? 1.0 : 0.55) * (rt && rt.dist > 15 ? 0.4 : 1);
    let err = Math.atan2(Math.sin(want - travel), Math.cos(want - travel));
    for (const t of [0.6, 1.2, 2.0]) {
      const ax = s.pos.x + s.vel.x * t, az = s.pos.z + s.vel.z * t, hit = treeHit(ax, az, 1.6);
      if (hit) { const side = (hit.x - ax) * Math.cos(travel) - (hit.z - az) * Math.sin(travel); err += (side > 0 ? -1 : 1) * 0.9 / t; break; }
    }
    inp.steer = Math.max(-1, Math.min(1, err * 2.2));
    if (sp > st.speed * 1.15) inp.brake = true;
    if (sp < 2.5) inp.up = true;
    if (s.switch) { inp.brake = sp > 3; inp.up = sp < 3; }
    return inp;
  }

  // the brain: returns the same input object the keyboard produces
  think(npc) {
    const s = npc.s, st = npc.style, sp = s.speed, inp = { steer: 0, up: false, brake: false, jump: false, grab: false };
    if (s.mode === 'air') {
      // park skiers spin a 360 off jumps, letting go in time for it to settle
      if (npc.spinGoal && Math.abs(s.spin) < npc.spinGoal - 1.4) inp.steer = Math.sign(npc.spinGoal) || 1;
      const high = s.pos.y - ground(s.pos.x, s.pos.z);
      inp.grab = npc.grabbing && s.airTime > 0.15 && !(s.vel.y < 0 && high < 1.3);   // let go before landing
      return inp;
    }
    if (s.mode === 'crash') return inp;
    if (s.mode === 'rail') { inp.steer = Math.max(-1, Math.min(1, -(s.bal * 2.4 + s.balV * 0.7) + (Math.random() - 0.5) * 0.6)); return inp; }
    if (CB) return this.thinkCB(npc, inp);

    // where to aim: a rhythm of turns around a lane down the run
    const z = s.pos.z, look = 9 + sp * 0.6;
    const inPark = z > PARK_Z0 - 60 && z < PARK_Z1 + 20;
    let lane = npc.side * 12;
    if (npc.useJibs && inPark) {
      lane = z < 735 ? 0 : npc.side * 21;   // down the middle over the box, rail, box; then around the big jump
      npc.target = null;
    } else if (npc.kind === 'park' && inPark) {
      // line up with the next jump on this skier's side, straight run-in, no turns
      const k = kickers.find(k => k.z > z + 4 && (npc.side < 0 ? k.x - runCenter(k.z) <= 0 : k.x - runCenter(k.z) >= 0));
      lane = k ? k.x - runCenter(k.z) : lane;
      npc.target = k;
    } else if (inPark) lane = npc.side * (RUN_HALF - 9);   // everyone else skis the sides of the park
    const inBumps = z > MOGULS.z0 - 40 && z < MOGULS.z1 + 5;
    if (inBumps) lane = -16;   // the groomed side, away from the mogul field
    const inCourse = z > 1190 && z < 1505;
    if (inCourse) lane = npc.side * 21;   // around the race course, not through the gates
    const straight = npc.kind === 'park' && inPark;
    if (npc.useJibs && inPark && z < 735 && sp > 8.5) inp.brake = true;
    const amp = straight ? 0 : inPark || inBumps ? 3 : inCourse ? 4 : st.amp * (sp > st.speed ? 1.25 : 1);
    const zt = z + look;
    const tx = runCenter(zt) + lane + amp * Math.sin((zt / st.period) * Math.PI + npc.phase);
    // steer toward that point; the direction of travel is what matters, switch or not
    const travel = Math.atan2(s.vel.x, s.vel.z) || s.yaw;
    const want = Math.atan2(tx - s.pos.x, zt - z);
    let err = Math.atan2(Math.sin(want - travel), Math.cos(want - travel));
    // look ahead for trees (and rocks, lift towers) and swerve away from them
    for (const t of [0.6, 1.2, 2.0]) {
      const ax = s.pos.x + s.vel.x * t, az = s.pos.z + s.vel.z * t, hit = treeHit(ax, az, 1.6);
      if (hit) { const side = (hit.x - ax) * Math.cos(travel) - (hit.z - az) * Math.sin(travel); err += (side > 0 ? -1 : 1) * 0.9 / t; break; }
    }
    inp.steer = Math.max(-1, Math.min(1, err * 2.2));
    // speed: brake when too fast, push when stopped
    if (sp > st.speed * 1.08) inp.brake = true;
    if (sp < 2.5) inp.up = true;
    if (straight && npc.target) {
      inp.brake = sp > st.speed * 1.05;
      // pick a trick before reaching the lip
      if (!npc.spinGoal && npc.target.z - z < 12) {
        const r = Math.random();
        npc.spinGoal = r < 0.35 ? 0 : r < 0.7 ? Math.PI : 2 * Math.PI;
        npc.spinGoal *= Math.random() < 0.5 ? -1 : 1;
        npc.grabbing = Math.random() < 0.6;
      }
    } else npc.spinGoal = 0;
    // riding switch after a 180: slow down and turn back around, like people do
    if (s.switch) { inp.brake = sp > 3; inp.up = sp < 3; }
    return inp;
  }

  update(dt, steps, STEP, playerPos) {
    for (const npc of this.list) {
      const s = npc.s;
      if (npc.wait > 0) { npc.wait -= dt; if (npc.wait <= 0) { if (CB) this.placeCB(npc, playerPos); else this.place(npc, START_Z + 10 + Math.random() * 40); } continue; }
      for (let i = 0; i < steps; i++) s.step(STEP, this.think(npc));
      s.events.length = 0;
      // past the bottom (or lost in the trees): onto the lift, back at the top a little later
      const off = CB ? !CB.inside(s.pos.x, s.pos.z, 60) || s.pos.distanceTo(playerPos) > 900 : Math.abs(s.pos.x - runCenter(s.pos.z)) > RUN_HALF + 25;
      if ((!CB && s.pos.z > END_Z - 5) || off || (s.speed < 0.3 && s.mode === 'ground' && (npc.stuck = (npc.stuck || 0) + dt) > 8)) {
        npc.stuck = 0; npc.wait = 6 + Math.random() * 20; s.obj.visible = false; continue;
      }
      if (s.speed > 0.3) npc.stuck = 0;
      const far = s.pos.distanceTo(playerPos) > 350;
      s.obj.visible = !far;
      if (!far) s.animate(Math.max(dt, 1 / 240), {});
    }
  }
}

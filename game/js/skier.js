// The skier: physics (carving, skidding, jumps, tricks, crashes) and procedural animation.
//
// Character space (the model as exported): X = skier's left, Y = up, Z = forward.
// Bone rotations below are written in that space, so "+X rotation leans forward",
// "-X on a thigh lifts the knee", whatever the bone axes in the file happen to be.
import * as THREE from 'three';
import { ground, normal, treeHit, downhillYaw, onKicker, jumpInfo } from './world.js';

const G = 9.81, D2R = Math.PI / 180;
// Rotation speeds. Elite freestyle riders average about 465 deg/s; these sit below that for a good
// recreational skier: ~345 deg/s spinning (~430 tucked in a grab), a flip in ~1.35 s (~1.1 s tucked).
const SPIN_RATE = 6.0, FLIP_RATE = 4.6;
// Hops: a skier in boots springs about 0.3 m off flat snow (2.5 m/s); popping a lip adds at most 1 m/s.
const HOP_MIN = 1.5, HOP_MAX = 2.5, LIP_POP_MIN = 0.3, LIP_POP_MAX = 1.0;
// Landings are judged by equivalent fall height (EFH): the drop onto flat ground that hits as hard.
// Legs absorb about 1.5 m; park jumps are designed for ~0.5 m.
const EFH_STOMP = 0.9, EFH_OK = 1.6, EFH_CRASH = 3.2;
const V = () => new THREE.Vector3();
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrapPi = a => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------- rig helper
class Rig {
  constructor(root) {
    this.root = root; this.b = {};
    root.updateMatrixWorld(true);
    const rootQ = root.getWorldQuaternion(new THREE.Quaternion()).invert();
    root.traverse(o => {
      if (!o.isBone) return;
      const W = rootQ.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion()));
      this.b[o.name] = { bone: o, L: o.quaternion.clone(), W, Wi: W.clone().invert() };
    });
    this.restAnkle = this.ankleMid();
  }
  // rotate a bone by a character-space rotation, relative to its parent
  set(name, x = 0, y = 0, z = 0) {
    const r = this.b[name]; if (!r) return;
    const q = _q.setFromEuler(_e.set(x, y, z, 'YXZ'));
    r.bone.quaternion.copy(r.L).multiply(r.Wi).multiply(q).multiply(r.W);
  }
  ankleMid() {
    this.root.updateMatrixWorld(true);
    const a = this.b.foot_L.bone.getWorldPosition(V()), c = this.b.foot_R.bone.getWorldPosition(V());
    return this.root.worldToLocal(a.add(c).multiplyScalar(0.5));
  }
}
const _q = new THREE.Quaternion(), _e = new THREE.Euler();

// ---------------------------------------------------------------- skier
export class Skier {
  constructor(gltfScene) {
    this.model = gltfScene;
    gltfScene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
    this.rig = new Rig(gltfScene);
    // pivot at the centre of mass so flips and spins turn around the body, not the boots
    this.COM = 0.95;
    this.offset = new THREE.Group(); this.offset.add(gltfScene);
    this.pivot = new THREE.Group(); this.pivot.add(this.offset);
    this.obj = new THREE.Group(); this.obj.add(this.pivot);
    this.pos = V(); this.vel = V(); this.up = new THREE.Vector3(0, 1, 0);
    this.events = [];
    this.p = { crouch: 0.3, tuck: 0, brake: 0, air: 0, grab: 0, comp: 0, spread: 0, plantL: 0, plantR: 0, crash: 0, lean: 0, brakeYaw: 0, pitch: 0 };
    this.reset(0, 8);
  }

  reset(x, z, yaw = downhillYaw(x, z)) {
    this.pos.set(x, ground(x, z), z); this.vel.set(0, 0, 0);
    this.yaw = yaw; this.visYawOff = 0; this.mode = 'ground';
    this.steer = 0; this.charge = 0; this.jumpHeld = false;
    this.spin = 0; this.spinVel = 0; this.flip = 0; this.flipVel = 0; this.airTime = 0;
    this.grabType = null; this.grabbed = new Set(); this.brakeSide = 1;
    this.crashT = 0; this.tumble = V(); this.tumbleQ = new THREE.Quaternion();
    this.lastSteerSign = 0; this.dist = 0; this.slip = 0; this.yawRate = 0; this.windup = 0; this.popped = false;
    this.up.set(0, 1, 0);
  }

  get speed() { return this.vel.length(); }
  get forward() { return V().set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  // ------------------------------------------------------------ physics
  step(dt, inp) {
    if (this.mode === 'ground') this.groundStep(dt, inp);
    else if (this.mode === 'air') this.airStep(dt, inp);
    else this.crashStep(dt, inp);
  }

  groundStep(dt, inp) {
    const n = normal(this.pos.x, this.pos.z, V());
    const f = this.forward;
    const F = f.addScaledVector(n, -f.dot(n)).normalize();
    const S = V().crossVectors(n, F).normalize();           // points to the skier's left
    const speed = this.vel.length();

    this.tucking = inp.up && speed > 5 && !inp.brake;
    this.braking = inp.brake;
    if (this.braking && this.p.brake < 0.05) this.brakeSide = this.steer ? Math.sign(this.steer) : (this.lastSteerSign || 1);

    // steering: quick to pivot when slow, longer arcs when fast
    this.steer = damp(this.steer, inp.steer, 9, dt);
    let rate = 1.75 - 0.035 * Math.min(speed, 26);
    if (this.tucking) rate *= 0.55;
    if (this.braking) rate *= 0.7;
    // on a takeoff ramp the skis track straight; left/right winds up the upper body for a spin instead
    this.onRamp = onKicker(this.pos.x, this.pos.z);
    this.windup = damp(this.windup || 0, this.onRamp ? inp.steer : 0, 8, dt);
    if (this.onRamp) rate *= 0.02;
    this.yawRate = this.steer * rate;
    this.yaw += this.yawRate * dt;
    const sgn = Math.sign(Math.round(inp.steer));
    if (sgn && sgn !== this.lastSteerSign && speed > 4) { this.p['plant' + (sgn > 0 ? 'L' : 'R')] = 1; }
    if (sgn) this.lastSteerSign = sgn;

    // gravity along the slope
    this.vel.addScaledVector(n, -this.vel.dot(n));
    this.vel.y -= G * dt;
    this.vel.addScaledVector(n, G * n.y * dt);

    // edge grip: kill sideways motion, hand most of it to forward motion when carving
    const vf = this.vel.dot(F), vs = this.vel.dot(S);
    const grip = this.braking ? 1.6 : 7.5;
    const vs2 = vs * Math.exp(-grip * dt);
    const lost = Math.abs(vs) - Math.abs(vs2);
    // carving redirects speed instead of making it: never faster than before the turn
    const kept = Math.max(0, this.vel.length() - lost * (this.braking ? 1 : 0.18));
    this.slip = Math.abs(vs) / Math.max(3, speed);
    this.vel.copy(F).multiplyScalar(vf).addScaledVector(S, vs2);
    const len = this.vel.length();
    if (len > 1e-4) this.vel.multiplyScalar(kept / len);

    // snow friction, air drag, braking
    const k = this.tucking ? 0.0018 : 0.0042;
    let dec = 0.045 * G * n.y + k * speed * speed + (this.braking ? 7.5 : 0) + 3.5 * this.slip;
    const sp = this.vel.length();
    if (sp > 0) this.vel.multiplyScalar(Math.max(0, sp - dec * dt) / sp);
    if (inp.up && sp < 7 && !this.braking) this.vel.addScaledVector(F, 2.6 * dt);   // skate / push off

    // jump: hold to load, release to pop
    if (inp.jump) { this.charge = Math.min(1, this.charge + dt * 2.6); this.jumpHeld = true; }
    else if (this.jumpHeld) {
      this.jumpHeld = false;
      this.vel.addScaledVector(n, HOP_MIN + (HOP_MAX - HOP_MIN) * this.charge);
      this.charge = 0;
      this.takeoff(inp, true); this.pos.addScaledVector(n, 0.05);
      return;
    }

    this.pos.addScaledVector(this.vel, dt);
    const h = ground(this.pos.x, this.pos.z);
    // Snow can push but not pull: if the surface falls away faster than you're moving toward it, you're airborne.
    const nAhead = normal(this.pos.x, this.pos.z, V());
    const leaving = this.pos.y > h && this.vel.dot(nAhead) > 0.8;
    if (this.pos.y - h > 0.14 || leaving) {   // off a lip; still loading the jump means you pop off it
      const popped = this.jumpHeld;
      if (popped) { this.vel.addScaledVector(n, LIP_POP_MIN + (LIP_POP_MAX - LIP_POP_MIN) * this.charge); this.jumpHeld = false; this.charge = 0; }
      this.takeoff(inp, popped); return;
    }
    this.pos.y = h;
    const n2 = normal(this.pos.x, this.pos.z, V());
    this.vel.addScaledVector(n2, -this.vel.dot(n2));
    this.dist += sp * dt;
    this.checkTrees();
  }

  // Like a real skier, rotation is set up on the takeoff: whatever direction you hold
  // as you leave the snow is the spin or flip you get. In the air you can only tuck
  // (grab) to rotate a bit faster or open up (hold the other way) to slow down.
  takeoff(inp, popped = false) {
    this.mode = 'air'; this.airTime = 0;
    this.takeoffYaw = this.yaw + this.visYawOff; this.visYawOff = 0;
    this.spin = 0; this.flip = 0;
    const back = V().copy(this.pos).addScaledVector(this.vel, -0.08);
    this.kickerAir = onKicker(back.x, back.z) || onKicker(this.pos.x, this.pos.z);
    const wound = Math.abs(this.windup || 0) > 0.3 ? Math.sign(this.windup) : 0;
    this.spinBase = (inp?.steer || wound) * SPIN_RATE;
    this.popped = popped;
    this.flipBase = this.kickerAir && popped ? (inp?.up ? 1 : inp?.brake ? -1 : 0) * FLIP_RATE : 0;   // flips need a pop off a kicker
    this.spinVel = this.spinBase * 0.6; this.flipVel = this.flipBase * 0.6;
    this.grabbed.clear(); this.grabType = null; this.grabTime = {};
    this.takeoffPos = this.pos.clone();
    this.events.push({ type: 'takeoff' });
  }

  airStep(dt, inp) {
    this.airTime += dt;
    this.vel.y -= G * dt;
    this.vel.multiplyScalar(1 - 0.0015 * this.vel.length() * dt);
    // a short grace window: rotation started just after the lip still counts as set up on the takeoff
    if (this.airTime < 0.15) {
      if (!this.spinBase && inp.steer) this.spinBase = inp.steer * SPIN_RATE;
      if (!this.flipBase && this.kickerAir && this.popped && (inp.up || inp.brake)) this.flipBase = (inp.up ? 1 : -1) * FLIP_RATE;
    }
    // committed rotation; tucking into a grab speeds it up, opening up slows it down
    const tucked = inp.grab ? 1.25 : 1;
    const sOpen = this.spinBase && inp.steer && Math.sign(inp.steer) !== Math.sign(this.spinBase) ? 0.45 : 1;
    const flipIn = inp.up ? 1 : inp.brake ? -1 : 0;
    const fOpen = this.flipBase && flipIn && flipIn !== Math.sign(this.flipBase) ? 0.5 : 1;
    // with no rotation set up you can still twist a little to straighten out
    const spinT = this.spinBase ? this.spinBase * tucked * sOpen : inp.steer * 0.9;
    this.spinVel = damp(this.spinVel, spinT, 6, dt);
    this.flipVel = damp(this.flipVel, this.flipBase * tucked * fOpen, 6, dt);
    this.spin += this.spinVel * dt; this.flip += this.flipVel * dt;
    if (inp.grab) {
      if (!this.grabType) this.grabType = inp.steer > 0 ? 'Safety' : inp.steer < 0 ? 'Tail' : inp.up ? 'Japan' : 'Mute';
      this.grabTime[this.grabType] = (this.grabTime[this.grabType] || 0) + dt;
      if (this.grabTime[this.grabType] > 0.25) this.grabbed.add(this.grabType);   // a tap isn't a grab
    } else this.grabType = null;

    this.pos.addScaledVector(this.vel, dt);
    const h = ground(this.pos.x, this.pos.z);
    if (this.pos.y <= h) { this.pos.y = h; this.land(); return; }
    this.checkTrees();
  }

  land() {
    const n = normal(this.pos.x, this.pos.z, V());
    const impact = Math.max(0, -this.vel.dot(n));
    const efh = impact * impact / (2 * G);
    const halfTurns = Math.round(this.spin / Math.PI), spinErr = Math.abs(this.spin - halfTurns * Math.PI);
    const flips = Math.round(this.flip / (2 * Math.PI)), flipErr = Math.abs(this.flip - flips * 2 * Math.PI);
    const err = Math.max(spinErr, flipErr * 1.2);
    const dist = Math.hypot(this.pos.x - this.takeoffPos.x, this.pos.z - this.takeoffPos.z);
    const j = jumpInfo(this.pos.x, this.pos.z);
    const where = j ? (j.zone === 'table' ? 'cased' : j.zone === 'beyond' && j.u > j.k.L + 1 ? 'overshot' : j.zone === 'landing' ? 'sweet' : null) : null;
    this.lastLanding = { spin: this.spin, flip: this.flip, impact, efh, air: this.airTime, dist, where };
    const stillGrabbing = this.grabType && this.airTime > 0.35;
    if (flipErr > 0.9 || spinErr > 1.05 || efh > EFH_CRASH || (stillGrabbing && efh > EFH_STOMP)) {
      this.crash(efh > EFH_CRASH ? (where === 'overshot' ? 'Overshot the landing' : where === 'cased' ? 'Cased the table' : 'Landed too hard')
        : stillGrabbing ? 'Still grabbing'
        : (flipErr * 1.2 >= spinErr ? Math.abs(this.flip) < Math.abs(flips * 2 * Math.PI) : Math.abs(this.spin) < Math.abs(halfTurns * Math.PI)) ? 'Under-rotated' : 'Over-rotated'); return;
    }
    this.mode = 'ground';
    // face where you landed, then revert to the direction of travel if you landed backwards
    const faced = this.takeoffYaw + this.spin;
    const travel = Math.atan2(this.vel.x, this.vel.z);
    this.yaw = this.vel.length() > 2 ? travel : faced;
    this.visYawOff = wrapPi(faced - this.yaw);
    const cased = where === 'cased';   // landing on the flat table jars you even when it isn't a big drop
    const quality = err < 0.3 && efh < EFH_STOMP && !stillGrabbing && !cased ? 'stomped' : err > 0.65 || efh > EFH_OK || stillGrabbing || cased ? 'sketchy' : 'clean';
    // the impact is absorbed by the legs: the part of the speed into the snow is lost, plus a bit more if sketchy
    this.vel.addScaledVector(n, -this.vel.dot(n));
    const sp = this.vel.length();
    if (sp > 0.5) this.vel.multiplyScalar((quality === 'sketchy' ? 0.8 : quality === 'clean' ? 0.97 : 1) );
    this.p.compV = Math.min(7, 1.2 + impact * 0.6);    // knees absorb the hit, then spring back
    if (quality === 'sketchy') this.p.wobble = 1;
    this.events.push({
      type: 'land', air: this.airTime, spin: Math.abs(halfTurns) * 180, flips, grabs: [...this.grabbed],
      grabTime: Object.values(this.grabTime).reduce((a, b) => a + b, 0),
      switch: Math.abs(halfTurns) % 2 === 1, impact, efh, quality, dist, where,
    });
  }

  crash(reason) {
    this.mode = 'crash'; this.crashT = 0; this.crashKeyHeld = true;
    this.tumble.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 10);
    this.events.push({ type: 'crash', reason });
  }

  crashStep(dt, inp) {
    this.crashT += dt;
    if (inp && !(inp.steer || inp.up || inp.brake || inp.jump || inp.grab)) this.crashKeyHeld = false;   // a key held through the crash doesn't count
    const n = normal(this.pos.x, this.pos.z, V());
    const h = ground(this.pos.x, this.pos.z);
    if (this.pos.y > h + 0.05) { this.vel.y -= G * dt; }
    else {
      this.pos.y = h; this.vel.addScaledVector(n, -this.vel.dot(n));
      const sp = this.vel.length();
      if (sp > 0) this.vel.multiplyScalar(Math.max(0, sp - 11 * dt) / sp);
    }
    this.pos.addScaledVector(this.vel, dt);
    this.tumble.multiplyScalar(Math.exp(-3.5 * dt));
    // back up after about a second, or straight away if you press anything
    const anyKey = inp && (inp.steer || inp.up || inp.brake || inp.jump || inp.grab);
    if (this.crashT > 1.1 || (this.crashT > 0.3 && anyKey && !this.crashKeyHeld)) {
      const x = this.pos.x, z = this.pos.z;
      this.reset(x, z);
      this.events.push({ type: 'getup' });
    }
  }

  checkTrees() {
    const t = treeHit(this.pos.x, this.pos.z);
    if (!t || this.pos.y > ground(t.x, t.z) + 7 * t.s) return;
    const away = V().set(this.pos.x - t.x, 0, this.pos.z - t.z).normalize();
    this.pos.x = t.x + away.x * (t.r + 0.4); this.pos.z = t.z + away.z * (t.r + 0.4);
    if (this.vel.length() > 6) { this.vel.reflect(away).multiplyScalar(0.25); this.crash('Tree'); }
    else this.vel.addScaledVector(away, -Math.min(0, this.vel.dot(away)));
  }

  // ------------------------------------------------------------ animation
  animate(dt, inp) {
    const p = this.p, sp = this.speed, ground = this.mode === 'ground', air = this.mode === 'air', crashed = this.mode === 'crash';

    // pose targets
    const target = {
      crouch: crashed ? 0.5 : air ? (this.grabType ? 0.95 : 0.45) : this.tucking ? 0.8 : this.braking ? 0.5 : 0.4 + 0.08 * Math.min(1, sp / 15),
      tuck: ground && this.tucking ? 1 : 0,
      brake: ground && this.braking && sp > 1.5 ? 1 : 0,
      air: air ? 1 : 0,
      grab: air && this.grabType ? 1 : 0,
      spread: air && !this.grabType ? Math.min(1, Math.abs(this.spinVel) / 4 + 0.35) : 0,
      crash: crashed ? 1 : 0,
    };
    for (const k of ['crouch', 'tuck', 'brake', 'air', 'grab', 'spread', 'crash']) p[k] = damp(p[k], target[k], k === 'grab' ? 14 : 8, dt);
    p.crouch = Math.min(1, p.crouch + this.charge * 0.5 * dt * 10 * (ground ? 1 : 0));
    p.compV = (p.compV || 0) + (-140 * p.comp - 13 * (p.compV || 0)) * dt;   // springy knees
    p.comp = clamp(p.comp + p.compV * dt, -0.25, 1);
    p.wobble = damp(p.wobble || 0, 0, 2.5, dt);
    p.plantL = damp(p.plantL, 0, 4, dt); p.plantR = damp(p.plantR, 0, 4, dt);
    this.visYawOff = damp(this.visYawOff, 0, 6, dt);
    if (ground) this.grabType = null;

    // lean into the turn from the real turning force (v * yaw rate vs gravity)
    const leanT = ground ? clamp(Math.atan2(sp * this.yawRate * Math.min(1, sp / 6), G), -0.95, 0.95) : 0;
    p.lean = damp(p.lean, leanT, 7, dt);
    p.brakeYaw = damp(p.brakeYaw, p.brake * 1.3 * this.brakeSide, 9, dt);

    // ground tilt and forward pitch of the slope under the skis
    let n;
    if (ground) n = normal(this.pos.x, this.pos.z, V());
    else if (air && this.vel.y < 0) n = normal(this.pos.x + this.vel.x * 0.25, this.pos.z + this.vel.z * 0.25, V());  // spotting the landing
    else n = V().set(0, 1, 0);
    this.up.lerp(n, 1 - Math.exp(-(ground ? 14 : 3) * dt)).normalize();
    const f = this.forward;
    const pitchT = ground ? Math.asin(clamp(-(f.dot(n) === 0 ? 0 : V().copy(f).addScaledVector(n, -f.dot(n)).normalize().y), -1, 1)) : 0;
    p.pitch = damp(p.pitch, pitchT, 10, dt);

    this.pose(dt);

    // ---- place the model
    const yawVis = air ? this.takeoffYaw + this.spin : this.yaw + this.visYawOff + p.brakeYaw;
    const qTilt = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.up);
    const q = qTilt.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawVis));
    q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -p.lean));
    if (air) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.flip));
    if (crashed) {
      this.tumbleQ.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.tumble.x * dt, this.tumble.y * dt, this.tumble.z * dt)));
      const lieDown = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.min(1, this.crashT * 3) * 1.35);
      q.multiply(lieDown).multiply(this.tumbleQ);
    } else this.tumbleQ.identity();

    // the body pivots about the COM; when leaning on the ground, drop so the edges stay in the snow
    const drop = ground ? this.COM * (1 - Math.cos(p.lean)) : crashed ? Math.min(1, this.crashT * 3) * (this.COM - 0.3) : 0;
    this.obj.position.copy(this.pos).addScaledVector(this.up, this.COM - drop);
    this.pivot.quaternion.copy(q);
    this.offset.position.y = -this.COM;
  }

  pose() {
    const p = this.p, R = this.rig;
    const c = clamp(p.crouch + p.comp * 0.75, 0, 1);
    // legs: thigh forward by a, shin back by b, so the hips stay over the boots
    const a = (10 + 70 * c) * D2R;
    const b = Math.asin(clamp(Math.sin(a) * 0.95, -1, 1)) * (1 - 0.45 * p.grab);
    const upright = -p.pitch * 0.85 * (1 - p.air);              // stand vertical on a steep slope
    const hipsTilt = upright;
    const thighG = -a + upright - p.grab * 0.35, shinG = b + upright;
    const counter = p.lean * 0.45;                            // angulation: hips and chest stay over the edges

    R.set('hips', hipsTilt, -p.brakeYaw * 0.35, counter * 0.6);
    for (const s of ['L', 'R']) {
      const side = s === 'L' ? 1 : -1;
      R.set('thigh_' + s, thighG - hipsTilt, 0, side * 0.04 - counter * 0.6);
      R.set('shin_' + s, shinG - thighG, 0, 0);
      R.set('foot_' + s, -shinG, 0, 0);
    }
    const lean = (30 + 16 * c + 16 * p.tuck - 14 * p.grab) * D2R;
    const wind = (this.mode === 'ground' ? this.windup || 0 : 0) * 0.45;
    R.set('spine', lean * 0.55, -p.brakeYaw * 0.3 + wind * 0.5, counter * 0.4);
    R.set('chest', lean * 0.45, -p.brakeYaw * 0.25 + wind * 0.5, counter * 0.2);
    R.set('neck', -lean * 0.45, 0, 0);
    R.set('head', -lean * 0.5, p.brakeYaw * 0.2, -counter * 0.3);

    // arms
    for (const s of ['L', 'R']) {
      const side = s === 'L' ? 1 : -1, plant = p['plant' + s];
      const grabArm = p.grab * (this.grabSide(s) ? 1 : 0);
      const fwd = -(30 + 18 * p.tuck + 22 * plant) * D2R * (1 - grabArm) - grabArm * 0.55;
      const out = side * ((20 - 8 * p.tuck + 45 * p.spread) * D2R * (1 - grabArm) + grabArm * (this.grabType === 'Tail' ? 0.25 : -0.1));
      const twist = 0;
      R.set('clavicle_' + s, 0, 0, side * (p.spread * 0.15));
      R.set('upperarm_' + s, fwd, twist, out);
      R.set('forearm_' + s, -(30 + 52 * p.tuck - 25 * plant) * D2R * (1 - grabArm) - grabArm * 0.1, 0, -side * 0.1 * p.tuck);
      R.set('hand_' + s, (12 + 10 * plant) * D2R, 0, 0);
    }
    if (p.wobble > 0.02) {    // arms windmill after a sketchy landing
      const t = performance.now() / 1000, w = p.wobble;
      R.set('upperarm_L', -0.6 + Math.sin(t * 14) * 0.7 * w, 0, 0.4 + 0.8 * w);
      R.set('upperarm_R', -0.6 + Math.sin(t * 13 + 2) * 0.7 * w, 0, -0.4 - 0.8 * w);
    }
    if (p.crash > 0.01) {
      const t = performance.now() / 1000;
      R.set('upperarm_L', -1.2 + Math.sin(t * 9) * 0.8 * p.crash, 0, 0.9);
      R.set('upperarm_R', -1.0 + Math.sin(t * 8 + 1) * 0.8 * p.crash, 0, -0.9);
    }

    // keep the boots on the skis' contact plane while the legs fold (fully on the ground, partly in the air)
    this.offset.position.set(0, 0, 0);
    const mid = R.ankleMid(), stick = 1 - p.air * 0.75;
    this.model.position.set(0, (R.restAnkle.y - mid.y) * stick, (R.restAnkle.z - mid.z) * stick);
  }

  grabSide(s) {
    if (!this.grabType) return false;
    return this.grabType === 'Safety' ? s === 'L' : this.grabType === 'Japan' ? true : this.grabType === 'Tail' ? s === 'R' : s === 'R';
  }

  // ski contact points for tracks and spray
  skiPoints() {
    const f = V().set(Math.sin(this.yaw + this.p.brakeYaw), 0, Math.cos(this.yaw + this.p.brakeYaw));
    const s = V().set(f.z, 0, -f.x);
    return [V().copy(this.pos).addScaledVector(s, 0.11), V().copy(this.pos).addScaledVector(s, -0.11), f, s];
  }
}

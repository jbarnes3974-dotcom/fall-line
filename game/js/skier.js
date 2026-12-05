// The skier: physics (carving, pizza, skating, skidding, switch riding, jumps, tricks, crashes)
// and procedural animation.
//
// Character space (the model as exported): X = skier's left, Y = up, Z = forward.
// Bone rotations below are written in that space, so "+X rotation leans forward",
// "-X on a thigh lifts the knee", whatever the bone axes in the file happen to be.
import * as THREE from 'three';
import { ground, normal, treeHit, downhillYaw, onKicker, jumpInfo, jibs, jibLocal, jibTop, powderAt } from './world.js';

const G = 9.81, D2R = Math.PI / 180;
// Air rotation: you control it directly (hold to rotate, let go and the skier settles onto the
// nearest straight landing). Top speeds sit under the ~465 deg/s elite average:
// ~400 deg/s spinning (~450 tucked in a grab), ~355 deg/s flipping (~400 tucked).
// Like a real takeoff, turning as you pop off the lip starts the spin.
const SPIN_MAX = 7.0, FLIP_MAX = 6.2, TUCK_BOOST = 1.12;
// Hops: a skier in boots springs about 0.3 m off flat snow (2.5 m/s); popping a lip adds at most 1 m/s.
const HOP_MIN = 1.5, HOP_MAX = 2.5, LIP_POP_MIN = 0.3, LIP_POP_MAX = 1.0;
// Landings are judged by equivalent fall height (EFH): the drop onto flat ground that hits as hard.
// Legs absorb about 1.5 m; park jumps are designed for ~0.5 m.
const EFH_STOMP = 0.9, EFH_OK = 1.6, EFH_CRASH = 3.2;
// Getting moving: skate strides when nearly stopped, double-pole pushes when slow, tuck when fast.
const SKATE_BELOW = 3.8, POLE_BELOW = 8, PIZZA_BELOW = 6.5;
// leg segment lengths of the model (hip-knee, knee-ankle), used to keep both skis on the snow
const THIGH = 0.40, SHIN = 0.37, STANCE = 0.11;

const V = () => new THREE.Vector3();
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrapPi = a => Math.atan2(Math.sin(a), Math.cos(a));
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);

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
  // turn a hand so its pole points along dir (character space), blended by w: the poles are rigid in the
  // hands, so this is how a pole tip is put on the snow
  aimPole(s, dir, w) {
    const h = this.b['hand_' + s]; if (!h || w <= 0.001) return;
    this.root.updateMatrixWorld(true);
    const rootInv = this.root.getWorldQuaternion(_qa).invert();
    const Qh = _qb.copy(rootInv).multiply(h.bone.getWorldQuaternion(_qc));                 // hand, character space
    const cur = _va.copy(POLE_REST[s]).applyQuaternion(_qc.copy(Qh).multiply(h.Wi));         // where the pole points now
    const want = _vb.copy(cur).lerp(dir, w).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(cur, want);
    const Qp = rootInv.clone().multiply(h.bone.parent.getWorldQuaternion(new THREE.Quaternion()));   // parent, character space
    h.bone.quaternion.copy(Qp.invert().multiply(turn.multiply(Qh)));
  }
  // a bone's position in character space
  pos(name) { this.root.updateMatrixWorld(true); return this.root.worldToLocal(this.b[name].bone.getWorldPosition(V())); }
  ankleMid() {
    this.root.updateMatrixWorld(true);
    const a = this.b.foot_L.bone.getWorldPosition(V()), c = this.b.foot_R.bone.getWorldPosition(V());
    return this.root.worldToLocal(a.add(c).multiplyScalar(0.5));
  }
}
const _q = new THREE.Quaternion(), _e = new THREE.Euler();

// Double poling, one cycle (phase 0-1, ~0.9 s): reach and plant beside the boot toes, crunch the trunk
// down over the poles and drive the hands down past the hips, follow through with straight arms and the
// poles trailing off the snow, then rise and swing the hands back up. Per key: phase, upper arm swing
// (+ back), elbow bend, extra trunk lean (degrees), knee flex, and the pole tip: [z along the ski, y]
// while planted, or a direction for the free pole.
const POLE_KEYS = [
  { ph: 0.00, ua: -1.15, fa: -1.00, lean: 6, knee: 0.00, tip: [0.10, 0.02] },
  { ph: 0.14, ua: -0.62, fa: -0.85, lean: 26, knee: 0.10, tip: [-0.32, 0.02] },
  { ph: 0.30, ua: -0.02, fa: -0.42, lean: 44, knee: 0.16, tip: [-0.85, 0.02] },
  { ph: 0.42, ua: 0.42, fa: -0.10, lean: 42, knee: 0.12, dir: [-1, -0.32] },
  { ph: 0.56, ua: 0.50, fa: -0.12, lean: 30, knee: 0.06, dir: [-1, -0.6] },
  { ph: 0.76, ua: -0.35, fa: -0.55, lean: 14, knee: 0.00, dir: [-0.5, -1] },
  { ph: 0.92, ua: -1.05, fa: -0.95, lean: 7, knee: 0.00, dir: [-0.12, -1] },
  { ph: 1.00, ua: -1.15, fa: -1.00, lean: 6, knee: 0.00, tip: [0.10, 0.02] },
];
function poleKey(ph) {
  let i = 0; while (i < POLE_KEYS.length - 2 && POLE_KEYS[i + 1].ph <= ph) i++;
  const a = POLE_KEYS[i], b = POLE_KEYS[i + 1], u = (ph - a.ph) / (b.ph - a.ph), e = u * u * (3 - 2 * u);
  const L = (x, y) => x + (y - x) * e;
  return { ua: L(a.ua, b.ua), fa: L(a.fa, b.fa), lean: L(a.lean, b.lean), knee: L(a.knee, b.knee),
    tip: a.tip && b.tip ? [L(a.tip[0], b.tip[0]), L(a.tip[1], b.tip[1])] : null,
    dir: a.tip && b.tip ? null : [L((a.dir || [-0.2, -1])[0], (b.dir || [-0.2, -1])[0]), L((a.dir || [-0.2, -1])[1], (b.dir || [-0.2, -1])[1])] };
}
// the pole shafts as modelled (character space, glTF axes): down, back and a little out from the grip
const POLE_REST = { L: new THREE.Vector3(0.2, -0.93, -0.30).normalize(), R: new THREE.Vector3(-0.2, -0.93, -0.30).normalize() };
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qc = new THREE.Quaternion(), _va = new THREE.Vector3(), _vb = new THREE.Vector3();

// vertical reach of a leg for a given knee bend a (thigh forward a, shin back b, both tilted by t)
const shinFor = a => Math.asin(clamp(Math.sin(a) * 0.95, -1, 1));
const legReach = (a, t) => THIGH * Math.cos(-a + t) + SHIN * Math.cos(shinFor(a) + t);
function bendForReach(reach, t) {   // invert legReach by bisection (reach shrinks as a grows)
  let lo = 0.02, hi = 1.75;
  for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (legReach(m, t) > reach) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------- skier
export class Skier {
  constructor(gltfScene) {
    this.model = gltfScene;
    gltfScene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
    this.rig = new Rig(gltfScene);
    this.COM = 0.95;   // spins and flips turn about the centre of mass; on snow the body pivots at the skis
    this.offset = new THREE.Group(); this.offset.add(gltfScene);
    this.pivot = new THREE.Group(); this.pivot.add(this.offset);
    this.obj = new THREE.Group(); this.obj.add(this.pivot);
    this.pos = V(); this.vel = V(); this.up = new THREE.Vector3(0, 1, 0);
    this.events = [];
    this.p = { crouch: 0.3, tuck: 0, brake: 0, pizza: 0, skate: 0, pole: 0, air: 0, grab: 0, comp: 0, compV: 0, spread: 0,
      plantL: 0, plantR: 0, crash: 0, lean: 0, brakeYaw: 0, pitch: 0, wobble: 0, look: 0, accel: 0, pivotH: 0 };
    this.t = 0;
    this.reset(0, 8);
  }

  reset(x, z, yaw = downhillYaw(x, z)) {
    this.pos.set(x, ground(x, z), z); this.vel.set(0, 0, 0);
    this.yaw = yaw; this.visYawOff = 0; this.mode = 'ground'; this.switch = false; this.sitting = false;
    this.steer = 0; this.charge = 0; this.jumpHeld = false;
    this.spin = 0; this.spinVel = 0; this.flip = 0; this.flipVel = 0; this.airTime = 0;
    this.grabType = null; this.grabbed = new Set(); this.grabTime = {}; this.brakeSide = 1;
    this.crashT = 0; this.tumble = V(); this.tumbleQ = new THREE.Quaternion();
    this.lastSteerSign = 0; this.dist = 0; this.slip = 0; this.yawRate = 0;
    this.strideT = 0; this.poleT = 0; this.prevSpeed = 0;
    this.grind = null; this.fromRail = null; this.spinBase = 0; this.jib = null; this.bal = 0; this.powder = 0;
    this.takeoffPos = this.pos.clone(); this.takeoffYaw = yaw;
    this.up.set(0, 1, 0);
  }

  get speed() { return this.vel.length(); }
  get forward() { return V().set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }   // where the ski tips point

  // ------------------------------------------------------------ physics
  step(dt, inp) {
    this.simT = (this.simT || 0) + dt;
    if (this.mode === 'chair') return;   // riding a chairlift: main.js carries the skier
    if (this.mode === 'ground') this.groundStep(dt, inp);
    else if (this.mode === 'air') this.airStep(dt, inp);
    else if (this.mode === 'rail') this.railStep(dt, inp);
    else this.crashStep(dt, inp);
  }

  groundStep(dt, inp) {
    const n = normal(this.pos.x, this.pos.z, V());
    const f = this.forward;
    const F = f.addScaledVector(n, -f.dot(n)).normalize();
    const S = V().crossVectors(n, F).normalize();           // points to the skier's left
    const dir = this.switch ? -1 : 1;                        // riding backwards: travel is behind the tips
    const speed = this.vel.length();
    const pow = this.powder = powderAt(this.pos.x, this.pos.z);   // deep snow off the groomed run

    // riding backwards and nearly stopped: up steps you back around to face forwards
    if (this.switch && inp.up && speed < 3) { this.switch = false; this.yaw += Math.PI; this.visYawOff = wrapPi(this.visYawOff - Math.PI); }
    // what the legs are doing
    this.tucking = inp.up && speed >= POLE_BELOW && !inp.brake && !this.switch;
    this.poling = inp.up && speed >= SKATE_BELOW && speed < POLE_BELOW && !inp.brake && !this.switch;
    this.skating = inp.up && speed < SKATE_BELOW && !inp.brake && !this.switch;
    this.pizza = inp.brake && speed < PIZZA_BELOW && !this.switch;
    this.braking = inp.brake && !this.pizza;                  // hockey stop
    if (this.braking && this.p.brake < 0.05) this.brakeSide = this.steer ? Math.sign(this.steer) : (this.lastSteerSign || 1);

    // steering: quick to pivot when slow, longer arcs when fast
    this.steer = damp(this.steer, inp.steer, 9, dt);
    let rate = 1.75 - 0.035 * Math.min(speed, 26);
    if (this.tucking) rate *= 0.55;
    if (this.braking) rate *= 0.7;
    if (this.pizza) rate *= 0.75;
    rate *= 1 - 0.2 * pow;
    this.yawRate = this.steer * rate;
    this.yaw += this.yawRate * dt;
    const sgn = Math.sign(Math.round(inp.steer));
    if (sgn && sgn !== this.lastSteerSign && speed > 4 && !this.switch) this.p['plant' + (sgn > 0 ? 'L' : 'R')] = 1;
    if (sgn) this.lastSteerSign = sgn;

    // gravity along the slope
    this.vel.addScaledVector(n, -this.vel.dot(n));
    this.vel.y -= G * dt;
    this.vel.addScaledVector(n, G * n.y * dt);

    // edge grip: kill sideways motion; carving redirects speed instead of making it
    const vf = this.vel.dot(F), vs = this.vel.dot(S);
    const grip = (this.braking ? 1.6 : this.pizza ? 4 : 7.5) * (1 - 0.3 * pow);
    const vs2 = vs * Math.exp(-grip * dt);
    const lost = Math.abs(vs) - Math.abs(vs2);
    const kept = Math.max(0, this.vel.length() - lost * (this.braking ? 1 : 0.18));
    this.slip = Math.abs(vs) / Math.max(3, speed);
    this.vel.copy(F).multiplyScalar(vf).addScaledVector(S, vs2);
    const len = this.vel.length();
    if (len > 1e-4) this.vel.multiplyScalar(kept / len);

    // snow friction, air drag, braking (a pizza scrubs speed gently, a hockey stop hard)
    const k = this.tucking ? 0.0018 : 0.0042;
    // powder pushes back on the skis: a steady drag plus a part that grows with speed, so deep snow
    // holds you around 35-45 km/h on a slope where the groomer would let you run at 70
    const dec = 0.045 * G * n.y + k * speed * speed + (this.braking ? 7.5 : 0) + (this.pizza ? 2.6 + 0.25 * speed : 0) + 3.5 * this.slip
      + pow * (0.6 + 0.011 * speed * speed);
    const sp = this.vel.length();
    if (sp > 0) this.vel.multiplyScalar(Math.max(0, sp - dec * dt) / sp);

    // propulsion comes in pushes, not a steady force: skate strides, then double-pole plants
    if (this.skating) {
      this.strideT += dt * 1.7;                                   // ~1.7 strides a second
      this.vel.addScaledVector(F, 4.6 * Math.sin(this.strideT * Math.PI) ** 2 * dt);
    } else this.strideT = 0;
    if (this.poling) {
      this.poleT += dt * 1.15;
      const ph = this.poleT % 1;                                  // plant and push in the first ~40% of the cycle
      if (ph < 0.4) this.vel.addScaledVector(F, 3.4 * Math.sin(ph / 0.4 * Math.PI) * dt);
    } else this.poleT = 0;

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
    if (this.tryMount()) return;
    const n2 = normal(this.pos.x, this.pos.z, V());
    const into = this.vel.dot(n2);
    if (into < 0) this.p.compV += Math.min(3, -into * 0.9);   // the knees soak up dips and compressions
    this.vel.addScaledVector(n2, -into);
    this.dist += sp * dt;
    this.p.accel = damp(this.p.accel, (sp - this.prevSpeed) / dt * dir, 6, dt);
    this.prevSpeed = sp;
    this.checkTrees();
  }

  takeoff(inp, popped = false) {
    this.mode = 'air'; this.airTime = 0;
    this.takeoffYaw = this.yaw + this.visYawOff; this.visYawOff = 0;
    this.takeoffSwitch = this.switch;
    this.spin = 0; this.flip = 0; this.spinTarget = null; this.flipTarget = null;
    // which spin angles line the skis up with the way you're travelling (not 0 if you leave a rail sideways)
    const tv = this.vel.x * this.vel.x + this.vel.z * this.vel.z > 1 ? Math.atan2(this.vel.x, this.vel.z) : this.takeoffYaw;
    const off = wrapPi(tv - this.takeoffYaw);
    this.spinBase = off - Math.round(off / Math.PI) * Math.PI;
    this.fromRail = this.grind || null; this.grind = null;
    this.spinVel = popped ? inp.steer * SPIN_MAX * 0.55 : 0; this.flipVel = 0;   // popping while turning starts a spin
    const back = V().copy(this.pos).addScaledVector(this.vel, -0.08);
    this.kickerAir = onKicker(back.x, back.z) || onKicker(this.pos.x, this.pos.z);
    // a flip needs a fresh press in the air, so tucking into a jump with up held never flips you
    this.flipArmed = !(inp.up || inp.brake);
    this.grabbed.clear(); this.grabType = null; this.grabTime = {};
    this.takeoffPos = this.pos.clone();
    this.events.push({ type: 'takeoff' });
  }

  // let go and the rotation carries on to the next straight landing in the direction you're turning
  // the target is picked once, when you let go, so it can't run on to the next one
  settleTarget(angle, vel, step) {
    if (Math.abs(vel) < 1.2) return Math.round(angle / step) * step;
    return (vel > 0 ? Math.ceil(angle / step - 0.08) : Math.floor(angle / step + 0.08)) * step;
  }
  settle(angle, vel, target, dt) {
    const cap = Math.max(Math.abs(vel), 1.5);
    return damp(vel, clamp((target - angle) * 8, -cap, cap), 10, dt);
  }

  jibAhead() {
    for (const j of jibs) {
      const [u, v] = jibLocal(j, this.pos.x + this.vel.x * 0.3, this.pos.z + this.vel.z * 0.3);
      if (u > -0.5 && u < j.len - 1 && Math.abs(v) < 1.2 && this.pos.y > jibTop(j, Math.max(0, u)) - 0.3) return j;
    }
    return null;
  }

  airStep(dt, inp) {
    this.airTime += dt;
    this.vel.y -= G * dt;
    this.vel.multiplyScalar(1 - 0.0015 * this.vel.length() * dt);
    const tuck = inp.grab ? TUCK_BOOST : 1;
    // spin: hold left/right to rotate, release and it lines up for the landing
    if (inp.steer) { this.spinVel = damp(this.spinVel, inp.steer * SPIN_MAX * tuck, 11, dt); this.spinTarget = null; }
    else {
      if (this.spinTarget === null) {
        const j = this.jibAhead();
        if (j) {   // about to land on a box or rail: settle on the nearest quarter turn, so a 90 on is possible
          const b = wrapPi(Math.atan2(j.ux, j.uz) - this.takeoffYaw);
          this.spinTarget = b + this.settleTarget(this.spin - b, this.spinVel, Math.PI / 2);
        } else this.spinTarget = this.spinBase + this.settleTarget(this.spin - this.spinBase, this.spinVel, Math.PI);
      }
      this.spinVel = this.settle(this.spin, this.spinVel, this.spinTarget, dt);
    }
    // flips only off a park jump; up = frontflip, down = backflip
    if (!inp.up && !inp.brake) this.flipArmed = true;
    const flipIn = this.flipArmed && this.kickerAir ? (inp.up ? 1 : inp.brake ? -1 : 0) : 0;
    if (flipIn) { this.flipVel = damp(this.flipVel, flipIn * FLIP_MAX * tuck, 9, dt); this.flipTarget = null; }
    else {
      if (this.flipTarget === null) this.flipTarget = this.settleTarget(this.flip, this.flipVel, 2 * Math.PI);
      this.flipVel = this.settle(this.flip, this.flipVel, this.flipTarget, dt);
    }
    this.spin += this.spinVel * dt; this.flip += this.flipVel * dt;

    if (inp.grab) {
      if (!this.grabType) this.grabType = inp.steer > 0 ? 'Safety' : inp.steer < 0 ? 'Tail' : inp.up ? 'Japan' : 'Mute';
      this.grabTime[this.grabType] = (this.grabTime[this.grabType] || 0) + dt;
      if (this.grabTime[this.grabType] > 0.25) this.grabbed.add(this.grabType);   // a tap isn't a grab
    } else this.grabType = null;

    this.pos.addScaledVector(this.vel, dt);
    if (this.vel.y <= 0.5 && this.tryMount()) return;
    const h = ground(this.pos.x, this.pos.z);
    if (this.pos.y <= h) { this.pos.y = h; this.land(); return; }
    this.checkTrees();
  }

  // ------------------------------------------------------------ boxes and rails
  // Land your skis on a box or rail (or ride up its on-ramp) and you lock on and slide along it.
  // Skis along the feature is a 50-50; across it is a boardslide. Stay balanced (press the other way
  // from the side you're tipping toward) and you ride it out the end; tip too far and you fall off.
  tryMount() {
    for (const j of jibs) {
      if (Math.abs(this.pos.z - j.z) > j.len + 4) continue;
      if (j === this.lastJib && this.simT - this.leftJibAt < 0.6) continue;   // just came off this one
      const [u, v] = jibLocal(j, this.pos.x, this.pos.z);
      if (u < 0 || u > j.len - 0.4) continue;
      const top = jibTop(j, u), dy = this.pos.y - top;
      if (Math.abs(v) < j.half + 0.28 && dy > -0.24 && dy < 0.4) {
        const along = this.vel.dot(j.dir);
        if (along < 1.2) return false;
        // from the air you have to be coming down onto it, not still rising off a hop
        if (this.mode === 'air' && this.vel.y - j.dir.y * along / Math.max(0.2, Math.hypot(j.dir.x, j.dir.z)) * Math.hypot(j.dir.x, j.dir.z) > 0.3) continue;
        const faced = this.mode === 'air' ? this.takeoffYaw + this.spin : this.yaw + this.visYawOff;
        const railYaw = Math.atan2(j.ux, j.uz);
        const q = Math.round(wrapPi(faced - railYaw) / (Math.PI / 2));
        const slide = q % 2 !== 0;
        this.grindName = slide ? 'Boardslide' : Math.abs(q) === 2 ? 'Switch 50-50' : '50-50';
        this.tucking = this.poling = this.skating = this.pizza = this.braking = false;
        this.mode = 'rail'; this.jib = j; this.railU = u; this.railV = along;
        this.yaw = railYaw + q * Math.PI / 2; this.visYawOff = wrapPi(faced - this.yaw);
        this.switch = Math.abs(q) === 2;
        this.bal = (Math.random() - 0.5) * 0.15 + clamp(v / (j.half + 0.28), -1, 1) * 0.25; this.balV = 0; this.balNoise = 0;
        this.grindT = 0; this.spin = 0; this.flip = 0; this.flipVel = 0; this.spinVel = 0;
        this.pos.set(j.x + j.ux * u, top, j.z + j.uz * u);
        this.vel.copy(j.dir).multiplyScalar(along);
        this.p.compV += 1.5;
        this.events.push({ type: 'grind', name: this.grindName, feature: j.name });
        return true;
      }
      // rode (or dropped) into the side or end of it
      if (Math.abs(v) < j.half + 0.12 && dy < -0.24 && this.speed > 3) {
        this.pos.x -= this.vel.x * 0.02; this.pos.z -= this.vel.z * 0.02;
        this.crash('Hit the ' + j.name); return true;
      }
    }
    return false;
  }

  railStep(dt, inp) {
    const j = this.jib, slide = this.grindName === 'Boardslide';
    // slides on plastic or steel: gravity along it, a little friction, air drag
    const mu = j.type === 'box' ? 0.11 : 0.08;
    this.railV += (-G * j.dir.y - mu * G * (1 - j.dir.y * j.dir.y) - 0.004 * this.railV * this.railV) * dt;
    this.grindT += dt;
    // balance: you naturally tip off unless you correct; rails are twitchier than boxes, slides steadier than 50-50s
    const twitch = (j.type === 'rail' ? 10 : 6) * (slide ? 0.75 : 1);
    if ((this.balTimer = (this.balTimer || 0) - dt) < 0) { this.balTimer = 0.2 + Math.random() * 0.35; this.balPush = Math.random() * 2 - 1; }
    this.balNoise = damp(this.balNoise, this.balPush, 6, dt);   // the shoves you feel through your feet
    this.balV += (this.bal * 5 + this.balNoise * twitch + inp.steer * 5.0 * (this.switch ? -1 : 1)) * dt;
    this.balV *= Math.exp(-2.5 * dt);
    this.bal += this.balV * dt;
    const hz = Math.hypot(j.dir.x, j.dir.z);
    this.railU += this.railV * hz * dt;
    this.pos.set(j.x + j.ux * this.railU, jibTop(j, this.railU), j.z + j.uz * this.railU);
    this.vel.copy(j.dir).multiplyScalar(this.railV);
    const leave = (fell) => {
      this.grind = { name: this.grindName, feature: j.name, time: this.grindT, fell };
      this.lastJib = j; this.leftJibAt = this.simT;
      const side = V().set(-j.uz, 0, j.ux).multiplyScalar(this.bal > 0 ? 1 : -1);   // world left of the rail
      if (fell) this.vel.addScaledVector(side, 1.6);
      this.pos.y += 0.02;
      const popped = this.jumpHeld;
      if (popped) { this.vel.y += HOP_MIN + (HOP_MAX - HOP_MIN) * this.charge * 0.6; this.jumpHeld = false; this.charge = 0; }
      this.mode = 'ground'; this.visYawOff = 0;   // leave facing exactly the way you slid
      this.takeoff(inp, popped);
    };
    if (inp.jump) { this.charge = Math.min(1, this.charge + dt * 2.6); this.jumpHeld = true; }
    else if (this.jumpHeld) { leave(false); return; }   // pop off early
    if (this.railU >= j.len) { leave(false); return; }
    if (Math.abs(this.bal) > 1 || this.railV < 0.6) { leave(true); return; }
  }

  land() {
    const n = normal(this.pos.x, this.pos.z, V());
    const impact = Math.max(0, -this.vel.dot(n));
    const efh = impact * impact / (2 * G);
    const rel = this.spin - this.spinBase;
    const halfTurns = Math.round(rel / Math.PI), spinErr = Math.abs(rel - halfTurns * Math.PI);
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
        : (flipErr * 1.2 >= spinErr ? Math.abs(this.flip) < Math.abs(flips * 2 * Math.PI) : Math.abs(rel) < Math.abs(halfTurns * Math.PI)) ? 'Under-rotated' : 'Over-rotated'); return;
    }
    this.mode = 'ground';
    // land facing forwards or backwards, whichever is closer to the way you're moving
    const faced = this.takeoffYaw + this.spin;
    const travel = this.vel.lengthSq() > 1 ? Math.atan2(this.vel.x, this.vel.z) : faced;
    this.switch = Math.abs(wrapPi(faced - travel)) > Math.PI / 2;
    this.yaw = this.switch ? travel + Math.PI : travel;
    this.visYawOff = wrapPi(faced - this.yaw);
    const cased = where === 'cased';   // landing on the flat table jars you even when it isn't a big drop
    const fell = this.fromRail && this.fromRail.fell;
    const quality = err < 0.3 && efh < EFH_STOMP && !stillGrabbing && !cased && !fell ? 'stomped' : err > 0.65 || efh > EFH_OK || stillGrabbing || cased || fell ? 'sketchy' : 'clean';
    this.vel.addScaledVector(n, -this.vel.dot(n));
    if (this.vel.length() > 0.5) this.vel.multiplyScalar(quality === 'sketchy' ? 0.8 : quality === 'clean' ? 0.97 : 1);
    this.p.compV = Math.min(7, 1.2 + impact * 0.6);    // knees absorb the hit, then spring back
    if (quality === 'sketchy') this.p.wobble = 1;
    this.prevSpeed = this.vel.length();
    this.events.push({
      type: 'land', air: this.airTime, flips, grabs: [...this.grabbed], grind: this.fromRail,
      spin: this.fromRail ? Math.round(Math.abs(this.spin) / (Math.PI / 2)) * 90 : Math.abs(halfTurns) * 180,
      grabTime: Object.values(this.grabTime).reduce((a, b) => a + b, 0),
      switch: this.switch, fromSwitch: this.takeoffSwitch, impact, efh, quality, dist, where,
    });
  }

  crash(reason) {
    this.mode = 'crash'; this.crashT = 0; this.crashKeyHeld = true; this.crashReason = reason;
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
      this.reset(this.pos.x, this.pos.z);
      this.p.rise = 1;   // the animation stands back up from where you were lying
      this.events.push({ type: 'getup' });
    }
  }

  checkTrees() {
    const t = treeHit(this.pos.x, this.pos.z);
    if (!t || this.pos.y > ground(t.x, t.z) + (t.top ?? 7 * t.s)) return;
    const away = V().set(this.pos.x - t.x, 0, this.pos.z - t.z).normalize();
    this.pos.x = t.x + away.x * (t.r + 0.4); this.pos.z = t.z + away.z * (t.r + 0.4);
    if (this.vel.length() > 6) { this.vel.reflect(away).multiplyScalar(0.25); this.crash(t.kind || 'Tree'); }
    else this.vel.addScaledVector(away, -Math.min(0, this.vel.dot(away)));
  }

  // ------------------------------------------------------------ animation
  animate(dt, inp) {
    const p = this.p, sp = this.speed, rail = this.mode === 'rail', onSnow = this.mode === 'ground' || rail, air = this.mode === 'air', crashed = this.mode === 'crash';
    this.t += dt;

    // pose targets
    const target = {
      crouch: crashed ? 0.5 : rail ? 0.5 + Math.abs(this.bal) * 0.2 : air ? (this.grabType ? 0.95 : 0.45) : this.tucking ? 0.8 : this.braking ? 0.5 : this.pizza ? 0.42 : this.skating ? 0.38 : 0.36 + 0.1 * Math.min(1, sp / 15),
      tuck: onSnow && this.tucking ? 1 : 0,
      brake: onSnow && this.braking && sp > 1.5 ? 1 : 0,
      pizza: onSnow && this.pizza ? 1 : 0,
      skate: onSnow && this.skating ? 1 : 0,
      pole: onSnow && this.poling ? 1 : 0,
      air: air ? 1 : 0,
      grab: air && this.grabType ? 1 : 0,
      spread: air && !this.grabType ? Math.min(1, Math.abs(this.spinVel) / 4 + 0.35) : rail ? 0.55 + Math.abs(this.bal) * 0.45 : 0,
      crash: crashed ? 1 : 0,
      look: onSnow && this.switch ? 1 : 0,
    };
    for (const k in target) p[k] = damp(p[k], target[k], k === 'grab' ? 14 : 8, dt);
    p.crouch = Math.min(1, p.crouch + this.charge * 0.5 * dt * 10 * (onSnow ? 1 : 0));
    p.compV += (-140 * p.comp - 13 * p.compV) * dt;   // springy knees
    p.comp = clamp(p.comp + p.compV * dt, -0.25, 1);
    p.wobble = damp(p.wobble, 0, 2.5, dt);
    p.plantL = damp(p.plantL, 0, 4, dt); p.plantR = damp(p.plantR, 0, 4, dt);
    p.pivotH = damp(p.pivotH, air || crashed ? 1 : 0, air ? 12 : 6, dt);
    this.visYawOff = damp(this.visYawOff, 0, 6, dt);
    if (onSnow) this.grabType = null;
    p.rise = damp(p.rise || 0, 0, 4.5, dt);
    // standing still for a moment: idle (look around, shift weight, fiddle with goggles, tap a pole)
    const busy = inp && (inp.steer || inp.up || inp.brake || inp.jump || inp.grab);
    this.stillT = this.mode === 'ground' && sp < 0.4 && !busy ? (this.stillT || 0) + dt : 0;
    p.idle = damp(p.idle || 0, this.stillT > 1.2 ? 1 : 0, 2.5, dt);

    // lean into the turn from the real turning force (speed x turn rate vs gravity); backwards it mirrors
    const leanT = rail ? this.bal * 0.45 : onSnow ? clamp(Math.atan2(sp * this.yawRate * Math.min(1, sp / 6), G), -0.9, 0.9) * (this.switch ? -1 : 1) : 0;
    p.lean = damp(p.lean, leanT, 7, dt);
    p.brakeYaw = damp(p.brakeYaw, p.brake * 1.3 * this.brakeSide, 9, dt);

    // ground tilt and forward pitch of the slope under the skis
    let n;
    if (onSnow) n = normal(this.pos.x, this.pos.z, V());
    else if (air && this.vel.y < 0) n = normal(this.pos.x + this.vel.x * 0.25, this.pos.z + this.vel.z * 0.25, V());  // spotting the landing
    else n = V().set(0, 1, 0);
    this.up.lerp(n, 1 - Math.exp(-(onSnow ? 14 : 3) * dt)).normalize();
    const f = this.forward;
    const pitchT = onSnow ? Math.asin(clamp(-V().copy(f).addScaledVector(n, -f.dot(n)).normalize().y, -1, 1)) : 0;
    p.pitch = damp(p.pitch, pitchT, 10, dt);

    this.pose(dt);

    // ---- place the model
    const yawVis = air ? this.takeoffYaw + this.spin : this.yaw + this.visYawOff + p.brakeYaw;
    const q = new THREE.Quaternion().setFromUnitVectors(AY, this.up);
    q.multiply(new THREE.Quaternion().setFromAxisAngle(AY, yawVis));
    q.multiply(new THREE.Quaternion().setFromAxisAngle(AZ, -p.lean));
    if (air) q.multiply(new THREE.Quaternion().setFromAxisAngle(AX, this.flip));
    if (crashed) {
      this.tumbleQ.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.tumble.x * dt, this.tumble.y * dt, this.tumble.z * dt)));
      const lieDown = new THREE.Quaternion().setFromAxisAngle(AX, Math.min(1, this.crashT * 3) * 1.35);
      q.multiply(lieDown).multiply(this.tumbleQ);
    } else this.tumbleQ.identity();
    if (p.rise > 0.01) q.multiply(new THREE.Quaternion().setFromAxisAngle(AX, 1.35 * p.rise * p.rise));

    // in the air the body turns about its centre of mass; on snow it rolls over the skis' edges
    const h = this.COM * p.pivotH;
    const drop = crashed ? Math.min(1, this.crashT * 3) * (this.COM - 0.3) : (p.rise || 0) * p.rise * (this.COM - 0.3);
    p.sink = damp(p.sink || 0, onSnow && !rail ? (this.powder || 0) * 0.24 : 0, 6, dt);   // skis disappear into deep snow
    this.obj.position.copy(this.pos).addScaledVector(this.up, h - drop - p.sink);
    this.pivot.quaternion.copy(q);
    this.offset.position.y = -h;
  }

  pose() {
    const p = this.p, R = this.rig, t = this.t;
    const turnDip = Math.abs(p.lean) * 0.15;                         // sink low through the turn, rise between turns
    const c = clamp(p.crouch + p.comp * 0.75 + turnDip + (p.rise || 0) * 0.5 + p.pole * poleKey(this.poleT % 1).knee, 0, 1);
    const idle = p.idle || 0;
    const bump = (x, a, b) => clamp(Math.min((x - a) / 0.04, (b - x) / 0.04), 0, 1);   // 0-1 window with soft edges
    const goggles = idle * bump((t % 9) / 9, 0.55, 0.7);      // every so often, push the goggles up a bit
    const tap = idle * bump((t % 4.3) / 4.3, 0.1, 0.18);      // and knock snow off with a pole tap
    const idleLook = idle * (0.5 * Math.sin(t * 0.37) + 0.25 * Math.sin(t * 0.9 + 1));
    const a = (10 + 70 * c) * D2R;
    const upright = -p.pitch * 0.85 * (1 - p.air);                  // stand vertical on a steep slope
    const counter = p.lean * 0.45;                                  // angulation: hips and chest stay over the edges
    const breathe = Math.sin(t * 1.7) * 0.025 * (1 - Math.min(1, this.speed / 4));
    const stride = Math.sin(this.strideT * Math.PI);                // +1 left leg pushing, -1 right leg
    const plantPh = (this.poleT % 1);
    const PK = poleKey(plantPh), pw = p.pole;                          // the double-pole pose, weighted in

    // both skis stay on the snow when you lean: the inside leg bends more, the outside leg extends
    const tilt = Math.tan(clamp(Math.abs(p.lean), 0, 1.0)) * STANCE * (1 - p.air);
    const base = legReach(a, upright);
    const legBend = {};
    for (const s of ['L', 'R']) {
      const inside = (p.lean > 0) === (s === 'L');
      legBend[s] = Math.abs(p.lean) > 0.01 ? bendForReach(base + (inside ? -tilt : tilt), upright) : a;
    }

    R.set('hips', upright + pw * PK.lean * D2R * 0.25, -p.brakeYaw * 0.35 + p.skate * stride * 0.12, counter * 0.6 + p.skate * stride * 0.08 + idle * 0.05 * Math.sin(t * 0.5));
    for (const s of ['L', 'R']) {
      const side = s === 'L' ? 1 : -1;
      const al = legBend[s];
      const b = shinFor(al) * (1 - 0.45 * p.grab);
      const thighG = -al + upright - p.grab * 0.35, shinG = b + upright;
      // pizza: tails pushed out, tips together, on the inside edges.  skate: tips apart, pushing leg out to the side
      const push = p.skate * Math.max(0, stride * side);
      const spread = p.pizza * 0.16 + p.skate * (0.06 + push * 0.32);
      const toe = -p.pizza * 0.5 + p.skate * 0.32;              // + turns the tip outward
      R.set('thigh_' + s, thighG - upright, side * toe * 0.4, side * (0.04 + spread) - counter * 0.6);
      R.set('shin_' + s, shinG - thighG, 0, 0);
      R.set('foot_' + s, -shinG, side * toe * 0.6, side * (p.pizza * 0.2 - spread * 0.5));
    }

    // upper body: leans forward, rocks with speed changes, twists to look where you're going
    const lean = (30 + 16 * c + 16 * p.tuck - 14 * p.grab + pw * (PK.lean - 6)) * D2R - clamp(p.accel * 0.015, -0.12, 0.12);
    const lookSide = this.lastSteerSign || 1;
    const look = p.look * lookSide;                                  // riding backwards: look over your shoulder
    const turnLook = this.steer * 0.28 * (1 - p.air) * (this.switch ? 0 : 1);
    R.set('spine', lean * 0.55 + breathe, -p.brakeYaw * 0.3 + look * 0.35 + turnLook * 0.3, counter * 0.4 - p.skate * stride * 0.05);
    R.set('chest', lean * 0.45 + breathe, -p.brakeYaw * 0.25 + look * 0.35 + turnLook * 0.3, counter * 0.2);
    R.set('neck', -lean * 0.45, look * 0.35 + turnLook * 0.4 + idleLook * 0.4, 0);
    R.set('head', -lean * 0.5 + goggles * 0.15, p.brakeYaw * 0.2 + look * 0.45 + turnLook * 0.5 + idleLook * 0.5, -counter * 0.3);

    // arms: poles forward, balance against the lean, swing with strides, plant on turns and when poling
    for (const s of ['L', 'R']) {
      const side = s === 'L' ? 1 : -1, plant = p['plant' + s];
      const inside = (p.lean > 0) === (s === 'L');
      const grabArm = p.grab * (this.grabSide(s) ? 1 : 0);
      const sway = Math.sin(t * 1.9 + side) * 0.04 + (inside ? -1 : 1) * Math.abs(p.lean) * 0.25;
      const swing = -p.skate * stride * side * 0.55;                // arms swing against the legs
      // poling: the keyed arm swing, measured against the trunk (which is leaning forward)
      const poleArm = pw * (PK.ua + (PK.lean - 6) * D2R * 0.6);
      const g = s === 'R' ? goggles : 0, tp = s === 'L' ? tap : 0;
      const fwd = (-(30 + 18 * p.tuck + 22 * plant) * D2R + swing) * (1 - p.pole) + poleArm - sway * 0.3 - g * 1.0 - tp * 0.35;
      const out = side * ((20 - 8 * p.tuck + 45 * p.spread - 13 * pw) * D2R + sway);
      R.set('clavicle_' + s, 0, 0, side * (p.spread * 0.15));
      R.set('upperarm_' + s, fwd * (1 - grabArm) - grabArm * 0.55, 0, out * (1 - grabArm) + side * grabArm * (this.grabType === 'Tail' ? 0.25 : -0.1));
      R.set('forearm_' + s, (-(30 + 52 * p.tuck - 25 * plant) * D2R * (1 - pw) + pw * PK.fa) * (1 - grabArm) - grabArm * 0.1 - g * 2.1 + tp * 0.3, 0, -side * 0.1 * p.tuck);
      R.set('hand_' + s, (12 + 10 * plant) * D2R + g * 2.4, 0, 0);
    }
    if (p.wobble > 0.02) {    // arms windmill after a sketchy landing
      const w = p.wobble;
      R.set('upperarm_L', -0.6 + Math.sin(t * 14) * 0.7 * w, 0, 0.4 + 0.8 * w);
      R.set('upperarm_R', -0.6 + Math.sin(t * 13 + 2) * 0.7 * w, 0, -0.4 - 0.8 * w);
    }
    if (p.crash > 0.01) {
      R.set('upperarm_L', -1.2 + Math.sin(t * 9) * 0.8 * p.crash, 0, 0.9);
      R.set('upperarm_R', -1.0 + Math.sin(t * 8 + 1) * 0.8 * p.crash, 0, -0.9);
    }

    if (this.sitting) {   // on a chairlift: sat back, skis dangling off the footrest, looking around
      const swing = Math.sin(t * 0.8) * 0.06, gaze = 0.6 * Math.sin(t * 0.23) + 0.3 * Math.sin(t * 0.61 + 2);
      R.set('hips', 0, 0, 0);
      for (const s of ['L', 'R']) {
        const side = s === 'L' ? 1 : -1, k = s === 'L' ? swing : -swing;
        R.set('thigh_' + s, -1.45, 0, side * 0.07);
        R.set('shin_' + s, 1.3 + k, 0, 0);
        R.set('foot_' + s, 0.15 - k, 0, 0);
        R.set('clavicle_' + s, 0, 0, 0);
        R.set('upperarm_' + s, -0.35, 0, side * 0.2);
        R.set('forearm_' + s, -1.0, 0, 0);
        R.set('hand_' + s, 0.2, 0, 0);
      }
      R.set('spine', -0.08, gaze * 0.15, 0); R.set('chest', 0.04, gaze * 0.15, 0);
      R.set('neck', 0.05, gaze * 0.3, 0); R.set('head', 0.1, gaze * 0.4, 0);
      this.model.position.set(0, 0, 0);
      return;
    }
    // keep the boots on the skis' contact plane while the legs fold (fully on the ground, partly in the air)
    const mid = R.ankleMid(), stick = 1 - p.air * 0.75;
    this.model.position.set(0, (R.restAnkle.y - mid.y) * stick, (R.restAnkle.z - mid.z) * stick);
    // poling: point each pole at its tip on the snow beside the boot (or along its swing when it's off the snow)
    if (pw > 0.01 && p.crash < 0.01 && p.wobble < 0.02) {
      for (const sd of ['L', 'R']) {
        const side = sd === 'L' ? 1 : -1;
        if (PK.tip) {
          const g = R.pos('hand_' + sd);
          // the model's feet sit at its origin, lifted by the offset above; the tip goes in just outside the ski
          _vb.set(side * 0.34, PK.tip[1] - this.model.position.y, PK.tip[0] - this.model.position.z).sub(g).normalize();
        } else _vb.set(side * 0.12, PK.dir[1], PK.dir[0]).normalize();
        R.aimPole(sd, _vb.clone(), pw);
      }
    } else if (p.skate > 0.01 && p.crash < 0.01) {   // skating: poles angled back along the stride, tips near the snow
      for (const sd of ['L', 'R']) {
        const side = sd === 'L' ? 1 : -1, sw = -stride * side;   // + while this arm swings forward
        R.aimPole(sd, _vb.set(side * 0.14, -1, -0.35 - 0.3 * sw).normalize().clone(), p.skate * 0.9);
      }
    }
  }

  grabSide(s) {
    if (!this.grabType) return false;
    return this.grabType === 'Safety' ? s === 'L' : this.grabType === 'Japan' ? true : this.grabType === 'Tail' ? s === 'R' : s === 'R';
  }

  // ski contact points for tracks and spray: [left ski, right ski, ski direction, left vector, toe-in]
  skiPoints() {
    const yaw = this.yaw + this.p.brakeYaw + this.visYawOff;
    const f = V().set(Math.sin(yaw), 0, Math.cos(yaw));
    const s = V().set(f.z, 0, -f.x);
    const w = STANCE + this.p.pizza * 0.12 + this.p.skate * 0.1;
    return [V().copy(this.pos).addScaledVector(s, w), V().copy(this.pos).addScaledVector(s, -w), f, s];
  }
}

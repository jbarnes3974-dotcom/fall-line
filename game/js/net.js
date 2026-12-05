// Multiplayer: share your skier with everyone else on the same mountain, and show theirs.
//
// Each game runs its own physics. About 15 times a second it sends the server a compact snapshot of the
// skier as drawn (where it is, how it's turned, and the pose numbers the animation uses); the server
// passes everyone's snapshots on. Other skiers are drawn a tenth of a second in the past, blending
// between the two snapshots either side of that moment, so they move smoothly even though the updates
// arrive in lumps.
import * as THREE from 'three';
import { Skier } from './skier.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { KITS, dress } from './npc.js';

// The server for the published game. Empty means offline until one is deployed; ?server=ws://... overrides.
export const DEFAULT_SERVER = '';

const SEND_HZ = 15, DELAY = 0.12, STALE = 20;   // seconds: drawn this far behind; dropped after this long silent
const POSE = ['crouch', 'tuck', 'brake', 'pizza', 'skate', 'pole', 'air', 'grab', 'comp', 'spread', 'crash', 'lean', 'brakeYaw',
  'pitch', 'look', 'rise', 'idle', 'wobble', 'accel'];
const GRABS = [null, 'Safety', 'Japan', 'Tail', 'Mute', 'Truck'];
// snapshot layout: [time, x, y, z, qx, qy, qz, qw, offsetY, speed, ...POSE, strideT, poleT, steer, flags, grab, yaw]
const I_POSE = 10, I_STRIDE = I_POSE + POSE.length, I_POLE = I_STRIDE + 1, I_STEER = I_POLE + 1, I_FLAGS = I_STEER + 1, I_GRAB = I_FLAGS + 1, I_YAW = I_GRAB + 1;
const r2 = x => Math.round(x * 100) / 100, r4 = x => Math.round(x * 1e4) / 1e4;

export function playerName() {
  try { return localStorage.getItem('fall-line-name') || ''; } catch (e) { return ''; }
}
export function setPlayerName(n) { try { localStorage.setItem('fall-line-name', n); } catch (e) {} }
export function playerKit() { try { const k = parseInt(localStorage.getItem('fall-line-kit'), 10); return k >= 0 && k < KITS.length ? k : 0; } catch (e) { return 0; } }
export function setPlayerKit(k) { try { localStorage.setItem('fall-line-kit', String(k)); } catch (e) {} }

function snapshot(sk, now) {
  const o = sk.obj.position, q = sk.pivot.quaternion, p = sk.p;
  const d = [Math.round(now * 1000) % 1e8, r2(o.x), r2(o.y), r2(o.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w), r2(sk.offset.position.y), r2(sk.speed)];
  for (const k of POSE) d.push(r4(p[k] || 0));
  d.push(r4(sk.strideT % 1000), r4(sk.poleT % 1000), r2(sk.steer || 0),
    (sk.switch ? 1 : 0) | (sk.sitting ? 2 : 0) | (sk.obj.visible ? 4 : 0) | ((sk.lastSteerSign || 1) > 0 ? 8 : 0),
    Math.max(0, GRABS.indexOf(sk.grabType)), r4(sk.yaw));
  return d;
}

function nameTag(text) {
  const c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = 256; c.height = 64;
  g.font = '500 30px "Inter Tight", system-ui, sans-serif';
  const w = Math.min(240, g.measureText(text).width + 28);
  g.fillStyle = 'rgba(8,14,24,0.55)';
  g.beginPath(); g.roundRect((256 - w) / 2, 10, w, 44, 22); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 33, 220);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.renderOrder = 10; s.center.set(0.5, 0);
  return s;
}

class Remote {
  constructor(id, name, kit, template, scene) {
    this.id = id; this.name = name; this.buf = []; this.heard = 0;
    const model = cloneSkinned(template);
    dress(model, KITS[kit] || KITS[0]);
    this.sk = new Skier(model);
    this.sk.obj.visible = false;
    this.tag = nameTag(name);
    scene.add(this.sk.obj); scene.add(this.tag);
  }
  push(d, localNow) {
    // keep the snapshots in send order; the clock offset maps the sender's clock onto ours (the smallest
    // gap seen is the fastest delivery, so it's the best estimate)
    const off = localNow - d[0] / 1000;
    this.off = this.off == null ? off : Math.min(this.off + 0.0005, off);   // drifts up slowly in case the clocks wander
    if (this.buf.length && d[0] <= this.buf[this.buf.length - 1][0]) return;
    this.buf.push(d); if (this.buf.length > 30) this.buf.shift();
    this.heard = localNow;
  }
  update(localNow, dt, camPos) {
    const sk = this.sk, buf = this.buf;
    if (!buf.length) return;
    const t = (localNow - this.off - DELAY) * 1000;
    let a = buf[0], b = buf[0];
    for (let i = 0; i < buf.length - 1; i++) if (buf[i][0] <= t) { a = buf[i]; b = buf[i + 1]; }
    if (t >= buf[buf.length - 1][0]) a = b = buf[buf.length - 1];
    let u = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 1;
    // a respawn or a ride to the top: jump there, don't slide
    if (Math.hypot(b[1] - a[1], b[3] - a[3]) > 40) u = 1;
    const L = i => a[i] + (b[i] - a[i]) * u;
    sk.obj.position.set(L(1), L(2), L(3));
    const qa = new THREE.Quaternion(a[4], a[5], a[6], a[7]), qb = new THREE.Quaternion(b[4], b[5], b[6], b[7]);
    sk.pivot.quaternion.copy(qa.slerp(qb, u));
    sk.offset.position.y = L(8);
    sk.vel.set(L(9), 0, 0);   // pose() only reads the speed
    POSE.forEach((k, j) => { sk.p[k] = L(I_POSE + j); });
    const cyc = i => Math.abs(b[i] - a[i]) > 2 ? b[i] : L(i);   // the stride and pole cycles restart from 0
    sk.strideT = cyc(I_STRIDE); sk.poleT = cyc(I_POLE); sk.steer = L(I_STEER);
    const f = b[I_FLAGS];
    sk.switch = !!(f & 1); sk.sitting = !!(f & 2); sk.lastSteerSign = f & 8 ? 1 : -1;
    sk.grabType = GRABS[b[I_GRAB]] || null; sk.yaw = b[I_YAW]; sk.visYawOff = 0;
    sk.t += dt;
    sk.pose();
    sk.obj.visible = !!(f & 4);
    // the name tag floats above the head, a constant size on screen, fading out with distance
    const dist = camPos.distanceTo(sk.obj.position);
    this.tag.visible = sk.obj.visible && dist < 600;
    this.tag.position.copy(sk.obj.position); this.tag.position.y += 1.95 + dist * 0.006;
    const s = Math.max(0.35, dist * 0.08);
    this.tag.scale.set(s * 2, s * 0.5, 1);
    this.tag.material.opacity = Math.min(1, 1.6 - dist / 400);
  }
  dispose(scene) {
    scene.remove(this.sk.obj); scene.remove(this.tag);
    this.tag.material.map.dispose(); this.tag.material.dispose();
  }
}

export class Net {
  // map: the room (one per mountain); template: the loaded skier scene to clone for other players
  constructor({ scene, template, map, onChange }) {
    this.scene = scene; this.template = template; this.map = map; this.onChange = onChange || (() => {});
    this.remotes = new Map(); this.sendT = 0; this.ws = null; this.retry = 1; this.status = 'off';
    const q = new URLSearchParams(location.search);
    this.server = q.get('server') || DEFAULT_SERVER;
    this.enabled = !!this.server && q.get('online') !== '0';
    this.events = [];
    if (this.enabled) this.connect();
  }
  get count() { return this.remotes.size; }

  connect() {
    if (!this.enabled) return;
    const url = `${this.server.replace(/\/$/, '')}/room/${encodeURIComponent(this.map)}?name=${encodeURIComponent(playerName() || 'Skier')}&kit=${playerKit()}`;
    let ws;
    try { ws = new WebSocket(url); } catch (e) { this.later(); return; }
    this.ws = ws; this.status = 'connecting'; this.onChange();
    ws.onopen = () => { this.retry = 1; this.status = 'online'; this.onChange(); };
    ws.onmessage = ev => this.onMessage(ev.data);
    ws.onclose = () => { if (this.ws !== ws) return; this.ws = null; this.clear(); this.status = 'offline'; this.onChange(); this.later(); };
    ws.onerror = () => {};
  }
  later() { clearTimeout(this.rt); this.rt = setTimeout(() => this.connect(), this.retry * 1000); this.retry = Math.min(30, this.retry * 2); }
  // reconnect, e.g. after the player changes their name
  restart() { if (this.ws) { const w = this.ws; this.ws = null; w.close(); } this.clear(); this.retry = 1; this.connect(); }

  onMessage(data) {
    let m; try { m = JSON.parse(data); } catch (e) { return; }
    const now = performance.now() / 1000;
    if (m.t === 'welcome') { this.id = m.id; for (const p of m.players) this.add(p.id, p.name, p.kit); }
    else if (m.t === 'join') { this.add(m.id, m.name, m.kit); this.events.push({ k: 'join', name: m.name }); }
    else if (m.t === 'leave') { const r = this.remotes.get(m.id); if (r) { this.events.push({ k: 'leave', name: r.name }); r.dispose(this.scene); this.remotes.delete(m.id); this.onChange(); } }
    else if (m.t === 's') for (const [id, d] of m.p) { const r = this.remotes.get(id); if (r && Array.isArray(d) && d.length > I_YAW) r.push(d, now); }
    else if (m.t === 'e') { const r = this.remotes.get(m.id); if (r) this.events.push({ k: m.k, v: m.v, name: r.name, at: r.sk.obj.position.clone() }); }
  }
  add(id, name, kit) {
    if (this.remotes.has(id) || id === this.id) return;
    this.remotes.set(id, new Remote(id, name, kit | 0, this.template, this.scene));
    this.onChange();
  }
  clear() { for (const r of this.remotes.values()) r.dispose(this.scene); this.remotes.clear(); }

  // a one-off event for the others (e.g. a landed trick)
  emit(k, v = 0) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'e', k, v })); }

  // every frame: send your snapshot at SEND_HZ while live, and move everyone else
  update(dt, skier, live, camPos) {
    const now = performance.now() / 1000;
    this.sendT -= dt;
    if (live && skier && this.ws && this.ws.readyState === 1 && this.sendT <= 0) {
      this.sendT = 1 / SEND_HZ;
      this.ws.send(JSON.stringify({ t: 's', d: snapshot(skier, now) }));
    }
    for (const [id, r] of this.remotes) {
      if (r.heard && now - r.heard > STALE) { r.sk.obj.visible = false; r.tag.visible = false; continue; }
      r.update(now, dt, camPos);
    }
  }
}

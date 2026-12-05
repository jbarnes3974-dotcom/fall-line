import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildWorld, buildPark, buildSky, ground, runCenter, START_Z, END_Z, SUN_DIR, debug, LIFT_X, PARK_Z0, MOGULS, CB, RESORT, parkStarts } from './world.js';
import { buildCB } from './cbscene.js';
import { Skier } from './skier.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { buildProps } from './props.js';
import { Crowd, KITS, KIT_SWATCH, dress } from './npc.js';
import { buildCourse, fmtTime, COURSE } from './course.js';
import { Challenges, CHALLENGES } from './challenges.js';
import { Sound } from './audio.js';
import { Weather } from './weather.js';
import { Net, playerName, setPlayerName, playerKit, setPlayerKit } from './net.js';
import { MAP } from './world.js';

const $ = id => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---------------------------------------------------------------- renderer + scene
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));   // adjusted on the fly by adaptQuality()
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
$('view').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const HORIZON = new THREE.Color(0xd3e2f0);
scene.fog = new THREE.Fog(HORIZON, 120, 2600);
const sky = buildSky(); scene.add(sky);

// reflections on the helmet and lens come from the sky itself
{
  const pm = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene();
  envScene.add(buildSky());
  const snowFloor = new THREE.Mesh(new THREE.CircleGeometry(5000, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe6edf5 }));
  snowFloor.position.y = -10; envScene.add(snowFloor);
  scene.environment = pm.fromScene(envScene, 0.04).texture;
  scene.environmentIntensity = 0.55;
}

const hemi = new THREE.HemisphereLight(0xc4d8f2, 0xf4efe6, 1.35); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0da, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 400 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

buildWorld(scene);
// the real mountain (?map=cb) or the practice hill with its park, course and other skiers
const cbs = CB ? buildCB(scene, CB) : null;
if (CB) buildPark(scene);
const props = CB ? null : buildProps(scene);
const course = CB ? null : buildCourse(scene);
const weather = new Weather({ scene, sky, sun, hemi, renderer, sunDir: SUN_DIR, far: CB ? 9000 : 2600 });

const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 12000);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
});

// ---------------------------------------------------------------- input (keyboard + gamepad)
const keys = new Set();
const GAME_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyA', 'KeyD', 'KeyW', 'KeyS', 'ShiftLeft', 'ShiftRight', 'KeyJ', 'KeyK'];
addEventListener('keydown', e => {
  if (e.target && e.target.tagName === 'INPUT') return;   // typing your name
  if (GAME_KEYS.includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyR' && state === 'ride') respawn();
  if (e.code === 'KeyC') camFar = !camFar;
  if (e.code === 'KeyT') { showTricks = !showTricks; toast(showTricks ? 'Trick names on' : 'Trick names off'); }
  if (e.code === 'KeyM') { sound.muted = !sound.muted; toast(sound.muted ? 'Sound off' : 'Sound on'); }
  if (e.code === 'Escape' || e.code === 'KeyP') togglePause();
  if ((e.code === 'Enter' || e.code === 'Space') && state !== 'ride') start();
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); if (state === 'ride') togglePause(); });

// touch: drag on the left half to steer (how far you drag is how hard you turn), buttons on the right
const touch = { steer: 0, up: false, brake: false, jump: false, grab: false };
if (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window) document.body.classList.add('touch');
if (document.body.classList.contains('touch')) { const h = document.querySelector('.maphint'); if (h) h.textContent = 'Tap any trail on the map to drop in there.'; }
{
  const pad = $('pad'), ring = pad.querySelector('.ring'), knob = pad.querySelector('.knob');
  let id = null, x0 = 0;
  pad.addEventListener('pointerdown', e => {
    id = e.pointerId; x0 = e.clientX; try { pad.setPointerCapture(id); } catch (err) {} pad.classList.add('on');
    const r = pad.getBoundingClientRect(); ring.style.left = (e.clientX - r.left) + 'px'; ring.style.top = (e.clientY - r.top) + 'px'; knob.style.transform = '';
    pad.querySelector('.tip').style.display = 'none';
  });
  pad.addEventListener('pointermove', e => {
    if (e.pointerId !== id) return;
    const dx = clamp(e.clientX - x0, -55, 55);
    touch.steer = clamp(-dx / 45, -1, 1);
    knob.style.transform = `translateX(${dx}px)`;
  });
  const end = e => { if (e.pointerId !== id) return; id = null; touch.steer = 0; pad.classList.remove('on'); };
  pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
  for (const [bid, key] of [['tUp', 'up'], ['tDown', 'brake'], ['tJump', 'jump'], ['tGrab', 'grab']]) {
    const b = $(bid);
    const set = v => e => { e.preventDefault(); touch[key] = v; b.classList.toggle('down', v); if (v) { sound.init(); sound.resume(); if (state === 'ready') start(); } };
    b.addEventListener('pointerdown', set(true)); b.addEventListener('pointerup', set(false));
    b.addEventListener('pointercancel', set(false)); b.addEventListener('pointerleave', set(false));
  }
  $('tPause').addEventListener('click', () => togglePause());
}
function readInput() {
  if (sim.input) return sim.input;
  const k = c => keys.has(c);
  const inp = {
    steer: (k('ArrowLeft') || k('KeyA') ? 1 : 0) - (k('ArrowRight') || k('KeyD') ? 1 : 0) || touch.steer,
    up: k('ArrowUp') || k('KeyW') || touch.up, brake: k('ArrowDown') || k('KeyS') || touch.brake,
    jump: k('Space') || k('KeyK') || touch.jump, grab: k('ShiftLeft') || k('ShiftRight') || k('KeyJ') || touch.grab,
  };
  const pad = navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) : null;
  if (pad) {
    const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0, btn = i => pad.buttons[i]?.pressed;
    if (Math.abs(ax) > 0.2) inp.steer = -ax;
    inp.up ||= ay < -0.5 || btn(7); inp.brake ||= ay > 0.5 || btn(6);
    inp.jump ||= btn(0); inp.grab ||= btn(2) || btn(5);
    if (btn(9) && state !== 'ride') start();
    if (btn(3) && state === 'ride' && !padY) respawn();
    padY = btn(3);
  }
  return inp;
}
let padY = false;
// controller rumble: a short jolt scaled by how hard you hit (landings, crashes, rails)
function rumble(strong, weak, ms) {
  try {
    const pad = [...navigator.getGamepads()].find(Boolean);
    pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: Math.min(1, strong), weakMagnitude: Math.min(1, weak) });
  } catch (e) {}
}

// ---------------------------------------------------------------- effects: tracks and spray
const TRACK_MAX = 5000;
const trackGeo = new THREE.BufferGeometry();
trackGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRACK_MAX * 4 * 3), 3));
{ const nrm = new Float32Array(TRACK_MAX * 4 * 3); for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1; trackGeo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3)); }
{
  const idx = new Uint32Array(TRACK_MAX * 6);
  for (let i = 0; i < TRACK_MAX; i++) idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 1, i * 4 + 2, i * 4 + 3], i * 6);
  trackGeo.setIndex(new THREE.BufferAttribute(idx, 1));
}
trackGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TRACK_MAX * 4 * 3).fill(1), 3));
const tracks = new THREE.Mesh(trackGeo, new THREE.MeshLambertMaterial({ vertexColors: true, color: 0xa3b5cc, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
tracks.frustumCulled = false; tracks.receiveShadow = true;
scene.add(tracks);
let trackHead = 0, lastTrack = null;

// both skis cut a line; a hockey stop scrapes one wide band. Returns the new last contact points.
function laySkiTracks(sk, prev) {
  if (sk.mode !== 'ground') return null;
  const [a, b] = sk.skiPoints();
  const pow = sk.powder || 0;   // in powder the skis cut a deep trench that reads darker and wider
  const skid = sk.p.brake > 0.3, tw = 0.05 + sk.p.pizza * 0.05 + pow * 0.09, shade = 1 - pow * 0.22;
  if (!prev) return [a, b];
  if (a.distanceTo(prev[0]) <= 0.5) return prev;
  if (a.distanceTo(prev[0]) < 4) { addTrack(prev[0], a, skid ? 0.28 : tw, shade); if (!skid) addTrack(prev[1], b, tw, shade); }
  return [a, b];
}
function addTrack(a, b, w, shade = 1) {
  const P = trackGeo.attributes.position, i = trackHead % TRACK_MAX;
  const d = new THREE.Vector3().subVectors(b, a); d.y = 0;
  if (d.lengthSq() < 1e-4) return;
  d.normalize();
  const sx = d.z * w, sz = -d.x * w;
  const put = (k, p, s) => P.setXYZ(i * 4 + k, p.x + sx * s, ground(p.x + sx * s, p.z + sz * s) + 0.025, p.z + sz * s);
  put(0, a, 1); put(1, a, -1); put(2, b, 1); put(3, b, -1);
  const C = trackGeo.attributes.color;
  for (let k = 0; k < 4; k++) C.setXYZ(i * 4 + k, shade, shade, shade * 1.02);
  P.needsUpdate = true; C.needsUpdate = true; trackHead++;
}

const SPRAY = 900;
const sprayGeo = new THREE.BufferGeometry();
const sprayPos = new Float32Array(SPRAY * 3).fill(-9999), sprayVel = new Float32Array(SPRAY * 3), sprayLife = new Float32Array(SPRAY);
sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
const dot = document.createElement('canvas'); dot.width = dot.height = 64;
{ const g = dot.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); }
const spray = new THREE.Points(sprayGeo, new THREE.PointsMaterial({ size: 0.32, map: new THREE.CanvasTexture(dot), transparent: true, depthWrite: false, color: 0xf6f9ff, opacity: 0.9 }));
spray.frustumCulled = false; scene.add(spray);
let sprayHead = 0;
function emit(p, v, n, spread = 1.2) {
  for (let k = 0; k < n; k++) {
    const i = sprayHead++ % SPRAY;
    sprayPos.set([p.x + (Math.random() - 0.5) * 0.3, p.y + 0.05, p.z + (Math.random() - 0.5) * 0.3], i * 3);
    sprayVel.set([v.x + (Math.random() - 0.5) * spread, v.y + Math.random() * spread, v.z + (Math.random() - 0.5) * spread], i * 3);
    sprayLife[i] = 0.5 + Math.random() * 0.5;
  }
}
function updateSpray(dt) {
  for (let i = 0; i < SPRAY; i++) {
    if (sprayLife[i] <= 0) continue;
    sprayLife[i] -= dt;
    if (sprayLife[i] <= 0) { sprayPos[i * 3 + 1] = -9999; continue; }
    sprayVel[i * 3 + 1] -= 7 * dt;
    for (let a = 0; a < 3; a++) { sprayVel[i * 3 + a] *= 1 - 1.8 * dt; sprayPos[i * 3 + a] += sprayVel[i * 3 + a] * dt; }
  }
  sprayGeo.attributes.position.needsUpdate = true;
}

// ---------------------------------------------------------------- sound (all synthesised, see audio.js)
const sound = new Sound();

// ---------------------------------------------------------------- HUD
let showTricks = true;
let toastTimer = 0;
function toast(text, sub = '', ms = 1600) {
  const el = $('callout');
  el.querySelector('b').textContent = text;
  el.querySelector('small').textContent = sub;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('on', 'pop');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on', 'pop'), ms);
}
function trickName(e) {
  const parts = [];
  if (e.grind) parts.push(`${e.grind.name} (${e.grind.feature}, ${e.grind.time.toFixed(1)} s)`);
  if (e.flips) parts.push(e.flips > 0 ? 'Frontflip' : 'Backflip');
  if (e.spin >= (e.grind ? 90 : 180)) parts.push(e.grind ? e.spin + ' out' : String(e.spin));
  if (e.grabs.length) parts.push(e.grabs.join(' to ') + ' grab');
  if (!parts.length) parts.push(e.air > 1.0 ? 'Big air' : 'Straight air');
  if (e.grind && e.grind.fell) parts[0] += ', fell off';
  if (e.fromSwitch) parts.unshift('Switch');
  return parts.join(' · ') + (e.switch && !e.fromSwitch ? ', riding switch' : '');
}
// challenges: a small note slides up from the bottom when one is ticked
let noteTimer = 0, raceHide = 0;
function note(text) {
  const el = $('note'); el.textContent = text; el.classList.add('on');
  clearTimeout(noteTimer); noteTimer = setTimeout(() => el.classList.remove('on'), 3200);
}
const challenges = new Challenges((c, n, of) => { note(`Challenge done: ${c.name}  ·  ${n}/${of}`); sound.ding('stomped'); renderChallenges(); });
function renderChallenges() {
  const ul = $('chal'); if (!ul) return;
  ul.innerHTML = '';
  for (const c of CHALLENGES) { const li = document.createElement('li'); li.textContent = c.name; if (challenges.done.has(c.id)) li.className = 'done'; ul.appendChild(li); }
  $('chalCount').textContent = `${challenges.count}/${CHALLENGES.length}`;
  const b = course?.state.best; $('gsBest').textContent = b ? fmtTime(b) : 'none yet';
}
renderChallenges();
// points: time in the air and distance, plus rotation and grabs held, scaled by how you landed
let runScore = 0, chain = 0, lastLandAt = -99, best = 0;
try { best = +localStorage.getItem('fall-line-best') || 0; } catch (e) {}
function scoreTrick(e, now) {
  let pts = e.air * 60 + e.dist * 4 + (e.spin / 180) * 150 + Math.abs(e.flips) * 350 + Math.min(1.2, e.grabTime) * 220;
  if (e.grind) pts += e.grind.time * 260 * (e.grind.name === '50-50' ? 1 : 1.25) + (e.grind.feature === 'rail' ? 60 : 0);
  if (e.where === 'sweet') pts += 80;
  pts *= { stomped: 1.3, clean: 1, sketchy: 0.5 }[e.quality];
  chain = e.quality !== 'sketchy' && now - lastLandAt < 9 ? chain + 1 : 0;   // keep landing tricks to build a combo
  lastLandAt = now;
  const mult = Math.min(3, 1 + 0.25 * chain);
  pts = Math.round(pts * mult / 5) * 5;
  runScore += pts;
  if (pts > best) { best = pts; try { localStorage.setItem('fall-line-best', best); } catch (err) {} }
  return { pts, mult };
}

// ---------------------------------------------------------------- game state
let skier = null, state = 'loading', camFar = false;
const camDir = new THREE.Vector3(0, 0, 1), camPos = new THREE.Vector3(), camLook = new THREE.Vector3();

// on Crested Butte you start (and press R to return) at the top of the last lift you rode
const newRun = () => ({ vert: 0, dist: 0, top: 0, t: 0, lastY: null });
// every named trail you've skied (at least 150 m of it) and every lift you've ridden, kept between visits
const CB_TRAILS = CB ? [...new Set(CB.meta.pistes.filter(p => p.name).map(p => p.name))] : [];
const DONE_KEY = RESORT && RESORT.id !== 'cb' ? 'fall-line-' + RESORT.id : 'fall-line-cb';
const cbDone = (() => { try { const o = JSON.parse(localStorage.getItem(DONE_KEY) || '{}'); return { trails: new Set(o.trails || []), lifts: new Set(o.lifts || []) }; } catch (e) { return { trails: new Set(), lifts: new Set() }; } })();
const saveDone = () => { try { localStorage.setItem(DONE_KEY, JSON.stringify({ trails: [...cbDone.trails], lifts: [...cbDone.lifts] })); } catch (e) {} };
const trailMetres = new Map();
let cbRun = newRun(), cbDay = { runs: 0, vert: 0, dist: 0, top: 0 };
let cbSpot = null;   // a spot picked on the trail map: the next respawn goes there
let cbLift = CB ? Math.max(0, cbs.lifts.findIndex(l => RESORT.start.test(l.L.name))) : 0;
function respawn(z = START_Z, dx = 0) {
  if (chair) leaveChair();
  if (CB) cbRun = newRun();
  runScore = 0; chain = 0;
  if ($('score')) { $('score').textContent = '0'; $('combo').textContent = ''; }
  if (CB && cbPark >= 0) { const p = parkStarts[cbPark]; skier.reset(p.x, p.z, p.yaw); }
  else if (CB && cbSpot) { skier.reset(cbSpot.x, cbSpot.z, cbSpot.yaw); cbSpot = null; }
  else if (CB) { const sp = CB.spawn(cbs.lifts[cbLift].L); skier.reset(sp.x, sp.z); }
  else skier.reset(runCenter(z) + dx + (net && net.enabled && !dx ? (Math.random() - 0.5) * 16 : 0), z);   // online: don't all land on one spot
  lastTrack = null;
  course?.reset(); challenges.resetRun(); $('race').classList.remove('on');
  snapCamera();
}
function snapCamera() {
  camDir.copy(skier.forward);
  camPos.copy(skier.pos).addScaledVector(camDir, -7).add(new THREE.Vector3(0, 3, 0));
  camLook.copy(skier.pos);
}
function start() {
  if (state === 'loading') return;
  sound.init(); sound.resume();
  $('intro').hidden = true; $('pause').hidden = true;
  state = 'ride'; last = performance.now(); document.body.classList.add('riding');
}
function togglePause() {
  if (state === 'ride') { state = 'paused'; renderChallenges(); drawTrailMap(); if (CB) $('day').textContent = dayText(); $('pause').hidden = false; document.body.classList.remove('riding'); }
  else if (state === 'paused') start();
}
if (CB) {   // intro card for the real mountain
  document.body.classList.add('cb'); $('unit').textContent = 'mph';
  const orig = RESORT.id === 'kestrel';   // our own resort, on real ground
  $('introTag').textContent = orig ? 'Our own resort on a real Colorado mountainside. To ride a lift, stop beside it at the bottom.' : 'The real terrain, trails and lifts. To ride a lift, stop beside it at the bottom.';
  $('where').textContent = RESORT.where;
  document.querySelector('#intro .sub').textContent = `${orig ? 'Kestrel Ridge is made up: the ground is a real, undeveloped Colorado mountainside (USGS elevation data), and the trails, lifts, forest and village were designed for this game.' : 'Terrain is from USGS elevation data, and trails, lifts and forest are from OpenStreetMap.'} You start at the top of ${cbs.lifts[cbLift].L.name}. Ski to the bottom of any lift and stop beside it to ride up. Esc opens the trail map and lets you jump to the top of any lift. Groomed trails are fast; everything off them is ungroomed and slower. ${RESORT.parks}`;
  document.querySelector('#intro .more summary').textContent = 'Tricks, lifts and more';
  $('credit1').textContent = $('credit2').textContent = CB.meta.credits;
  document.title = `Fall Line: ${RESORT.name}${orig ? '' : ' (beta)'}`; $('tmap').setAttribute('aria-label', `Trail map of ${RESORT.name} with your position`);
}
$(CB ? ({ cb: 'mapCB', aspen: 'mapAspen', kestrel: 'mapKestrel' }[RESORT.id]) : 'mapPractice').classList.add('on');
$('go').addEventListener('click', start);
$('resume').addEventListener('click', start);
// drop-in points: skip straight to a part of the hill
const DROPS = { top: [START_Z, 0], park: [PARK_Z0 - 50, 0], moguls: [MOGULS.z0 - 20, runCenter(MOGULS.z0 + 10) + 17 - runCenter(MOGULS.z0 - 20)], gates: [COURSE.start - 40, 0] };
function showWeather() { for (const b of document.querySelectorAll('.wx button')) b.setAttribute('aria-pressed', b.dataset.w === weather.kind); }
for (const b of document.querySelectorAll('.wx button')) b.addEventListener('click', () => { weather.set(b.dataset.w); showWeather(); });
showWeather();
if (CB) {   // drop-in points on the real mountain: the top of every chairlift
  const box = document.querySelector('.drop:not(.wx)');
  box.innerHTML = '<span>Top of</span>';
  cbs.lifts.forEach((l, i) => { const b = document.createElement('button'); b.textContent = l.L.name.replace(/ Express$/, ''); b.dataset.i = i; box.appendChild(b); });
  if (parkStarts.length) {   // and the terrain parks
    const s = document.createElement('span'); s.textContent = 'Terrain parks'; box.appendChild(s);
    parkStarts.forEach((p, i) => { const b = document.createElement('button'); b.textContent = p.name.replace(/ (Terrain|Progression|Jib) Park$/, '').replace(/^L[.] /, 'Lower '); b.dataset.park = i; box.appendChild(b); });
  }
}
let cbPark = -1;
for (const b of document.querySelectorAll('.drop:not(.wx) button')) b.addEventListener('click', () => {
  if (!skier) return;
  if (CB) { cbPark = b.dataset.park != null ? +b.dataset.park : -1; if (cbPark < 0) cbLift = +b.dataset.i; respawn(); cbPark = -1; } else respawn(...DROPS[b.dataset.z]);
  start();
});

import('../models/skier-model.js').then(({ default: b64 }) => {
  $('loadbar').style.width = '70%';
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  new GLTFLoader().parse(bin.buffer, '', g => {
    crowd = new Crowd(scene, g.scene, CB ? 10 : 7);
    if (!CB) course.attachGhost(new Skier(cloneSkinned(g.scene)));
    skier = new Skier(cloneSkinned(g.scene));   // a copy: g.scene stays as built, for the other players' clones
    dress(skier.model, KITS[playerKit()]);
    scene.add(skier.obj);
    net = new Net({ scene, template: g.scene, map: MAP, onChange: netHud });
    respawn();
    state = 'ready';
    $('go').disabled = false; $('go').textContent = 'Drop in';
    $('loadbar').style.width = '100%';
  }, err => { $('go').textContent = 'Could not load the skier'; console.error(err); });
}).catch(err => { $('go').textContent = 'Could not load the skier'; console.error(err); });

// ---------------------------------------------------------------- loop
let crowd = null, net = null;
// multiplayer: how many others are here, and who just came and went
function netHud() {
  const el = $('online'); if (!el || !net) return;
  el.hidden = !net.enabled;
  const pn = document.querySelector('.pname'); if (pn) pn.hidden = !net.enabled;
  const n = net.count;
  el.textContent = net.status === 'online' ? (n ? `${n} other skier${n > 1 ? 's' : ''} here` : 'Online · just you so far') : net.status === 'connecting' ? 'Connecting…' : 'Offline · retrying';
  el.classList.toggle('live', net.status === 'online' && n > 0);
}
function netEvents() {
  for (const ev of net.events.splice(0)) {
    if (ev.k === 'join') note(`${ev.name} dropped in`);
    else if (ev.k === 'leave') note(`${ev.name} left`);
    else if (ev.k === 'trick' && ev.at && skier && ev.at.distanceTo(skier.pos) < 150) note(`${ev.name} landed +${ev.v}`);
  }
}
{ // your name, for the tag over your head
  const inp = $('pname');
  if (inp) {
    inp.value = playerName();
    const save = () => { const v = inp.value.trim().slice(0, 16); if (v !== playerName()) { setPlayerName(v); if (net) net.restart(); } };
    inp.addEventListener('change', save);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { save(); inp.blur(); } });
  }
  // your jacket: a row of swatches
  const row = $('kit');
  if (row) {
    KIT_SWATCH.forEach((c, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.style.background = '#' + c.toString(16).padStart(6, '0');
      b.setAttribute('aria-label', 'Jacket colour ' + (i + 1)); b.setAttribute('aria-pressed', i === playerKit());
      b.onclick = () => {
        setPlayerKit(i);
        for (const x of row.children) x.setAttribute('aria-pressed', x === b);
        if (skier) dress(skier.model, KITS[i]);
        if (net && net.enabled) net.restart();
        b.blur();
      };
      row.appendChild(b);
    });
  }
}
let last = performance.now(), acc = 0, liftT = 0, shake = 0, dip = 0, slowmo = 0;
const STEP = 1 / 120;
const UP = new THREE.Vector3(0, 1, 0);
let camRoll = 0;

// window.__sim lets an automated test run the game faster than a slow machine can draw it
const sim = (window.__sim = { mult: 1, fixed: 0 });
window.__game = { get skier() { return skier; }, get net() { return net; }, get cbRun() { return cbRun; }, get cbDay() { return cbDay; }, get crowd() { return crowd; }, sound, weather, course, CB, cbs, renderer, scene, camera, ...debug, ground, tick: dt => tick(dt) };

// automatic quality: if frames run slow, draw fewer pixels (then cheaper shadows); if there's headroom, go back up
const MAX_PR = Math.min(devicePixelRatio, 2);
// phones and tablets start lower and work up if there's headroom, rather than stuttering while it steps down
let pr = matchMedia('(pointer: coarse)').matches ? Math.min(MAX_PR, 1.25) : MAX_PR, qT = 0, qN = 0, lowShadows = false, lowDetail = false;
renderer.setPixelRatio(pr);
function adaptQuality(raw) {
  if (state !== 'ride' || sim.mult !== 1 || raw > 0.25) return;
  qT += raw; qN++;
  if (qT < 2.5) return;
  const avg = qT / qN; qT = 0; qN = 0;
  if (avg > 1 / 45) {
    if (pr > 0.75) { pr = Math.max(0.75, pr - 0.25); renderer.setPixelRatio(pr); }
    else if (!lowShadows) { lowShadows = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.map?.dispose(); sun.shadow.map = null; }
    else if (cbs && !lowDetail) { lowDetail = true; cbs.lowDetail(); }
  } else if (avg < 1 / 58 && pr < MAX_PR) { pr = Math.min(MAX_PR, pr + 0.25); renderer.setPixelRatio(pr); }
}
function frame(now) {
  
requestAnimationFrame(frame);
  const raw = (now - last) / 1000;
  let dt = Math.min(0.05, raw); last = now;
  adaptQuality(raw);
  if (!skier) { renderer.render(scene, camera); return; }
  if (sim.fixed) dt = sim.fixed;
  for (let k = 0; k < sim.mult; k++) tick(k === sim.mult - 1 ? dt : dt);
  if (net) { net.update(dt, skier, state === 'ride', camera.position); netEvents(); }
  renderer.render(scene, camera);
}

function tick(dt) {
  const riding = state === 'ride';
  const inp = riding ? readInput() : { steer: 0, up: false, brake: false, jump: false, grab: false };
  if (!riding && state !== 'ready') dt = 0;
  if (state === 'ready') { dt = 0; }

  if (slowmo > 0) { slowmo -= dt; dt *= 0.35; }
  acc += dt;
  let steps = 0;
  while (acc >= STEP) { skier.step(STEP, inp); acc -= STEP; steps++; }
  if (crowd) {
    crowd.update(dt, steps, STEP, skier.pos);
    for (const n of crowd.list) n.lastTrack = n.s.obj.visible && n.s.pos.distanceTo(skier.pos) < 150 ? laySkiTracks(n.s, n.lastTrack) : null;
  }
  skier.animate(Math.max(dt, 1 / 240), inp);
  props?.update(dt);
  cbs?.update(dt, camera.position);
  if (chair) rideChair(dt, inp);

  // events from the physics
  for (const e of skier.events.splice(0)) {
    if (e.type === 'land') {
      const [a, b, f, s] = skier.skiPoints();
      const k = Math.min(1, e.efh / 2);   // feedback scales with how hard the landing actually was
      // snow bursts out sideways from both skis
      for (const [p, side] of [[a, 1], [b, -1]]) {
        for (let i = 0; i < 3; i++) emit(p, new THREE.Vector3().copy(skier.vel).multiplyScalar(0.3).addScaledVector(s, side * (2 + 3 * k)).setY(1.5 + 2.5 * k), Math.round(8 + 18 * k), 1.6);
      }
      shake = Math.max(shake, 0.25 + 0.75 * k); dip = 0.25 + 0.5 * k;
      sound.thump(0.3 + 0.7 * k);
      rumble(0.15 + 0.7 * k, 0.3 + 0.5 * k, 90 + 160 * k);
      const isTrick = e.spin >= 180 || e.flips || e.grabs.length || e.grind;
      if (e.air >= 0.55 || isTrick) {
        const { pts, mult } = scoreTrick(e, performance.now() / 1000);
        if (net && pts >= 200) net.emit('trick', pts);
        const landed = { stomped: 'Stomped it', clean: 'Clean', sketchy: 'Sketchy' }[e.quality];
        const where = e.where === 'cased' ? 'cased the table' : e.where === 'overshot' ? 'overshot the landing' : e.where === 'sweet' ? 'sweet spot' : '';
        const detail = [`+${pts}${mult > 1 ? ` (combo x${mult.toFixed(2).replace(/0$/, '')})` : ''}`, landed + (where ? `, ${where}` : ''), `${e.air.toFixed(1)} s`, `${Math.round(e.dist)} m`].join(' · ');
        if (showTricks) toast(trickName(e), detail, 2200);
        if (e.quality !== 'sketchy') sound.ding(e.quality);
        if (e.quality === 'stomped' && e.air > 0.7) slowmo = 0.16;   // a beat of slow motion on a stomped landing
        $('score').textContent = runScore.toLocaleString();
        $('combo').textContent = chain ? `combo x${Math.min(3, 1 + 0.25 * chain).toFixed(2).replace(/0$/, '')}` : '';
      }
    }
    if (e.type === 'grind') { sound.clack(e.feature === 'rail'); rumble(0.1, 0.5, 80); if (showTricks) toast(e.name, 'on the ' + e.feature + ' · balance with ← →', 900); }
    if (e.type === 'crash') { chain = 0; $('combo').textContent = ''; shake = 0.8; sound.crash(); rumble(1, 0.8, 350); const hit = ['Tree', 'Lift tower', 'Rock', 'Banner post', 'Sign', 'Building'].includes(e.reason); toast(hit ? e.reason + '.' : 'Wipeout', (hit ? '' : e.reason + ' · ') + 'press any key to get up', 1600); }
    if (!CB) challenges.event(e, { chain, runScore });
  }

  // tracks + spray while on snow
  if (skier.mode === 'ground' && dt > 0) {
    lastTrack = laySkiTracks(skier, lastTrack);
    const [a, b, f, s] = skier.skiPoints();
    const sp = skier.speed;
    const pw = skier.powder || 0;
    const amount = (skier.p.brake * 2.5 + skier.slip * 2 + Math.abs(skier.p.lean) * (0.6 + pw * 3) + pw * 0.8) * Math.min(1, sp / 8);
    if (Math.random() < amount * dt * 40) {
      const tail = a.clone().addScaledVector(f, -0.5);
      const side = Math.sign(skier.p.brakeYaw || skier.p.lean || 1);
      const v = new THREE.Vector3().copy(skier.vel).multiplyScalar(0.35).addScaledVector(s, -side * (1 + skier.p.brake * 3));
      v.y += 1.2 + skier.p.brake * 1.5 + pw * 2.2;
      emit(pw > 0.5 ? skier.pos.clone().setY(skier.pos.y + 0.1) : tail, v, 1 + Math.floor(amount * 3), 1.2 + pw * 1.3);
    }
  } else lastTrack = null;
  updateSpray(dt);

  if (!CB && riding && dt > 0) challenges.frame(skier, dt);
  // gate course timing (the HUD line hides a few seconds after the finish)
  if (dt > 0 && course) {
    for (const e of course.update(dt, skier)) {
      if (e.type === 'start') { clearTimeout(raceHide); $('race').classList.add('on'); sound.beep(); }
      if (e.type === 'knock') sound.clack(false);
      if (e.type === 'miss') toast('Missed gate ' + e.n, 'the run will not count for a best time', 1200);
      if (e.type === 'finish') {
        const d = e.prev ? e.t - e.prev : 0;
        const vs = e.prev ? ` · best ${fmtTime(e.prev)} (${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(2)})` : '';
        toast(e.clean ? (e.isBest ? 'New best ' : 'Finish ') + fmtTime(e.t) : 'Finish ' + fmtTime(e.t),
          e.clean ? (e.isBest && e.prev ? `beat ${fmtTime(e.prev)} by ${(-d).toFixed(2)} s` : e.isBest ? 'first clean run, now beat it' : vs.slice(3)) : `missed ${e.missed} gate${e.missed > 1 ? 's' : ''}, no best time`, 3200);
        if (e.clean) sound.ding('stomped');
        challenges.event(e, {});
        raceHide = setTimeout(() => $('race').classList.remove('on'), 3000);
      }
    }
    const cs = course.state;
    if (cs.racing) $('race').textContent = `${fmtTime(cs.t)}  ·  gate ${Math.min(cs.next + 1, 11)}/11${cs.missed ? `  ·  ${cs.missed} missed` : cs.split != null ? `  ·  ${cs.split < 0 ? '−' : '+'}${Math.abs(cs.split).toFixed(2)}` : ''}`;
    else if (!$('race').classList.contains('on')) $('race').textContent = '';
  }

  // bottom of the run: ride the lift back up
  if (CB && riding && dt > 0) cbLifts(dt);
  if (!CB && riding && skier.pos.z > END_Z && liftT === 0) {
    liftT = 1; $('fade').classList.add('on');
    setTimeout(() => { respawn(); $('fade').classList.remove('on'); toast('Back at the top'); liftT = 0; }, 900);
  }

  // camera: chase behind the direction of travel, keep above the snow
  const sp = skier.speed;
  const travel = new THREE.Vector3(skier.vel.x, 0, skier.vel.z);
  // lead into turns a little, so you see where you're carving to rather than where you were
  if (sp > 2.5 && skier.mode === 'ground') travel.applyAxisAngle(UP, clamp(skier.yawRate * 0.22, -0.3, 0.3));
  const want = sp > 2.5 && skier.mode !== 'crash' ? travel.normalize() : skier.mode === 'air' ? camDir.clone() : skier.forward.multiplyScalar(skier.switch ? -1 : 1);
  camDir.lerp(want, 1 - Math.exp(-(skier.mode === 'air' ? 0.6 : 3.5) * dt)).normalize();
  // high enough to see over the skier to what's coming; pulls back a little with speed
  const dist = (camFar ? 12 : 4.9) + sp * 0.045, height = (camFar ? 5 : 2.15) + sp * 0.018;
  const target = skier.pos.clone().addScaledVector(camDir, -dist); target.y = skier.pos.y + height;
  const g = ground(target.x, target.z) + 1.3;
  if (target.y < g) target.y = g;
  camPos.lerp(target, 1 - Math.exp(-11 * dt));
  if (state === 'ready') camPos.copy(target);
  // aim down the hill ahead of the skier; when falling in the air, aim toward where you'll land
  const ahead = 6 + sp * 0.12;
  const look = skier.pos.clone().addScaledVector(camDir, ahead);
  look.y = Math.min(skier.pos.y + 0.7, ground(look.x, look.z) + 1.0);
  if (skier.mode === 'air' && skier.vel.y < 0) look.y = Math.min(look.y, ground(look.x, look.z) + 0.4);
  camLook.lerp(look, 1 - Math.exp(-10 * dt));
  if (state === 'ready') camLook.copy(look);
  // bank a touch with the skier's lean
  camRoll += (clamp(-skier.p.lean * 0.07, -0.06, 0.06) - camRoll) * (1 - Math.exp(-4 * dt));
  camera.position.copy(camPos); camera.up.set(0, 1, 0); camera.lookAt(camLook); camera.rotateZ(camRoll);
  // on the start screen, look off to the left so the skier stands to the right of the title (which is centred);
  // after dropping in, swing round behind them over a second or so
  introYaw = state === 'ready' ? 0.5 : introYaw * Math.exp(-2.5 * dt);
  if (introYaw > 0.002) camera.rotateY(introYaw);
  // landing jolt: the camera drops with the skier and shakes for a moment
  dip = Math.max(0, dip - dt * 2.2); shake *= Math.exp(-7 * dt);
  camera.position.y -= Math.sin(Math.min(1, dip) * Math.PI) * 0.35;
  if (shake > 0.01) { camera.position.x += (Math.random() - 0.5) * shake * 0.18; camera.position.y += (Math.random() - 0.5) * shake * 0.18; }
  if (sim.cam || sim.orbit) camera.up.set(0, 1, 0);
  if (sim.cam) { camera.position.set(...sim.cam.c); camera.lookAt(...sim.cam.l); }   // test view: fixed camera
  if (sim.orbit) {   // test view: circle the skier at a fixed distance
    const a = sim.orbit, c = skier.pos;
    camera.position.set(c.x + Math.sin(a) * 3.2, c.y + 1.1, c.z + Math.cos(a) * 3.2); camera.lookAt(c.x, c.y + 0.8, c.z);
  }
  if (chair) chairCamera(dt);
  if (CB && state === 'ready') flyCamera();
  camera.fov = 60 + clamp(sp - 8, 0, 30) * 0.45; camera.updateProjectionMatrix();

  sun.position.copy(skier.pos).addScaledVector(SUN_DIR, 150);
  sun.target.position.copy(skier.pos);
  sky.position.copy(camera.position);
  weather.update(state === 'paused' ? 1 / 60 : dt, camera);

  // HUD
  $('speed').textContent = Math.round(sp * (CB ? 2.237 : 3.6));   // a US resort: mph
  const onRail = skier.mode === 'rail';
  $('balance').classList.toggle('on', onRail);
  if (onRail) { const b = clamp(-skier.bal, -1, 1); $('balance').firstChild.style.left = (50 + b * 50) + '%'; $('balance').firstChild.style.background = Math.abs(b) > 0.7 ? 'var(--rust)' : 'var(--mustard)'; }
  if (CB) { if (!chair) cbHud(dt); }
  else {
    $('bar').style.width = clamp((1 - (skier.pos.z - START_Z) / (END_Z - START_Z)) * 100, 0, 100) + '%';
    $('alt').textContent = Math.round(skier.pos.y - ground(runCenter(END_Z), END_Z) + 10);
  }
  sound.update(dt, skier, state === 'ride', CB ? cbLiftDist : Math.abs(skier.pos.x - LIFT_X));
}
// ---------------------------------------------------------------- Crested Butte: lifts, boundary, HUD
let cbNear = -1, cbLiftDist = 999, cbHudT = 0;
function endRun() {   // called when you get on a lift: sum up the run you just skied
  const r = cbRun; cbRun = newRun();
  if (r.vert < 60 || r.dist < 300) return;
  cbDay.runs++; cbDay.vert += r.vert; cbDay.dist += r.dist; cbDay.top = Math.max(cbDay.top, r.top);
  const m = Math.floor(r.t / 60), s = String(Math.round(r.t % 60)).padStart(2, '0');
  note(`Run ${cbDay.runs}: ${Math.round(r.vert * 3.281).toLocaleString()} vertical ft · ${(r.dist / 1609).toFixed(1)} mi · top ${Math.round(r.top * 2.237)} mph · ${m}:${s}`);
}
function dayText() {
  return `Trails skied: ${cbDone.trails.size} of ${CB_TRAILS.length}. Lifts ridden: ${cbDone.lifts.size} of ${cbs.lifts.length}. ` + (cbDay.runs ? `Today: ${cbDay.runs} run${cbDay.runs > 1 ? 's' : ''}, ${Math.round(cbDay.vert * 3.281).toLocaleString()} vertical ft, ${(cbDay.dist / 1609).toFixed(1)} mi, top speed ${Math.round(cbDay.top * 2.237)} mph.` : 'Ski down to any lift and ride it: your runs are tallied here.');
}
function cbLifts(dt) {
  if (chair) return;
  // this run's stats, like a ski-tracking app: vertical, distance, top speed, time
  if (skier.mode !== 'crash') {
    const r = cbRun, y = skier.pos.y;
    if (r.lastY != null && r.lastY > y) r.vert += r.lastY - y;
    r.lastY = y; r.t += dt; r.dist += Math.hypot(skier.vel.x, skier.vel.z) * dt; r.top = Math.max(r.top, skier.speed);
  }
  const p = skier.pos;
  // stop at the bottom terminal of any lift to ride it (the ride itself is skipped: they take 5-10 minutes)
  let near = -1, nd = 45;   // the nearest bottom terminal (some share a base area)
  cbs.lifts.forEach((l, i) => { const dd = Math.hypot(p.x - l.L.bot.x, p.z - l.L.bot.z); if (dd < nd) { near = i; nd = dd; } });
  if (near >= 0 && near !== cbNear && liftT === 0) toast(cbs.lifts[near].L.name, 'stop by the lift to ride it up', 1800);
  cbNear = near;
  if (near >= 0 && liftT === 0 && !chair && skier.mode === 'ground' && skier.speed < 3) {
    const l = cbs.lifts[near], L = l.L, d = Math.hypot(p.x - L.bot.x, p.z - L.bot.z);
    if (d < 16) {
      liftT = 1; $('fade').classList.add('on');
      setTimeout(() => { boardChair(near); $('fade').classList.remove('on'); liftT = 0; }, 700);
    }
  }
  // the ski area boundary: the data only covers the resort, so keep inside it
  const m = 40;
  if (!CB.inside(p.x, p.z, m)) {
    const cx = clamp(p.x, CB.x0 + m, CB.x1 - m), cz = clamp(p.z, CB.z0 + m, CB.z1 - m);
    const nx = p.x - cx, nz = p.z - cz, nl = Math.hypot(nx, nz) || 1, out = (skier.vel.x * nx + skier.vel.z * nz) / nl;
    if (out > 0) { skier.vel.x -= out * nx / nl; skier.vel.z -= out * nz / nl; }
    p.x = cx; p.z = cz; p.y = Math.max(p.y, ground(p.x, p.z));
    if (!cbHud.warned) { toast('Ski area boundary', '', 1200); cbHud.warned = true; setTimeout(() => (cbHud.warned = false), 4000); }
  }
}
// ---------------------------------------------------------------- riding a chairlift
// You sit on a real chair of the lift and ride it up, watching the mountain go by. The lifts take 5-10
// minutes for real, so the ride runs fast-forwarded; hold up to speed it up more, jump to skip it.
let chair = null;
const _seat = new THREE.Vector3(), _hip = new THREE.Vector3(), _cq = new THREE.Quaternion();
function boardChair(near) {
  endRun();
  if (!cbDone.lifts.has(cbs.lifts[near].L.name)) { cbDone.lifts.add(cbs.lifts[near].L.name); saveDone(); }
  const l = cbs.lifts[near], loop = 2 * l.length;
  // the next chair to come round the bullwheel: move the lift on so it's right here
  let best = 0, wait = 1e9;
  for (let i = 0; i < l.count; i++) { const s = (i * l.gap + l.t) % loop, w = (loop - s) % loop; if (w < wait) { wait = w; best = i; } }
  l.t += wait + 2;
  const buddy = l.on[best * 2 + 1];
  l.on[best * 2] = false; l.on[best * 2 + 1] = Math.random() < 0.5;
  chair = { l, i: best, near, ang: 0, buddy, ff: 1 };
  skier.reset(skier.pos.x, skier.pos.z); skier.mode = 'chair'; skier.sitting = true; skier.yaw = l.yaw;
  lastTrack = null;
  const mins = Math.round(l.length / l.speed / 60);
  toast('Riding ' + l.L.name, `${Math.round(l.L.rise * 3.281).toLocaleString()} vertical feet · ${mins} minutes for real · hold ↑ to speed up, jump to skip`, 3200);
  rideChair(0, { steer: 0 });
  snapChairCamera = true;
}
function leaveChair() {
  if (!chair) return;
  const gon = chair.l.L.kind === 'gondola';
  chair.l.on[chair.i * 2] = !gon && Math.random() < 0.45; chair.l.on[chair.i * 2 + 1] = !gon && chair.buddy;
  chair = null; skier.sitting = false; skier.obj.visible = true;
}
function rideChair(dt, inp) {
  const c = chair, l = c.l, loop = 2 * l.length;
  // fast-forward the whole lift (the other chairs move with yours)
  c.ff += ((inp.up ? 14 : 4) - c.ff) * (1 - Math.exp(-3 * dt));
  l.t += dt * l.speed * (c.ff - 1);
  const s = (c.i * l.gap + l.t) % loop;
  // passing a tower: the sheaves clunk and the chair rocks a little
  if (c.lastS != null && s > c.lastS) for (const td of l.towers) if (c.lastS < td && s >= td) { sound.sheave(); c.rock = 1; }
  c.lastS = s; c.rock = (c.rock || 0) * Math.exp(-2.2 * dt);
  if (inp.jump || s > l.length - 3) {   // at the top: off the chair and onto the snow
    if (liftT) return;
    liftT = 1; $('fade').classList.add('on');
    const near = c.near;
    setTimeout(() => { cbLift = near; respawn(); $('fade').classList.remove('on'); toast('Top of ' + cbs.lifts[near].L.name, '', 1500); liftT = 0; }, 600);
    return;
  }
  // the seat: the cable point, down the hanger, on the left place of the bench
  l.at(s, _seat).addScaledVector(l.side, -l.gauge - 0.5);
  _seat.y -= l.hang - 0.1;
  const dir = l.L.dir;
  _seat.x += dir.x * 0.12; _seat.z += dir.z * 0.12;
  skier.pos.copy(_seat); skier.vel.set(0, 0, 0); skier.yaw = l.yaw;
  skier.obj.visible = l.L.kind !== 'gondola';   // in a gondola you're inside the cabin
  // put the hips on the seat: the model's feet are its origin, so lift it by the hip height
  _cq.setFromAxisAngle(UP, l.yaw);
  skier.pivot.quaternion.copy(_cq); skier.offset.position.set(0, 0, 0);
  skier.obj.position.set(0, 0, 0); skier.obj.updateMatrixWorld(true);
  skier.rig.b.pelvis ? skier.rig.b.pelvis.bone.getWorldPosition(_hip) : skier.rig.b.hips.bone.getWorldPosition(_hip);
  skier.obj.position.copy(_seat).sub(_hip);
  cbLiftDist = 0;
  c.ang = clamp(c.ang + (inp.steer || 0) * dt * 1.4, -1.6, 1.6);   // steer to look around
  $('altline').innerHTML = `<b>${l.L.name}</b>${Math.max(0, Math.round((l.length - s) / l.length * l.L.rise * 3.281)).toLocaleString()} ft to the top${c.ff > 6 ? ' · ⏩' : ''}`;
}
let snapChairCamera = false, introYaw = 0;
// behind the title card on the real mountain: a slow aerial orbit of Mt. Crested Butte
let fly = null;
function flyCamera() {
  if (!fly) {
    let best = 0; for (let i = 1; i < CB.H.length; i++) if (CB.H[i] > CB.H[best]) best = i;
    const d = CB.d, sx = d.x0 + (best % d.nx) * d.cell, sz = d.z0 + Math.floor(best / d.nx) * d.cell;
    const b = cbs.lifts[cbLift].L.bot;
    fly = { x: sx * 0.55 + b.x * 0.45, z: sz * 0.55 + b.z * 0.45, top: CB.H[best], low: b.y, a0: Math.atan2(b.x - sx, b.z - sz) };
  }
  const a = fly.a0 + 0.35 * Math.sin(performance.now() / 1000 * 0.03), R = 2900;
  const x = fly.x + Math.sin(a) * R, z = fly.z + Math.cos(a) * R;
  camera.position.set(x, Math.max(fly.top + 120, ground(x, z) + 200), z);
  camera.lookAt(fly.x, fly.low + (fly.top - fly.low) * 0.45, fly.z);
  // tip the view down a little so the summit sits above the title, which is low and centred
  camera.rotateX(-0.05);
}
const _cp = new THREE.Vector3(), _cl = new THREE.Vector3();
function chairCamera(dt) {
  const l = chair.l, d = l.L.dir, a = chair.ang + 0.45;
  // behind and a little above the chair, looking up the line past it
  const bx = -(d.x * Math.cos(a) - d.z * Math.sin(a)), bz = -(d.z * Math.cos(a) + d.x * Math.sin(a));
  _cp.set(_seat.x + bx * 6.5, _seat.y + 2.9, _seat.z + bz * 6.5);
  _cl.set(_seat.x + d.x * 22, _seat.y - 2.5, _seat.z + d.z * 22);
  if (snapChairCamera) { camPos.copy(_cp); camLook.copy(_cl); snapChairCamera = false; }
  camPos.lerp(_cp, 1 - Math.exp(-6 * dt)); camLook.lerp(_cl, 1 - Math.exp(-6 * dt));
  camera.position.copy(camPos); camera.up.set(0, 1, 0); camera.lookAt(camLook);
  camera.rotateZ(Math.sin(performance.now() / 170) * 0.025 * (chair.rock || 0));   // rocking after a tower
}
const DIFF_NAME = ['', 'Easier', 'More difficult', 'Most difficult', 'Expert', 'Extreme terrain'];
const DIFF_ICON = ['', '<i class="dg"></i>', '<i class="db"></i>', '<i class="dk"></i>', '<i class="dk"></i><i class="dk"></i>', '<i class="dk"></i><i class="dk"></i>'];
// the trail map in the pause menu: shaded relief, forest, trails by difficulty, lifts, and you
let mapBase = null;
// click (or tap) the trail map to drop in on the nearest trail there, facing down the fall line
function mapSpot(ev) {
  const cv = $('tmap'), d = CB.d, r = cv.getBoundingClientRect(), k = cv.width / ((d.nx - 1) * d.cell);
  const x = d.x0 + (ev.clientX - r.left) / r.width * cv.width / k, z = d.z0 + (ev.clientY - r.top) / r.height * cv.height / k;
  let best = null, bd = 30 / k;   // within ~30 map pixels
  for (const pi of CB.meta.pistes) {
    if (pi.area) continue;
    for (let i = 0; i < pi.p.length - 1; i++) {
      const [ax, az] = pi.p[i], [bx, bz] = pi.p[i + 1], vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz || 1;
      const t = clamp(((x - ax) * vx + (z - az) * vz) / l2, 0, 1), px = ax + vx * t, pz = az + vz * t, dd = Math.hypot(x - px, z - pz);
      if (dd < bd) { bd = dd; best = { x: px, z: pz, name: pi.name, vx, vz }; }
    }
  }
  if (!best || !CB.inside(best.x, best.z, 60)) return null;
  // face along the trail, whichever way along it goes downhill
  const l = Math.hypot(best.vx, best.vz) || 1, ux = best.vx / l, uz = best.vz / l;
  const down = ground(best.x + ux * 10, best.z + uz * 10) < ground(best.x - ux * 10, best.z - uz * 10) ? 1 : -1;
  best.yaw = Math.atan2(ux * down, uz * down);
  return best;
}
if (CB) {
  const cv = $('tmap');
  cv.addEventListener('click', ev => { const sp = mapSpot(ev); if (!sp) return; cbSpot = sp; respawn(); start(); if (sp.name) note('Dropped in on ' + sp.name); });
  cv.addEventListener('mousemove', ev => { const sp = mapSpot(ev); cv.style.cursor = sp ? 'pointer' : 'default'; cv.title = sp ? 'Drop in here' + (sp.name ? ': ' + sp.name : '') : ''; });
}
function drawTrailMap() {
  const cv = $('tmap'); if (!cv || !CB) return;
  const d = CB.d, W = cv.width = 760, H = cv.height = Math.round(760 * d.nz / d.nx), k = W / ((d.nx - 1) * d.cell);
  const g = cv.getContext('2d');
  if (!mapBase) {
    mapBase = document.createElement('canvas'); mapBase.width = d.nx; mapBase.height = d.nz;
    const mg = mapBase.getContext('2d'), img = mg.createImageData(d.nx, d.nz);
    for (let j = 0; j < d.nz; j++) for (let i = 0; i < d.nx; i++) {
      const id = j * d.nx + i, h = CB.H, at = (a, b) => h[Math.min(d.nz - 1, Math.max(0, b)) * d.nx + Math.min(d.nx - 1, Math.max(0, a))];
      const gx = (at(i + 1, j) - at(i - 1, j)) / 16, gz = (at(i, j + 1) - at(i, j - 1)) / 16;
      let sh = 0.78 + (gx * 0.55 + gz * 0.45) * 0.9;   // light from the north-west, like a printed map
      sh = Math.max(0.45, Math.min(1.05, sh));
      let r = 239 * sh, gg = 233 * sh, b = 222 * sh;   // cream paper
      if (CB.forest[id]) { r = r * 0.62; gg = gg * 0.74; b = b * 0.62; }
      img.data.set([r, gg, b, 255], id * 4);
    }
    mg.putImageData(img, 0, 0);
  }
  g.imageSmoothingEnabled = true; g.drawImage(mapBase, 0, 0, W, H);
  const P = (x, z) => [(x - d.x0) * k, (z - d.z0) * k];
  const col = { 1: '#2f9a55', 2: '#2f5fa8', 3: '#1b1b1b', 4: '#1b1b1b', 5: '#b4442a' };
  for (const pi of CB.meta.pistes) {
    g.strokeStyle = pi.park ? '#e07a1f' : col[pi.d] || '#2f5fa8'; g.fillStyle = g.strokeStyle; g.globalAlpha = pi.area ? 0.22 : 0.85;
    g.lineWidth = pi.groomed ? 2.2 : 1.4; g.setLineDash(pi.groomed ? [] : [4, 3]);
    g.beginPath(); pi.p.forEach(([x, z], i) => { const [a, b] = P(x, z); i ? g.lineTo(a, b) : g.moveTo(a, b); });
    pi.area ? g.fill() : g.stroke();
  }
  g.globalAlpha = 1; g.setLineDash([]);
  g.font = '500 11px "Inter Tight", sans-serif'; g.textAlign = 'left';
  for (const l of cbs.lifts) {
    const [a, b] = P(l.L.bot.x, l.L.bot.z), [c, e] = P(l.L.top.x, l.L.top.z);
    g.strokeStyle = '#b4442a'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(a, b); g.lineTo(c, e); g.stroke();
    g.fillStyle = '#b4442a'; for (const [x, y] of [[a, b], [c, e]]) { g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill(); }
    const label = l.L.name.replace(/ Express$/, ''), mx = (a + c) / 2, my = (b + e) / 2;
    g.fillStyle = 'rgba(239,228,204,.85)'; const tw = g.measureText(label).width; g.fillRect(mx + 4, my - 8, tw + 6, 15);
    g.fillStyle = '#7a2a18'; g.fillText(label, mx + 7, my + 3);
  }
  // you are here
  const [px, py] = P(skier.pos.x, skier.pos.z);
  g.fillStyle = '#d9971f'; g.strokeStyle = '#1f2c45'; g.lineWidth = 2.5;
  g.beginPath(); g.arc(px, py, 7, 0, 7); g.fill(); g.stroke();
  g.fillStyle = '#1f2c45'; g.font = '600 13px "Inter Tight", sans-serif'; g.fillText('YOU', px + 10, py + 5);
}
function cbHud(dt) {
  if ((cbHudT -= dt) > 0 && dt > 0) return;
  cbHudT = 0.25;
  cbLiftDist = CB.liftDist(skier.pos.x, skier.pos.z);
  const t = CB.trailAt(skier.pos.x, skier.pos.z), ft = Math.round((skier.pos.y + CB.d.hmin) * 3.281);
  if (t && t.name && dt > 0 && skier.mode !== 'crash' && skier.speed > 2 && !cbDone.trails.has(t.name)) {
    const m = (trailMetres.get(t.name) || 0) + skier.speed * 0.25;
    trailMetres.set(t.name, m);
    if (m >= 150) { cbDone.trails.add(t.name); saveDone(); note(`New trail: ${t.name}  ·  ${cbDone.trails.size} of ${CB_TRAILS.length} skied`); sound.ding('clean'); }
  }
  // the nearest lift you can still ski down to, with an arrow pointing to it from where the camera looks
  let lift = null, ld = 1e9;
  for (const l of cbs.lifts) { const b = l.L.bot, d = Math.hypot(b.x - skier.pos.x, b.z - skier.pos.z); if (b.y < skier.pos.y + 15 && d < ld) { ld = d; lift = l; } }
  let to = '';
  if (lift) {
    const b = lift.L.bot, a = Math.atan2(b.x - skier.pos.x, b.z - skier.pos.z) - Math.atan2(camDir.x, camDir.z);
    const deg = Math.round(((-a * 180 / Math.PI) % 360 + 540) % 360 - 180);   // screen: clockwise is right
    const dist = ld < 1000 ? Math.round(ld / 10) * 10 + ' m' : (ld / 1000).toFixed(1) + ' km';
    to = `<br><span class="lift"><i style="transform:rotate(${deg}deg)">↑</i> ${lift.L.name.replace(/ (Express|Lift|Chair)$/i, '')} lift · ${dist}</span>`;
  }
  $('altline').innerHTML = (t ? `<b>${t.park ? '<i class="dp"></i>' : DIFF_ICON[t.d]} ${t.name}</b>` : '') + `${ft.toLocaleString()} ft` + to;
}

requestAnimationFrame(frame);

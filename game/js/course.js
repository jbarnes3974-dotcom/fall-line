// A timed giant-slalom course near the bottom of the run. Gates alternate red and blue like a real
// GS set: each gate is a pair of panels, the inside one marks the "turning pole" you ski around,
// the outside one the far edge of the gate. Pass between them. Cross the start wand to start the clock,
// the finish line to stop it. Miss a gate and the run doesn't count for a best time (in a race you'd
// be disqualified), but you still see your time.
import * as THREE from 'three';
import { terrainHeight, runCenter, addObstacle } from './world.js';
import { tint, painted, signTexture, FONT } from './props.js';

export const COURSE = { start: 1212, first: 1236, gap: 26, count: 11, width: 6.2, offset: 4.4 };
COURSE.finish = COURSE.first + COURSE.gap * (COURSE.count - 1) + 24;

const gates = [];
for (let i = 0; i < COURSE.count; i++) {
  const z = COURSE.first + i * COURSE.gap, side = i % 2 ? 1 : -1;
  // a little irregularity in the set, as a course setter would do: some gates tighter, some looser
  const off = COURSE.offset + 0.9 * Math.sin(i * 2.3 + 1);
  gates.push({ z, side, turn: side * off, outer: side * (off + COURSE.width), color: i % 2 ? 0x2f5fa8 : 0xc8432b, knock: 0, panel: null });
}
export const courseGates = gates;

function panelTexture(hex) {
  const col = '#' + hex.toString(16).padStart(6, '0');
  return signTexture((g, w, h) => {
    g.fillStyle = col; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.9)'; g.fillRect(0, h * 0.42, w, h * 0.16);   // the white band GS panels carry
  }, 128, 96);
}

function panelGroup(tex, side) {
  // two thin flexible poles 0.75 m apart with a fabric panel stretched between them, base at origin
  const g = new THREE.Group();
  const pole = tint(new THREE.CylinderGeometry(0.016, 0.016, 1.8, 5), 0xf2f2f2); pole.translate(0, 0.9, 0);
  for (const dx of [0, side * 0.75]) { const p = new THREE.Mesh(pole, painted); p.position.x = dx; p.castShadow = true; g.add(p); }
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.55), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, side: THREE.DoubleSide }));
  cloth.position.set(side * 0.375, 1.35, 0); cloth.castShadow = true;
  g.add(cloth);
  return g;
}

function banner(text, sub, width, z, bg) {
  const BH = 1.3, ch = Math.round(1024 * BH / width);   // canvas matches the cloth's shape, so text isn't stretched
  const tex = signTexture((g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.fillStyle = '#d9971f'; g.fillRect(0, h * 0.86, w, h * 0.07); g.fillStyle = '#b4442a'; g.fillRect(0, h * 0.93, w, h * 0.07);
    g.fillStyle = '#efe4cc'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `900 ${Math.round(h * (sub ? 0.5 : 0.66))}px ${FONT}`; g.fillText(text, w / 2, h * (sub ? 0.33 : 0.45));
    if (sub) { g.font = `700 ${Math.round(h * 0.18)}px ${FONT}`; g.fillText(sub, w / 2, h * 0.7); }
  }, 1024, ch);
  const grp = new THREE.Group(), c = runCenter(z), top = 3.6;
  const y0 = Math.max(terrainHeight(c - width / 2, z), terrainHeight(c + width / 2, z), terrainHeight(c, z));
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(width, BH), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, side: THREE.DoubleSide }));
  cloth.position.set(c, y0 + top - BH / 2, z); cloth.rotation.y = Math.PI; cloth.castShadow = true;
  grp.add(cloth);
  for (const s of [-1, 1]) {
    const x = c + s * (width / 2 + 0.11), gy = terrainHeight(x, z) - 0.3, len = y0 + top + 0.1 - gy;
    const post = new THREE.Mesh(tint(new THREE.BoxGeometry(0.22, len, 0.22), 0x1f2c45), painted);
    post.position.set(x, gy + len / 2, z); post.castShadow = true;
    addObstacle({ x, z, r: 0.16, top: 4, kind: 'Banner post' });
    grp.add(post);
  }
  return grp;
}

export function buildCourse(scene) {
  const group = new THREE.Group();
  const tex = { [0xc8432b]: panelTexture(0xc8432b), [0x2f5fa8]: panelTexture(0x2f5fa8) };
  for (const gt of gates) {
    const c = runCenter(gt.z);
    // the turning panel stands on the inside, its fabric reaching outward toward the gate
    const turn = panelGroup(tex[gt.color], gt.side);
    turn.position.set(c + gt.turn, terrainHeight(c + gt.turn, gt.z) - 0.05, gt.z);
    const outer = panelGroup(tex[gt.color], -gt.side);
    outer.position.set(c + gt.outer, terrainHeight(c + gt.outer, gt.z) - 0.05, gt.z);
    gt.panel = turn;
    group.add(turn, outer);
  }
  group.add(banner('START', 'GIANT SLALOM · TIMED', 12, COURSE.start, '#1f2c45'));
  group.add(banner('FINISH', '', 24, COURSE.finish, '#b4442a'));
  // timing lines: blue dye sprayed across the snow at the start and finish, like a race crew does
  const dye = new THREE.MeshLambertMaterial({ color: 0x3d68b0, polygonOffset: true, polygonOffsetFactor: -3, depthWrite: false, transparent: true, opacity: 0.85 });
  for (const [z, w] of [[COURSE.start, 12], [COURSE.finish, 24]]) {
    const n = 24, pos = [], c = runCenter(z);
    for (let i = 0; i <= n; i++) {
      const x = c - w / 2 + w * i / n;
      for (const dz of [-0.18, 0.18]) pos.push(x, terrainHeight(x, z + dz) + 0.03, z + dz);
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const idx = []; for (let i = 0; i < n; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    geo.setIndex(idx); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, dye); m.receiveShadow = true; group.add(m);
  }
  scene.add(group);

  // ------------------------------------------------ timing
  const st = { racing: false, t: 0, next: 0, missed: 0, lastZ: null, lastX: 0, best: 0 };
  try { st.best = +localStorage.getItem('fall-line-gs-best') || 0; } catch (e) {}

  function reset() { st.racing = false; st.lastZ = null; }

  // call every frame; returns a list of events for the HUD and sound
  function update(dt, sk) {
    const out = [];
    for (const gt of gates) {   // a knocked panel springs back
      if (gt.knock > 0.001) { gt.knock *= Math.exp(-3 * dt); gt.panel.rotation.x = -gt.knock * Math.sin(performance.now() / 70) * 0.6 - gt.knock * 0.5; }
    }
    const z = sk.pos.z, x = sk.pos.x;
    if (st.racing) st.t += dt;
    if (st.lastZ !== null && z > st.lastZ) {
      const cross = lz => (lz - st.lastZ) / (z - st.lastZ);
      // start wand
      if (st.lastZ < COURSE.start && z >= COURSE.start) {
        const xc = st.lastX + (x - st.lastX) * cross(COURSE.start) - runCenter(COURSE.start);
        if (Math.abs(xc) < 6.2) { st.racing = true; st.t = (z - COURSE.start) / Math.max(1, sk.vel.z); st.next = 0; st.missed = 0; out.push({ type: 'start' }); }
      }
      if (st.racing) {
        while (st.next < gates.length && z >= gates[st.next].z && st.lastZ < gates[st.next].z + 0.01) {
          const gt = gates[st.next], xc = st.lastX + (x - st.lastX) * cross(gt.z) - runCenter(gt.z);
          const into = (xc - gt.turn) * gt.side;   // metres past the turning pole, into the gate
          const ok = into > -0.25 && into < COURSE.width + 0.25;
          if (Math.abs(xc - gt.turn) < 0.55) { gt.knock = 1; out.push({ type: 'knock' }); }   // clearing the panel with your shins
          if (!ok) st.missed++;
          out.push({ type: ok ? 'gate' : 'miss', n: st.next + 1, of: gates.length, t: st.t });
          st.next++;
        }
        if (st.lastZ < COURSE.finish && z >= COURSE.finish) {
          st.racing = false;
          const missed = st.missed + (gates.length - st.next);
          const prev = st.best, clean = missed === 0, isBest = clean && (!prev || st.t < prev);
          if (isBest) { st.best = st.t; try { localStorage.setItem('fall-line-gs-best', st.t.toFixed(3)); } catch (e) {} }
          out.push({ type: 'finish', t: st.t, missed, clean, isBest, prev });
        }
      }
    }
    if (st.racing && (z < COURSE.start - 5 || z > COURSE.finish + 5)) st.racing = false;
    st.lastZ = z; st.lastX = x;
    return out;
  }
  return { update, reset, state: st };
}

export const fmtTime = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

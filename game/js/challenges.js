// A short list of things to try, saved in the browser so they stay ticked between visits.
// Each one is checked from the same events the HUD uses (landings, rails, crashes, gates) or from
// the skier's state every frame.
import { MOGULS, runCenter } from './world.js';

export const CHALLENGES = [
  { id: 'stomp', name: 'Stomp a landing off a jump' },
  { id: 'switch', name: 'Land a 180 and ride away switch' },
  { id: '360', name: 'Land a clean 360' },
  { id: 'flip', name: 'Land a flip off the large jump' },
  { id: 'grab', name: 'Hold a grab for a full second' },
  { id: 'rail', name: 'Slide the red rail without falling' },
  { id: 'board', name: 'Boardslide a box' },
  { id: 'combo', name: 'Build a x2 combo' },
  { id: 'speed', name: 'Hit 75 km/h' },
  { id: 'moguls', name: 'Ski the mogul field top to bottom without falling' },
  { id: 'powder', name: 'Ride 200 m through deep powder' },
  { id: 'gates', name: 'Run the gates clean' },
  { id: 'gatesfast', name: 'Run the gates clean in under 30 seconds' },
  { id: 'score', name: 'Score 3,000 in one run' },
];

const KEY = 'fall-line-challenges';

export class Challenges {
  constructor(onDone) {
    this.onDone = onDone;
    this.done = new Set();
    try { for (const id of JSON.parse(localStorage.getItem(KEY) || '[]')) this.done.add(id); } catch (e) {}
    this.mog = null; this.powderM = 0;
  }
  get count() { return this.done.size; }
  tick(id) {
    if (this.done.has(id)) return;
    this.done.add(id);
    try { localStorage.setItem(KEY, JSON.stringify([...this.done])); } catch (e) {}
    const c = CHALLENGES.find(c => c.id === id);
    this.onDone(c, this.done.size, CHALLENGES.length);
  }

  // a landing, grind, crash or gate event, plus the scoring context
  event(e, ctx) {
    if (e.type === 'land') {
      const ok = e.quality !== 'sketchy';
      if (e.quality === 'stomped' && e.air >= 0.55 && !e.grind) this.tick('stomp');
      if (e.spin >= 180 && e.switch && !e.grind) this.tick('switch');
      if (e.spin >= 360 && ok && !e.grind) this.tick('360');
      if (e.flips && ok) this.tick('flip');
      if (e.grabTime >= 1) this.tick('grab');
      if (e.grind && !e.grind.fell && e.grind.feature === 'rail') this.tick('rail');
      if (e.grind && !e.grind.fell && e.grind.feature === 'box' && e.grind.name === 'Boardslide') this.tick('board');
      if (ctx.chain >= 4) this.tick('combo');
      if (ctx.runScore >= 3000) this.tick('score');
    }
    if (e.type === 'crash' && this.mog) this.mog.fell = true;
    if (e.type === 'finish' && e.clean) { this.tick('gates'); if (e.t < 30) this.tick('gatesfast'); }
  }

  // every frame
  frame(sk, dt) {
    if (sk.speed * 3.6 >= 75 && sk.mode === 'ground') this.tick('speed');
    if (sk.mode === 'ground' && (sk.powder || 0) > 0.6) { this.powderM += sk.speed * dt; if (this.powderM >= 200) this.tick('powder'); }
    // moguls: enter the field at the top, stay in it most of the way, reach the bottom on your feet
    const z = sk.pos.z, v = sk.pos.x - runCenter(z), inField = v > MOGULS.v0 && v < MOGULS.v1;
    if (z < MOGULS.z0) this.mog = null;
    else if (z < MOGULS.z1) {
      if (!this.mog && z < MOGULS.z0 + 12 && inField) this.mog = { fell: false, n: 0, inside: 0 };
      if (this.mog) { this.mog.n++; if (inField) this.mog.inside++; }
    } else if (this.mog) {
      if (!this.mog.fell && this.mog.inside / this.mog.n > 0.75) this.tick('moguls');
      this.mog = null;
    }
  }
  resetRun() { this.mog = null; }
}

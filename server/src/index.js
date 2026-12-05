// Fall Line multiplayer relay.
//
// Each mountain is a room (one Durable Object). A player connects to /room/<map>?name=<name> with a
// WebSocket, then sends its skier's state about 15 times a second. The room keeps the latest state of
// everyone and, 15 times a second, sends each player one message with everybody else's state. The server
// never simulates anything: each game runs its own physics and just shows the others where they say they are.

const ROOM_CAP = 40;           // skiers per room; past this, the next room ("cb-2") takes them
const TICK_MS = 66;            // ~15 broadcasts a second
const MAX_MSG = 600;           // bytes; a state message is ~200
const MAPS = /^[a-z0-9-]{1,24}$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/room\/([^/]+)$/);
    if (url.pathname === '/' ) return new Response('Fall Line multiplayer server', { headers: cors() });
    if (!m || !MAPS.test(m[1])) return new Response('not found', { status: 404, headers: cors() });
    if (req.headers.get('Upgrade') !== 'websocket') {
      // GET /room/<map> without upgrading: how many are on that mountain
      const stub = env.ROOMS.get(env.ROOMS.idFromName(m[1]));
      return stub.fetch(new Request(url.origin + '/count'));
    }
    // overflow: if a room is full, try <map>-2, <map>-3, ...
    for (let i = 1; i <= 20; i++) {
      const name = i === 1 ? m[1] : `${m[1]}-${i}`;
      const stub = env.ROOMS.get(env.ROOMS.idFromName(name));
      const res = await stub.fetch(req);
      if (res.status !== 503) return res;
    }
    return new Response('all rooms full', { status: 503 });
  },
};

const cors = () => ({ 'Access-Control-Allow-Origin': '*' });

function cleanName(s) {
  s = (s || '').normalize('NFKC').replace(/[\u0000-\u001f\u007f<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return s || 'Skier';
}

export class Room {
  constructor(state, env) {
    this.state = state;
    this.players = new Map();   // ws -> { id, name, d, fresh, n, windowStart }
    this.nextId = 1;
    this.timer = null;
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/count') return new Response(JSON.stringify({ players: this.players.size }), { headers: { 'Content-Type': 'application/json', ...cors() } });
    if (this.players.size >= ROOM_CAP) return new Response('full', { status: 503 });

    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const kit = Math.max(0, Math.min(15, parseInt(url.searchParams.get('kit'), 10) || 0));
    const me = { id: this.nextId++, name: cleanName(url.searchParams.get('name')), kit, d: null, fresh: false, n: 0, windowStart: Date.now() };
    this.players.set(server, me);

    this.send(server, { t: 'welcome', id: me.id, players: [...this.players.values()].filter(p => p !== me).map(p => ({ id: p.id, name: p.name, kit: p.kit })) });
    this.broadcast({ t: 'join', id: me.id, name: me.name, kit: me.kit }, server);

    server.addEventListener('message', ev => this.onMessage(server, me, ev.data));
    const bye = () => this.drop(server);
    server.addEventListener('close', bye);
    server.addEventListener('error', bye);

    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  onMessage(ws, me, data) {
    if (typeof data !== 'string' || data.length > MAX_MSG) return;
    // flood guard: more than 40 messages in a second gets you dropped
    const now = Date.now();
    if (now - me.windowStart > 1000) { me.windowStart = now; me.n = 0; }
    if (++me.n > 40) { try { ws.close(1008, 'too many messages'); } catch (e) {} this.drop(ws); return; }
    let msg; try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg.t === 's' && Array.isArray(msg.d) && msg.d.length <= 40 && msg.d.every(x => typeof x === 'number' && Number.isFinite(x))) {
      me.d = msg.d; me.fresh = true;
    } else if (msg.t === 'e' && typeof msg.k === 'string' && msg.k.length <= 24) {
      // a one-off event (a trick landed, an emote): passed straight on
      this.broadcast({ t: 'e', id: me.id, k: msg.k, v: typeof msg.v === 'number' ? msg.v : 0 }, ws);
    }
  }

  tick() {
    if (!this.players.size) { clearInterval(this.timer); this.timer = null; return; }
    const all = [];
    for (const p of this.players.values()) if (p.d && p.fresh) { all.push([p.id, p.d]); p.fresh = false; }
    if (!all.length) return;
    for (const [ws, me] of this.players) {
      const others = all.filter(a => a[0] !== me.id);
      if (others.length) this.send(ws, { t: 's', p: others });
    }
  }

  drop(ws) {
    const me = this.players.get(ws);
    if (!me) return;
    this.players.delete(ws);
    this.broadcast({ t: 'leave', id: me.id });
  }

  send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch (e) { this.drop(ws); } }
  broadcast(msg, except) { const s = JSON.stringify(msg); for (const ws of [...this.players.keys()]) if (ws !== except) { try { ws.send(s); } catch (e) { this.drop(ws); } } }
}

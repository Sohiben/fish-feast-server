// Fish Feast — authoritative multiplayer server
// Node + ws. Runs the real game loop; clients send input, server broadcasts state.
'use strict';
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;

// ---- World constants (keep in sync with the client) ----
const WORLD = { w: 4200, h: 3200 };
const FOOD_COUNT = 520;
const TARGET_FISH = 24;          // humans + bots kept around this many
const START_MASS = 14;
const SPAWN_SHIELD = 3.2;        // seconds of invulnerability after (re)spawn
const TICK_MS = 50;              // 20 Hz simulation
const SNAP_EVERY = 3;            // broadcast every 3rd tick (~6.7 Hz) + interpolation on client
const VIEW_R = 1500;             // food cull radius sent to each client
const MAX_FOOD_SENT = 220;
const COLORS = ["#ff7a5c","#ffb84d","#ffd34e","#6be37a","#4dd0e1","#5c9dff","#b07bff","#ff6fae","#8bd3ff","#ff9f68","#70e0c0","#f26d6d"];
const BOT_NAMES = ["Bubbles","Finn","Nemo","Chomp","Gilbert","Splash","Marlin","Dory","Reef King","Snapper","Guppy","Barracuda","Tuna","Wanda","Coral","Spike","Angler","Jaws Jr","Pablo","Zippy","Mako","Puffer"];

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
const massToR = (m) => Math.sqrt(m) * 3.4;
const fishSpeed = (m) => 230 * Math.pow(START_MASS / (m + START_MASS), 0.32);

let nextId = 1;
const fishes = new Map();   // id -> fish
let food = [];

function makeFoodPellet() {
  return { x: rand(0, WORLD.w), y: rand(0, WORLD.h), m: rand(0.8, 1.6), c: (Math.random() * COLORS.length) | 0 };
}
for (let i = 0; i < FOOD_COUNT; i++) food.push(makeFoodPellet());

function spawnPos() { return { x: rand(200, WORLD.w - 200), y: rand(200, WORLD.h - 200) }; }

function makeFish({ isBot, name, ws, mass }) {
  const p = spawnPos();
  const id = nextId++;
  const f = {
    id, name: (name || (isBot ? 'Fish' : 'Player')).slice(0, 14),
    isBot: !!isBot, ws: ws || null,
    x: p.x, y: p.y, vx: 0, vy: 0, dir: rand(0, Math.PI * 2),
    m: mass || START_MASS, cIdx: (Math.random() * COLORS.length) | 0,
    inx: 0, iny: 0,                 // desired direction (unit vector) from client / bot
    dead: false, safe: SPAWN_SHIELD,
    tx: p.x, ty: p.y, retarget: 0,  // bot wander target
  };
  fishes.set(id, f);
  return f;
}

function respawn(f) {
  const p = spawnPos();
  f.x = p.x; f.y = p.y; f.vx = 0; f.vy = 0;
  f.m = START_MASS; f.dead = false; f.safe = SPAWN_SHIELD; f.inx = 0; f.iny = 0;
}

// ---- Bots ----
function botCount() { let n = 0; for (const f of fishes.values()) if (f.isBot) n++; return n; }
function humanCount() { let n = 0; for (const f of fishes.values()) if (!f.isBot) n++; return n; }

function ensureBots() {
  const total = fishes.size;
  // keep arena lively but leave room for humans
  const want = Math.max(6, TARGET_FISH - humanCount());
  let bots = botCount();
  while (bots < want && total + (want - bots) <= TARGET_FISH + 8) {
    const i = (Math.random() * BOT_NAMES.length) | 0;
    makeFish({ isBot: true, name: BOT_NAMES[i], mass: Math.random() < 0.2 ? rand(40, 70) : rand(8, 34) });
    bots++;
  }
  // trim excess bots if too many humans joined
  if (humanCount() + botCount() > TARGET_FISH + 2) {
    for (const f of [...fishes.values()]) {
      if (f.isBot && humanCount() + botCount() > TARGET_FISH) fishes.delete(f.id);
    }
  }
}

function botThink(f) {
  f.retarget -= 1;
  const r = massToR(f.m);
  let threat = null, prey = null, tD = 1e9, pD = 1e9;
  for (const o of fishes.values()) {
    if (o === f || o.dead) continue;
    const d = dist2(f.x, f.y, o.x, o.y);
    if (o.m > f.m * 1.18) { if (d < tD) { tD = d; threat = o; } }
    else if (f.m > o.m * 1.18) { if (d < pD) { pD = d; prey = o; } }
  }
  let tx, ty;
  if (threat && tD < (r * 9) * (r * 9)) { tx = f.x - (threat.x - f.x); ty = f.y - (threat.y - f.y); f.retarget = 10; }
  else if (prey && pD < (r * 16) * (r * 16)) { tx = prey.x; ty = prey.y; f.retarget = 8; }
  else {
    if (f.retarget <= 0) {
      let best = null, bd = 1e9;
      for (let i = 0; i < food.length; i += 4) { const fo = food[i]; const d = dist2(f.x, f.y, fo.x, fo.y); if (d < bd) { bd = d; best = fo; } }
      if (best && bd < 900 * 900) { f.tx = best.x; f.ty = best.y; }
      else { f.tx = clamp(f.x + rand(-500, 500), 100, WORLD.w - 100); f.ty = clamp(f.y + rand(-500, 500), 100, WORLD.h - 100); }
      f.retarget = 40 + ((Math.random() * 40) | 0);
    }
    tx = f.tx; ty = f.ty;
  }
  const dx = tx - f.x, dy = ty - f.y; const d = Math.hypot(dx, dy) || 1;
  f.inx = dx / d; f.iny = dy / d;
}

// ---- Simulation ----
function eatFood(f) {
  const r = massToR(f.m);
  const r2 = r * r;
  for (let i = 0; i < food.length; i++) {
    const fo = food[i];
    if (dist2(f.x, f.y, fo.x, fo.y) < r2) { f.m += fo.m * 0.9; food[i] = makeFoodPellet(); }
  }
}

function step(dt) {
  // movement
  for (const f of fishes.values()) {
    if (f.dead) continue;
    if (f.isBot) botThink(f);
    if (f.safe > 0) f.safe -= dt;
    const sp = fishSpeed(f.m);
    const mag = Math.hypot(f.inx, f.iny);
    const want = mag > 0.05 ? 1 : 0;
    const nx = want ? f.inx / mag : 0, ny = want ? f.iny / mag : 0;
    f.vx = lerp(f.vx, nx * sp, 0.12);
    f.vy = lerp(f.vy, ny * sp, 0.12);
    f.x = clamp(f.x + f.vx * dt, 20, WORLD.w - 20);
    f.y = clamp(f.y + f.vy * dt, 20, WORLD.h - 20);
    if (Math.hypot(f.vx, f.vy) > 4) f.dir = Math.atan2(f.vy, f.vx);
    eatFood(f);
  }
  // fish vs fish
  const arr = [...fishes.values()];
  for (let i = 0; i < arr.length; i++) {
    const a = arr[i]; if (a.dead) continue;
    for (let j = i + 1; j < arr.length; j++) {
      const b = arr[j]; if (b.dead) continue;
      let big, small;
      if (a.m > b.m * 1.15) { big = a; small = b; }
      else if (b.m > a.m * 1.15) { big = b; small = a; }
      else continue;
      if (small.safe > 0) continue;
      const rbig = massToR(big.m);
      if (dist2(a.x, a.y, b.x, b.y) < rbig * rbig * 0.72) {
        big.m += small.m * 0.82;
        killFish(small);
      }
    }
  }
  // decay very large fish a touch for balance
  for (const f of fishes.values()) if (!f.dead && f.m > 140) f.m -= f.m * 0.01 * dt;
}

function killFish(f) {
  // scatter food where it died
  for (let k = 0; k < 4; k++) { food.push({ x: f.x + rand(-20, 20), y: f.y + rand(-20, 20), m: rand(1, 2), c: f.cIdx }); }
  while (food.length > FOOD_COUNT + 160) food.shift();
  if (f.isBot) {
    fishes.delete(f.id);
  } else {
    f.dead = true;
    send(f.ws, { t: 'dead', m: Math.round(f.m) });
  }
}

// ---- Networking ----
function send(ws, obj) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (_) {} } }

function leaderboard() {
  return [...fishes.values()].filter(f => !f.dead).sort((a, b) => b.m - a.m).slice(0, 8).map(f => [f.name, Math.round(f.m)]);
}

function broadcast() {
  const alive = [...fishes.values()].filter(f => !f.dead);
  const ranked = [...alive].sort((a, b) => b.m - a.m);
  const lb = leaderboard();
  // fish payload (all fish — small count)
  const fishPayload = alive.map(f => [f.id, Math.round(f.x), Math.round(f.y), Math.round(f.m), f.cIdx, f.name]);
  for (const f of fishes.values()) {
    if (f.isBot || !f.ws || f.ws.readyState !== 1) continue;
    // nearby food, capped
    const near = [];
    for (let i = 0; i < food.length; i++) {
      const fo = food[i];
      if (Math.abs(fo.x - f.x) < VIEW_R && Math.abs(fo.y - f.y) < VIEW_R) {
        near.push([Math.round(fo.x), Math.round(fo.y), Math.round(fo.m * 10) / 10, fo.c]);
        if (near.length >= MAX_FOOD_SENT) break;
      }
    }
    const rank = f.dead ? 0 : (ranked.indexOf(f) + 1);
    send(f.ws, {
      t: 's',
      you: { id: f.id, m: Math.round(f.m), dead: f.dead, safe: +f.safe.toFixed(2), rank, alive: alive.length },
      fish: fishPayload,
      food: near,
      lb,
    });
  }
}

const server = http.createServer((req, res) => {
  // basic health endpoint for hosts
  if (req.url === '/' || req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Fish Feast server OK — ' + humanCount() + ' players online'); return; }
  res.writeHead(404); res.end();
});

const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  let fish = null;
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch (_) { return; }
    if (msg.t === 'join') {
      if (fish) return;
      fish = makeFish({ isBot: false, name: msg.name, ws });
      send(ws, { t: 'welcome', id: fish.id, world: WORLD, colors: COLORS });
      ensureBots();
    } else if (msg.t === 'input' && fish && !fish.dead) {
      // unit-ish direction vector toward cursor
      const x = +msg.x || 0, y = +msg.y || 0;
      fish.inx = clamp(x, -1, 1); fish.iny = clamp(y, -1, 1);
    } else if (msg.t === 'respawn' && fish && fish.dead) {
      respawn(fish);
    }
  });
  ws.on('close', () => { if (fish) { fishes.delete(fish.id); ensureBots(); } });
  ws.on('error', () => {});
});

// loops
let tick = 0;
setInterval(() => {
  step(TICK_MS / 1000);
  if (++tick % SNAP_EVERY === 0) broadcast();
}, TICK_MS);
setInterval(ensureBots, 2000);
ensureBots();

server.listen(PORT, () => console.log('Fish Feast server listening on :' + PORT));

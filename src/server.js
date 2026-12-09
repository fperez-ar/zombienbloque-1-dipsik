const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const { fetchOsmData, fetchOsmMap, geocode, osmToMap, osmToMapFromJson, osmToXml } = require('./osm');
const { buildTerrain, heightAt } = require('./terrain');
const { buildAccurateBuildings } = require('./blosm');
const { stepZombie, flyAlt } = require('./zombies');

// public/metrics.js is an ES module; require() of ESM needs Node >= 22.12
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 12)) {
  console.error(`Node >= 22.12 required, running ${process.versions.node}. Run "nvm use" (see .nvmrc).`);
  process.exit(1);
}
const { WALK_IN, STEP_UP, interiorLevels } = require('../public/metrics.js');

const PORT = +process.env.PORT || 3000;
const LOG_LEVEL = (process.env.LOG_LEVEL || 'info').toLowerCase();
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const LOG_AT = LEVELS[LOG_LEVEL] ?? LEVELS.info;
function log(level, ...args) { if (LEVELS[level] >= LOG_AT) console[level === 'debug' ? 'log' : level](...args); }
if (!(LOG_LEVEL in LEVELS)) log('warn', `unknown LOG_LEVEL "${LOG_LEVEL}", using info`);
const TICK = 20, DT = 1 / TICK;
const MAX_ZOMBIES = 30;
const PUBLIC = path.join(__dirname, '..', 'public');
const THREE_DIR = path.join(__dirname, '..', 'node_modules', 'three', 'build');
const THREE_EXAMPLES = path.join(__dirname, '..', 'node_modules', 'three', 'examples', 'jsm');
const ITEM_CATEGORIES = ['drops', 'weapons', 'pickups', 'zombies'];
// Data dirs are overridable so tests can run against fixtures instead of the repo.
const ITEMS_DIR = path.resolve(process.env.ITEMS_DIR || path.join(__dirname, '..', 'items'));
const MAPS_DIR = path.resolve(process.env.MAPS_DIR || path.join(__dirname, '..', 'maps'));
const CONFIG_PATH = path.resolve(process.env.CONFIG_PATH || path.join(__dirname, '..', 'config.json'));
fs.mkdirSync(MAPS_DIR, { recursive: true });

function loadItems() {
  const out = {};
  for (const cat of ITEM_CATEGORIES) {
    out[cat] = JSON.parse(fs.readFileSync(path.join(ITEMS_DIR, cat + '.json'), 'utf8'));
  }
  return out;
}
function saveItems(next) {
  for (const cat of ITEM_CATEGORIES) {
    const data = next[cat] ?? items[cat];
    fs.writeFileSync(path.join(ITEMS_DIR, cat + '.json'), JSON.stringify(data, null, 2) + '\n');
  }
}
let items = loadItems();
let itemsReloadTimer = null;
fs.watch(ITEMS_DIR, { persistent: false }, () => {
  clearTimeout(itemsReloadTimer);
  itemsReloadTimer = setTimeout(() => {
    try {
      items = loadItems();
      log('info', 'items/ reloaded');
      broadcast({ t: 'items', items });
    } catch (e) { log('error', 'items/ NOT reloaded:', e.message); }
  }, 150);
});

/* ---------------- maps ---------------- */
const KIND_DEFAULT_H = { building: 8, road: 0.06, wall: 4, water: 0.05 };
/* One catalog for the editor and the server whitelist: public/buildings.js. */
const { BUILDING_MODELS: BUILDING_CATALOG } = require('../public/buildings.js');
const BUILDING_MODELS = new Set(BUILDING_CATALOG.map(m => m.id));
/* Enterable models: shell collision instead of the full box. Geometry comes from
   public/buildings.enter.json (tools/make_buildings.py) - the same file the
   client reads. Front of the model is local +Z; boxes are built in world units.
   Keep this in sync with enterGeom() in public/client.js. */
const ENTERABLE = require('../public/buildings.enter.json');
const PLAYER_EYE = 1.6;   // camera height above a player's feet
const GRID_CELL = 8;      // obstacle index cell size, meters
const enterCache = new WeakMap();
function enterParts(b) {
  let c = enterCache.get(b);
  if (c !== undefined) return c;
  const e = ENTERABLE[b.model];
  if (!e) { enterCache.set(b, null); return null; }
  const hw = e.halfW * b.w, hd = e.halfD * b.d;
  const ox = (e.ox || 0) * b.w, oy = (e.oy || 0) * b.d;   // walled envelope centre
  const tx = e.wall * b.w, tz = e.wall * b.d;
  const top = e.top * b.h, roof = (e.roof ?? 1) * b.h;
  // openings carry model-local x; shift them into envelope-local for face()
  const open = list => (list || []).map(([x, w, t]) => [x * b.w - ox, w * b.w, t * b.h]);
  const doors = open(e.doors), back = open(e.back);
  const tallest = Math.max(0, ...doors.map(d => d[2]), ...back.map(d => d[2]));
  if (tallest < WALK_IN) { enterCache.set(b, null); return null; } // too low to walk in: plain box
  const face = (z0, z1, ops) => {
    const out = [];
    let cur = -hw;
    for (const [cx, dw, dt] of ops.slice().sort((p, q) => p[0] - q[0])) {
      const a = Math.max(-hw, cx - dw), b2 = Math.min(hw, cx + dw);
      if (a > cur) out.push([cur, a, z0, z1, 0, top]);
      if (b2 > a && dt < top) out.push([a, b2, z0, z1, dt, top]);
      cur = Math.max(cur, b2);
    }
    if (cur < hw) out.push([cur, hw, z0, z1, 0, top]);
    return out;
  };
  const parts = [
    ...face(-hd, -hd + tz, back),
    [-hw, -hw + tx, -hd, hd, 0, top],
    [hw - tx, hw, -hd, hd, 0, top],
    ...face(hd - tz, hd, doors),
    [-hw, hw, -hd, hd, top, roof]
  ].map(([x0, x1, z0, z1, y0, y1]) => [x0 + ox, x1 + ox, z0 + oy, z1 + oy, y0, y1]);
  // interior floors + stair ramps: no collision needed (the client walks them),
  // but they must stop bullets and line of sight between storeys
  const iw = Math.max(.15, hw - tx), id = Math.max(.15, hd - tz);
  const lv = interiorLevels(e.levels, top);
  const sh = top / lv, sw = iw * .5, floors = [], slabs = [], ramps = [];
  for (let j = 0; j < lv - 1; j++) {
    const left = j % 2 === 0;
    const x0 = left ? ox - iw : ox + iw - sw, x1 = left ? ox - iw + sw : ox + iw;
    floors.push([x0, j * sh - .12, oy - id], [x1, (j + 1) * sh, oy + id]);   // ramp, sloped box
    ramps.push({ x0, x1, y0: j * sh, y1: (j + 1) * sh });
  }
  for (let k = 1; k < lv; k++) {
    const left = (k - 1) % 2 === 0;                                 // slab sits beside the arriving ramp
    const x0 = left ? ox - iw + sw : ox - iw, x1 = left ? ox + iw : ox + iw - sw;
    floors.push([x0, k * sh - .12, oy - id], [x1, k * sh, oy + id]);
    slabs.push([x0, x1, oy - id, oy + id, k * sh]);
  }
  const doorList = [
    ...doors.map(d => [d[0] + ox, oy + hd]),
    ...back.map(d => [d[0] + ox, oy - hd])
  ];
  c = {
    parts, floors,
    // iw/id: interior half extents (inside the walls), hw/hd: walled envelope,
    // tz: wall thickness along z - doors and navigation need all of them
    surf: { slabs, ramps, iw, id, hw, hd, tz, ox, oy, doors: doorList },
    walk: parts.filter(p => p[4] < WALK_IN).map(p => p.slice(0, 4))
  };
  enterCache.set(b, c);
  return c;
}
function shellOf(b) { return b.model ? enterParts(b) : null; }
function blockBaseY(b) { return Number.isFinite(b.y) ? b.y : heightAt(map.terrain, b.x, b.z); }
function toLocal(b, x, z) {
  const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const wx = x - b.x, wz = z - b.z;
  return [wx * ca + wz * sa, -wx * sa + wz * ca];
}

function num(v, d = 0) { return Number.isFinite(+v) ? +v : d; }
const waveModText = m => {
  if (!m) return '';
  const t = typeof m === 'string' ? m : m.target;
  return `increased ${t === 'bird' ? 'birds' : t === 'normal' ? 'normal zombies' : `${t} zombies`}`;
};
const pctText = v => `+${Math.round((v - 1) * 100)}%`;
function upgradeText(p) {
  return `speed ${pctText(p.up.speed)}, health ${pctText(p.up.health)}, drop ${pctText(p.up.drop)}`;
}
function zombieLabel(z) {
  const cfg = items.zombies[z.type] || {};
  return `${cfg.name || z.type} zombie #${z.id}`;
}
function sanitizeBlock(b) {
  const kind = typeof b.kind === 'string' ? b.kind : 'building';
  return {
    x: Math.round(num(b.x) * 100) / 100,
    z: Math.round(num(b.z) * 100) / 100,
    w: Math.max(0.2, Math.round(num(b.w, 2) * 100) / 100),
    d: Math.max(0.2, Math.round(num(b.d, 2) * 100) / 100),
    h: Math.max(0.02, Math.round(num(b.h, KIND_DEFAULT_H[kind] ?? 6) * 100) / 100),
    rot: ((Math.round(num(b.rot) * 10) / 10) % 360 + 360) % 360,
    kind, c: Math.abs(Math.trunc(num(b.c))) % 8,
    ...(kind === 'building' && BUILDING_MODELS.has(b.model) ? { model: b.model } : {}),
    solid: kind === 'road' || kind === 'water' ? false : b.solid !== false,
    ...(Number.isFinite(+b.y) && Math.abs(+b.y) <= 500 ? { y: Math.round(+b.y * 100) / 100 } : {}),
    ...(/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(b.color || '') ? { color: b.color.toLowerCase() } : {})
  };
}
function sanitizeTerrain(t) {
  if (!t || !Array.isArray(t.heights)) return undefined;
  const cols = Math.max(2, Math.min(257, Math.round(num(t.cols, 2))));
  const rows = Math.max(2, Math.min(257, Math.round(num(t.rows, 2))));
  const heights = t.heights.slice(0, cols * rows).map(h => Math.max(-1000, Math.min(1000, Math.round(num(h) * 100) / 100)));
  while (heights.length < cols * rows) heights.push(0);
  return {
    cols, rows, size: Math.max(20, Math.min(4000, Math.round(num(t.size, 150)))),
    rot: ((Math.round(num(t.rot) * 10) / 10) % 360 + 360) % 360,
    heights
  };
}
function pt(p) { return { x: Math.round(num(p.x) * 100) / 100, z: Math.round(num(p.z) * 100) / 100 }; }
function sanitizeMap(m, id) {
  return {
    id, name: String(m.name || id || 'map').slice(0, 60),
    size: Math.max(20, Math.min(2000, Math.round(num(m.size, 150)))),
    origin: m.origin && Number.isFinite(+m.origin.lat) ? m.origin : null,
    blocks: (Array.isArray(m.blocks) ? m.blocks : []).slice(0, 20000).map(sanitizeBlock),
    terrain: sanitizeTerrain(m.terrain),
    playerSpawns: (Array.isArray(m.playerSpawns) ? m.playerSpawns : []).slice(0, 64).map(pt),
    zombieSpawns: (Array.isArray(m.zombieSpawns) ? m.zombieSpawns : []).slice(0, 256).map(pt),
    itemSpawns: (Array.isArray(m.itemSpawns) ? m.itemSpawns : []).slice(0, 256).map(s => ({ ...pt(s), item: String(s.item || 'medkit'), respawn: Math.max(0, num(s.respawn, 20)) })),
    drops: m.drops && typeof m.drops === 'object' ? m.drops : undefined,
    waves: m.waves && typeof m.waves === 'object' ? m.waves : undefined
  };
}
function fallbackMap() {
  const blocks = [], size = 200;
  for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
    if (Math.abs(i) < 2 && Math.abs(j) < 2) continue;
    if ((i + j) % 3 === 0) continue;
    blocks.push(sanitizeBlock({ x: i * 22, z: j * 22, w: 9 + (Math.abs(i * 7 + j * 3) % 5), d: 7 + (Math.abs(i * 3 + j * 11) % 6), h: 5 + (Math.abs(i * 13 + j) % 4) * 2.5, kind: 'building', c: Math.abs(i * 5 + j * 3) % 5 }));
  }
  return sanitizeMap({ name: 'Default city', size, blocks,
    playerSpawns: [{ x: 0, z: 0 }, { x: 4, z: 3 }, { x: -4, z: -2 }],
    zombieSpawns: [{ x: 0, z: -50 }, { x: 50, z: 0 }, { x: 0, z: 50 }, { x: -50, z: 0 }, { x: 35, z: 35 }, { x: -35, z: -35 }],
    itemSpawns: [{ x: 8, z: 8, item: 'medkit' }, { x: -9, z: 6, item: 'ammo_box' }]
  }, 'default');
}
function listMaps() {
  return fs.readdirSync(MAPS_DIR).filter(f => f.endsWith('.json')).map(f => {
    const id = f.slice(0, -5);
    try {
      const m = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, f), 'utf8'));
      return { id, name: m.name || id, size: m.size, blocks: (m.blocks || []).length };
    } catch { return { id, name: id, broken: true }; }
  });
}
function readMap(id) {
  if (!/^[a-z0-9_-]{1,60}$/i.test(id)) return null;
  const f = path.join(MAPS_DIR, id + '.json');
  if (!fs.existsSync(f)) return null;
  try { return sanitizeMap(JSON.parse(fs.readFileSync(f, 'utf8')), id); } catch (e) { log('error', 'bad map', id, e.message); return null; }
}
function saveMap(id, m) {
  if (!/^[a-z0-9_-]{1,60}$/i.test(id)) throw new Error('invalid map id');
  const clean = sanitizeMap(m, id);
  fs.writeFileSync(path.join(MAPS_DIR, id + '.json'), JSON.stringify(clean, null, 1));
  return clean;
}
function loadConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; } }
function saveConfig(c) { fs.writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2)); }

let activeId = loadConfig().map || 'default';
let map = readMap(activeId) || fallbackMap();
if (!readMap(activeId)) { try { saveMap('default', map); } catch (e) { console.log(e.message); } activeId = 'default'; }

function applyMapFile(id) {
  const m = readMap(id);
  if (!m) return false;
  map = m;
  obstacles.length = 0; obstacles.push(...map.blocks);
  resetGrid();
  arena = map.size / 2;
  resetGame();
  broadcast({ t: 'map', map, arena, obstacles, spawn: map.playerSpawns[0] || { x: 0, z: 0 } });
  return true;
}

function setActive(id) {
  if (!applyMapFile(id)) return false;
  activeId = id;
  saveConfig({ ...loadConfig(), map: id });
  toast(`Map: ${map.name}`);
  return true;
}

/* ---------------- http ---------------- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream' };

function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '', size = 0;
    req.setEncoding('utf8');
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
function json(res, code, obj) { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(s); }

async function api(req, res, url, q) {
  const m = url.match(/^\/api\/maps\/([^/]+)$/);
  try {
    if (url === '/api/maps' && req.method === 'GET') return json(res, 200, { active: activeId, maps: listMaps() });
    if (m) {
      const id = m[1];
      if (req.method === 'GET') { const map = readMap(id); return map ? json(res, 200, map) : json(res, 404, { error: 'not found' }); }
      if (req.method === 'PUT' || req.method === 'POST') {
        const map = saveMap(id, JSON.parse(await readBody(req)));
        if (id === activeId) applyMapFile(id);
        return json(res, 200, { ok: true, map });
      }
      if (req.method === 'DELETE') {
        if (id === activeId) return json(res, 400, { error: 'cannot delete the active map — activate another map first' });
        const f = path.join(MAPS_DIR, id + '.json');
        if (fs.existsSync(f)) fs.unlinkSync(f);
        return json(res, 200, { ok: true });
      }
    }
    if (url === '/api/active' && req.method === 'POST') {
      const { id } = JSON.parse(await readBody(req));
      return json(res, setActive(id) ? 200 : 404, { ok: !!readMap(id), active: activeId });
    }
    if (url === '/api/items') {
      if (req.method === 'GET') return json(res, 200, items);
      if (req.method === 'PUT') {
        const next = JSON.parse(await readBody(req));
        JSON.stringify(next); // validate serializable
        if (!next.weapons || !next.zombies || !next.pickups) throw new Error('items need weapons, zombies and pickups');
        saveItems(next);
        items = next; broadcast({ t: 'items', items });
        return json(res, 200, { ok: true });
      }
    }
    if (url === '/api/osm' && req.method === 'GET') {
      const maxSize = q.get('big') ? 2000 : 1200;
      const lat = +q.get('lat'), lon = +q.get('lon'), size = Math.max(40, Math.min(maxSize, +q.get('size') || 150));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(res, 400, { error: 'lat/lon required' });
      const map = await fetchOsmMap({ lat, lon, size, name: q.get('name') || undefined });
      await withTerrain(map, { lat, lon, size: map.size });
      return json(res, 200, map);
    }
    if (url === '/api/osm-blosm' && req.method === 'GET') {
      const maxSize = q.get('big') ? 2000 : 1200;
      const lat = +q.get('lat'), lon = +q.get('lon'), size = Math.max(40, Math.min(maxSize, +q.get('size') || 150));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(res, 400, { error: 'lat/lon required' });
      const name = q.get('name') || undefined;
      const { osm, bbox } = await fetchOsmData({ lat, lon, size });
      const map = osmToMap(osm, { bbox, name, size });
      map.size = Math.round(size);
      const accurate = await buildAccurateBuildings({ lat, lon, size, xml: osmToXml(osm) });
      map.blocks = map.blocks.filter(b => b.kind !== 'building').concat(accurate.blocks);
      map.stats = { ...(map.stats || {}), buildings: accurate.blocks.length, blosm: true, blosmMs: accurate.ms };
      await withTerrain(map, { lat, lon, size: map.size });
      return json(res, 200, map);
    }
    if (url === '/api/osm-raw' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (!body || !Array.isArray(body.elements)) return json(res, 400, { error: 'elements[] required' });
      const map = osmToMapFromJson({ elements: body.elements }, { name: body.name, size: body.size });
      if (map.origin && Number.isFinite(+map.origin.lat)) await withTerrain(map, { lat: +map.origin.lat, lon: +map.origin.lon, size: map.size });
      return json(res, 200, map);
    }
    if (url === '/api/geocode' && req.method === 'GET') return json(res, 200, await geocode(q.get('q') || ''));
    return json(res, 404, { error: 'unknown endpoint' });
  } catch (e) {
    return json(res, 500, { error: e.message });
  }
}

async function withTerrain(map, { lat, lon, size }) {
  try {
    const terrain = await buildTerrain({ lat, lon, size });
    terrain.size = Math.round(size);
    map.terrain = terrain;
    for (const b of map.blocks) {
      b.y = Math.round((heightAt(terrain, b.x, b.z) + (+b.y0 || 0)) * 100) / 100;
      delete b.y0;
    }
    map.stats = { ...(map.stats || {}), elevation: [terrain.min, terrain.max] };
  } catch (e) {
    log('warn', '[terrain] unavailable:', e.message);
  }
}

function handler(req, res) {
  const parsed = new URL(req.url, 'http://x');
  const url = decodeURIComponent(parsed.pathname);
  if (url.startsWith('/api/')) return api(req, res, url, parsed.searchParams);
  const isThree = url.startsWith('/three/');
  const isEx = url.startsWith('/three-examples/');
  const base = isThree ? THREE_DIR : isEx ? THREE_EXAMPLES : PUBLIC;
  const file = path.join(base, isThree ? url.slice(7) : isEx ? url.slice(16) : (url === '/' ? 'index.html' : url === '/editor' ? 'editor.html' : url));
  if (!file.startsWith(base)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const keyPath = path.join(__dirname, '..', 'key.pem'), certPath = path.join(__dirname, '..', 'cert.pem');
const useTLS = fs.existsSync(keyPath) && fs.existsSync(certPath);
const server = useTLS
  ? https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, handler)
  : http.createServer(handler);
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 * 1024 });

/* ---------------- game state ---------------- */
let arena = map.size / 2;
const obstacles = map.blocks.slice();

function pushOut(o, r) {
  for (const b of obstacles) {
    if (b.solid === false) continue;
    const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    const wx = o.x - b.x, wz = o.z - b.z;
    let lx = wx * ca + wz * sa, lz = -wx * sa + wz * ca;
    if (b.model === 'stairs') {
      // a walker climbs the ramp while its surface stays within one step
      const cz = Math.max(-b.d / 2, Math.min(lz, b.d / 2));
      if (b.w / 2 >= Math.abs(lx) && blockBaseY(b) + b.h * (0.5 - cz / b.d) <= o.y + STEP_UP) continue;
    }
    const shell = shellOf(b);
    const rects = shell ? shell.walk : [[-b.w / 2, b.w / 2, -b.d / 2, b.d / 2]];
    let moved = false;
    for (const [x0, x1, z0, z1] of rects) {
      const cx = Math.max(x0, Math.min(lx, x1));
      const cz = Math.max(z0, Math.min(lz, z1));
      const dx = lx - cx, dz = lz - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        lx = cx + dx / d * r; lz = cz + dz / d * r;
      } else {
        const pxl = lx - x0, pxr = x1 - lx, pzl = lz - z0, pzr = z1 - lz;
        const m = Math.min(pxl, pxr, pzl, pzr);
        if (m === pxl) lx = x0 - r;
        else if (m === pxr) lx = x1 + r;
        else if (m === pzl) lz = z0 - r;
        else lz = z1 + r;
      }
      moved = true;
    }
    if (!moved) continue;
    o.x = b.x + lx * ca - lz * sa;
    o.z = b.z + lx * sa + lz * ca;
  }
}

/* ---------------- walkers: ground height + rudimentary pathing ----------------
   Zombies sample the highest walkable surface under them (terrain, a stairs
   ramp or a generated interior floor) and steer around solid blocks instead
   of rubbing along the first wall they meet. */
let obstacleGrid = null;
function resetGrid() { obstacleGrid = null; }
function buildGrid() {
  obstacleGrid = new Map();
  for (const b of obstacles) {
    if (b.solid === false) continue;
    const rad = Math.hypot(b.w, b.d) / 2;
    const i0 = Math.floor((b.x - rad) / GRID_CELL), i1 = Math.floor((b.x + rad) / GRID_CELL);
    const j0 = Math.floor((b.z - rad) / GRID_CELL), j1 = Math.floor((b.z + rad) / GRID_CELL);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = i + ',' + j;
      let a = obstacleGrid.get(k);
      if (!a) { a = []; obstacleGrid.set(k, a); }
      a.push(b);
    }
  }
}
const nearBuf = [];
function nearBlocks(x, z) {
  if (!obstacleGrid) buildGrid();
  nearBuf.length = 0;
  const a = obstacleGrid.get(Math.floor(x / GRID_CELL) + ',' + Math.floor(z / GRID_CELL));
  if (a) for (const b of a) if (!nearBuf.includes(b)) nearBuf.push(b);
  return nearBuf;
}
function stairTopAt(b, x, z) {
  const [lx, lz] = toLocal(b, x, z);
  if (Math.abs(lx) > b.w / 2 || Math.abs(lz) > b.d / 2) return -Infinity;
  return blockBaseY(b) + b.h * (0.5 - lz / b.d);   // model rises toward local -Z
}
function interiorTopAt(b, x, z, lim) {
  const c = shellOf(b);
  if (!c || !c.surf) return -Infinity;
  const [lx, lz] = toLocal(b, x, z);
  const base = blockBaseY(b);
  let best = -Infinity;
  for (const [x0, x1, z0, z1, hy] of c.surf.slabs) {
    if (lx < x0 || lx > x1 || lz < z0 || lz > z1) continue;
    const h = base + hy;
    if (h <= lim && h > best) best = h;
  }
  const oz = c.surf.oy;
  if (Math.abs(lz - oz) <= c.surf.id) for (const r of c.surf.ramps) {
    if (lx < r.x0 || lx > r.x1) continue;
    const t = Math.max(0, Math.min(1, (lz - oz + c.surf.id) / (2 * c.surf.id)));
    const h = base + r.y0 + (r.y1 - r.y0) * t;
    if (h <= lim && h > best) best = h;
  }
  return best;
}
function walkGround(x, z, y) {
  let g = heightAt(map.terrain, x, z);
  const lim = (Number.isFinite(y) ? y : g) + STEP_UP;
  for (const b of nearBlocks(x, z)) {
    if (b.solid === false || !b.model) continue;
    const h = b.model === 'stairs' ? stairTopAt(b, x, z) : interiorTopAt(b, x, z, lim);
    if (h > g && h <= lim) g = h;
  }
  return g;
}
function discHit(lx, lz, x0, x1, z0, z1, r) {
  const px = Math.max(x0, Math.min(lx, x1)), pz = Math.max(z0, Math.min(lz, z1));
  const dx = lx - px, dz = lz - pz;
  return dx * dx + dz * dz < r * r;
}
// True when a walker disc at (x, z, y) overlaps a solid part of a block.
function blockedAt(x, z, y, r) {
  const lim = y + STEP_UP;
  for (const b of nearBlocks(x, z)) {
    if (b.solid === false) continue;
    const base = blockBaseY(b);
    const [lx, lz] = toLocal(b, x, z);
    if (b.model === 'stairs') {
      // the ramp itself is walkable; only its too-high part is a wall
      const cz = Math.max(-b.d / 2, Math.min(lz, b.d / 2));
      if (base + b.h * (0.5 - cz / b.d) <= lim) continue;
    }
    const shell = shellOf(b);
    if (shell) {
      for (const [x0, x1, z0, z1, y0, y1] of shell.parts) {
        if (y >= base + y1 - 0.05 || base + y0 > y + WALK_IN) continue;
        if (discHit(lx, lz, x0, x1, z0, z1, r)) return true;
      }
    } else if (y < base + b.h - 0.05 && discHit(lx, lz, -b.w / 2, b.w / 2, -b.d / 2, b.d / 2, r)) return true;
  }
  return false;
}
function clearPath(x, z, ang, probe, r, y) {
  const cx = Math.cos(ang), cz = Math.sin(ang);
  return !blockedAt(x + cx * probe * .5, z + cz * probe * .5, y, r) &&
         !blockedAt(x + cx * probe, z + cz * probe, y, r);
}
// Probe a few headings around the straight line to the target; keep the last
// detour side so a walker rounds a corner instead of jittering on it.
function walkStep(z, tx, tz, len, r) {
  const y = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
  const dx = tx - z.x, dz = tz - z.z, dist = Math.hypot(dx, dz) || 1e-3;
  const base = Math.atan2(dz, dx), side = z.side || 1;
  const probe = Math.min(dist, Math.max(len, 0.9)) + r;
  let ang = base;
  for (const o of [0, .45 * side, -.45 * side, .9 * side, -.9 * side, 1.57 * side, -1.57 * side]) {
    if (clearPath(z.x, z.z, base + o, probe, r, y)) {
      ang = base + o;
      if (o !== 0) z.side = o > 0 ? 1 : -1;
      break;
    }
  }
  z.x += Math.cos(ang) * len;
  z.z += Math.sin(ang) * len;
}

// Enterable building the walker is inside, if any.
// Inside the walls, not just inside the footprint: the band between the walls
// and the block bounds is still outside, and a walker that counts as "inside"
// there stops heading for a door and rubs along the wall instead.
function inShell(s, lx, lz) {
  return Math.abs(lx - s.ox) <= s.iw && Math.abs(lz - s.oy) <= s.id;
}
function buildingAt(z) {
  for (const b of nearBlocks(z.x, z.z)) {
    const c = b.model && shellOf(b);
    if (!c || !c.surf) continue;
    const [lx, lz] = toLocal(b, z.x, z.z);
    if (!inShell(c.surf, lx, lz)) continue;
    if (z.y >= blockBaseY(b) + b.h - 0.05) continue;
    return b;
  }
  return null;
}
// Same, but for an arbitrary point (the target), so a walker knows where to go.
function shellAtPoint(x, y, z) {
  for (const b of nearBlocks(x, z)) {
    const c = b.model && shellOf(b);
    if (!c || !c.surf) continue;
    const [lx, lz] = toLocal(b, x, z);
    if (!inShell(c.surf, lx, lz)) continue;
    const base = blockBaseY(b);
    if (y < base + 1 || y > base + b.h - 0.3) continue;
    return b;
  }
  return null;
}
// Nearest door of `b`, as a waypoint outside it. The goal must change once the
// walker is at the mouth (aim through the doorway), otherwise it parks 1 m out
// in front of the door and never enters. Behind or beside the envelope it first
// aims for the corner on its own side - steering alone cannot round a block.
function doorGoal(z, b, leave) {
  if (!b) return null;
  const c = shellOf(b), s = c && c.surf;
  if (!s || !s.doors.length) return null;
  const [lx, lz] = toLocal(b, z.x, z.z);
  let d = s.doors[0], bd = Infinity;
  for (const q of s.doors) {
    const dd = Math.hypot(q[0] - lx, q[1] - lz);
    if (dd < bd) { bd = dd; d = q; }
  }
  const n = d[1] - s.oy >= 0 ? 1 : -1;        // face the door is on
  const dep = (lz - s.oy) * n;                // + on that face, - behind the block
  const lat = lx - d[0];
  const side = lx >= s.ox ? 1 : -1;
  const room = d[1] - n * (s.tz + 0.6);       // 0.6 m past the inner wall face
  const inside = Math.abs(lx - s.ox) <= s.iw && Math.abs(lz - s.oy) <= s.id;
  let gx = d[0], gz;
  if (leave) {
    if (!inside) return null;                 // already outside
    gz = d[1] + n * 1.6;                      // out through the door
  } else if (inside) gz = room;               // already in the room
  else if (dep > s.hd) {                                    // in front of the door face
    if (dep > s.hd + 1.6 || Math.abs(lat) > 1.0) gz = d[1] + n * 1.2;   // line up with the door
    else gz = room;                                         // at the mouth: cross the threshold
  } else if (Math.abs(lx - s.ox) > s.hw) {                  // beside the block: round the front corner
    gx = s.ox + side * (s.hw + 1); gz = s.oy + n * (s.hd + 1);
  } else if (dep < -s.hd + s.tz) {                          // behind it: round the back corner first
    gx = s.ox + side * (s.hw + 1); gz = s.oy - n * (s.hd + 1);
  } else gz = room;
  const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  return { x: b.x + gx * ca - gz * sa, z: b.z + gx * sa + gz * ca };
}
// Waypoint on the next storey ramp: walk to the low end first, then up the
// lane. Downwards it is the mirror image (high end first, then the low end).
function rampGoal(z, b, up, skip) {
  const c = shellOf(b), base = blockBaseY(b), id = c.surf.id, ramps = c.surf.ramps;
  const [lx, lz] = toLocal(b, z.x, z.z);
  const wp = (r, gz) => {
    const cx = (r.x0 + r.x1) / 2;
    const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    return { x: b.x + cx * ca - gz * sa, z: b.z + cx * sa + gz * ca };
  };
  let n = z.nav;
  if (!n || n.b !== b || n.up !== up || !ramps[n.i]) {
    let r = null;
    for (const q of ramps) {
      const y0 = base + q.y0, y1 = base + q.y1;
      const hit = q !== skip && (up ? y1 > z.y + 0.4 : (y1 <= z.y + STEP_UP && y0 < z.y - 0.4));
      if (hit && (!r || (up ? y1 < base + r.y1 : y1 > base + r.y1))) r = q;
    }
    if (!r) { z.nav = null; return null; }
    n = z.nav = { b, up, i: ramps.indexOf(r), p: 0 };
  }
  const r = ramps[n.i], top = base + r.y1, bot = base + r.y0, { ox, oy } = c.surf;
  const inLane = lx >= r.x0 - 0.1 && lx <= r.x1 + 0.1 && Math.abs(lz - oy) <= id;
  const t = Math.max(0, Math.min(1, (lz - oy + id) / (2 * id)));
  const surf = bot + (r.y1 - r.y0) * t;          // deck height under the walker
  // p0: line up with the entry end of the ramp, p1: walk it to the far end.
  // Start the climb once the deck is low enough to step onto; the .9 slack on
  // the way back keeps a walker from stalling on a borderline deck edge.
  if (n.p === 0 && inLane && surf <= z.y + 0.45) n.p = 1;
  else if (n.p === 1 && surf > z.y + 0.9) n.p = 0;
  const farEnd = up ? lz - oy > id - 1.6 && z.y > top - 0.45 : lz - oy < -id + 1.6 && z.y < bot + 0.45;
  if (n.p === 1 && farEnd) {
    z.nav = null;
    if (!up) return null;                       // down: back on the ground
    // up: step sideways onto the storey slab before heading for the next ramp
    const side = (r.x0 + r.x1) / 2 < ox ? r.x1 + 1 : r.x0 - 1;
    const a2 = (b.rot || 0) * Math.PI / 180, c2 = Math.cos(a2), s2 = Math.sin(a2);
    const gz = Math.max(oy - id + 0.5, Math.min(oy + id - 0.5, lz));
    return { x: b.x + side * c2 - gz * s2, z: b.z + side * s2 + gz * c2 };
  }
  return n.p === 0
    ? wp(r, up ? oy - id + 0.5 : oy + id - 0.5)
    : wp(r, up ? oy + id - 0.1 : oy - id + 0.1);
}

/* Placeable barricades. Each one is a solid block pushed into `obstacles`
   so bullets, rockets, players and zombies all treat it as world geometry. */
const barricades = new Map();
function barricadeBlock(def, id, x, z, rot, y) {
  return {
    x, z,
    w: Math.max(0.3, num(def.w, 3)), d: Math.max(0.2, num(def.d, 0.55)), h: Math.max(0.3, num(def.h, 2.2)),
    rot, kind: 'barricade', c: 0, solid: true, y, bid: id
  };
}
function dropBarricade(id) {
  const b = barricades.get(id);
  if (!b) return;
  barricades.delete(id);
  const i = obstacles.indexOf(b.block);
  if (i >= 0) { obstacles.splice(i, 1); resetGrid(); }
  broadcast({ t: 'bdown', x: r2(b.block.x), y: r2(b.block.y), z: r2(b.block.z), color: b.color });
}
function clearBarricades() {
  for (const id of [...barricades.keys()]) {
    const b = barricades.get(id);
    barricades.delete(id);
    const i = obstacles.indexOf(b.block);
    if (i >= 0) { obstacles.splice(i, 1); resetGrid(); }
  }
}
function damageBarricade(b, dmg) {
  if (!b || !dmg || !barricades.has(b.id)) return false;
  b.hp -= dmg;
  if (b.hp > 0) return false;
  dropBarricade(b.id);
  return true;
}
function placeBarricade(p, w, o, fwd, yaw) {
  const maxR = num(w.placeRange, num(w.range, 14));
  let best = maxR, blocked = false;
  if (fwd[1] < -1e-4) best = Math.min(best, -o[1] / fwd[1]);
  for (const b of obstacles) {
    if (b.solid === false) continue;
    const t = blockRay(b, o, fwd);
    if (t >= 0 && t < best) { best = t; blocked = true; }
  }
  // Aiming at a wall drops the barricade on the ground just in front of it.
  if (blocked) best = Math.max(0.7, best - 0.45);
  let x = o[0] + fwd[0] * best, z = o[2] + fwd[2] * best;
  const dx = x - p.pos[0], dz = z - p.pos[2], dv = Math.hypot(dx, dz);
  if (dv < 1.2) {
    x = dv > 1e-4 ? p.pos[0] + dx / dv * 1.2 : p.pos[0];
    z = dv > 1e-4 ? p.pos[2] + dz / dv * 1.2 : p.pos[2] - 1.2;
  }
  x = Math.max(-arena + 1, Math.min(arena - 1, x));
  z = Math.max(-arena + 1, Math.min(arena - 1, z));
  for (const b of barricades.values()) if (Math.hypot(b.block.x - x, b.block.z - z) < 1) return false;
  const rot = ((-yaw * 180 / Math.PI) % 360 + 360) % 360;
  const y = heightAt(map.terrain, x, z);
  const id = nextId++;
  const hp = Math.max(1, num(w.hp, 300));
  const block = barricadeBlock(w, id, r2(x), r2(z), rot, r2(y));
  barricades.set(id, {
    id, key: p.cur, block, hp, maxHp: hp, color: w.color || '#b07a3f',
    owner: p.id, thorns: Math.max(0, num(w.thorns, 0))
  });
  obstacles.push(block);
  resetGrid();
  broadcast({ t: 'placed', id, key: p.cur, x: r2(x), y: r2(y), z: r2(z), rot, color: w.color || '#b07a3f' });
  return true;
}

function blockRay(b, o, d) {
  const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const wx = o[0] - b.x, wz = o[2] - b.z;
  const lo = [wx * ca + wz * sa, o[1], -wx * sa + wz * ca];
  const ld = [d[0] * ca + d[2] * sa, d[1], -d[0] * sa + d[2] * ca];
  const shell = shellOf(b);
  if (shell) {
    // shell: each wall/roof part is its own box, so shots pass through the door
    let best = -1;
    for (const [x0, x1, z0, z1, y0, y1] of shell.parts) {
      const t = rayBox(lo, ld, [x0, y0, z0], [x1, y1, z1]);
      if (t >= 0 && (best < 0 || t < best)) best = t;
    }
    for (let i = 0; i < shell.floors.length; i += 2) {
      const t = rayBox(lo, ld, shell.floors[i], shell.floors[i + 1]);
      if (t >= 0 && (best < 0 || t < best)) best = t;
    }
    return best;
  }
  return rayBox(lo, ld, [-b.w / 2, 0, -b.d / 2], [b.w / 2, b.h, b.d / 2]);
}

function rayBox(o, d, min, max) {
  let tmin = 0, tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < min[i] || o[i] > max[i]) return -1; }
    else {
      let t1 = (min[i] - o[i]) / d[i], t2 = (max[i] - o[i]) / d[i];
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
      if (tmin > tmax) return -1;
    }
  }
  return tmin;
}

let nextId = 1, spawnCursor = 0;
const players = new Map(), zombies = new Map(), pickups = new Map(), rockets = [];
const game = { n: 0, state: 'intermission', timer: 5, toSpawn: 0, spawnCd: 0 };
// Global powerup effects. All players share these timers; until values are epoch ms.
const gfx = { dmgUntil: 0, dmgMult: 2, invUntil: 0, slowUntil: 0, slowMul: 0.35, moonUntil: 0, moonGravity: 8, moonJump: 8, waveMod: null, nextWaveMod: null };
function clearEffects() {
  Object.assign(gfx, { dmgUntil: 0, dmgMult: 2, invUntil: 0, slowUntil: 0, slowMul: 0.35, moonUntil: 0, moonGravity: 8, moonJump: 8, waveMod: null, nextWaveMod: null });
}
let respawnQueue = [];

const r2 = v => Math.round(v * 100) / 100;
spawnMapItems();
function send(p, m) { if (p.ws.readyState === 1) p.ws.send(JSON.stringify(m)); }
function broadcast(m) { const s = JSON.stringify(m); for (const c of wss.clients) if (c.readyState === 1) c.send(s); }
const toast = text => broadcast({ t: 'msg', text });

function spawnPoint() {
  const list = map.playerSpawns;
  if (list.length) return list[spawnCursor++ % list.length];
  return { x: 0, z: 0 };
}
const PERKS = new Set(['tank', 'glass', 'cannon', 'sniper', 'hopper', 'rapid', 'backfire']);
const perkHpMul = perk => perk === 'tank' ? 1.2 : perk === 'glass' ? 0.8 : perk === 'cannon' ? 0.6 : 1;
const perkDmgMul = perk => perk === 'sniper' ? 1.25 : perk === 'cannon' ? 1.2 : 1;
function resetPlayer(p, full) {
  p.alive = true;
  if (full) {
    p.maxHp = 100 * perkHpMul(p.perk); p.up = { speed: 1, health: 1, drop: 1 };
    p.weapons = { pistol: true }; p.ammo = {}; p.cur = 'pistol';
    p.score = 0; p.kills = 0;
  }
  p.hp = p.maxHp;
  const s = spawnPoint();
  p.pos = [s.x, heightAt(map.terrain, s.x, s.z), s.z];
}
function newPlayer(ws, name, perk) {
  const p = { id: nextId++, ws, name: String(name || 'Player').slice(0, 16) || 'Player', yaw: 0, pitch: 0, lastShot: 0, perk: PERKS.has(perk) ? perk : '' };
  resetPlayer(p, true);
  return p;
}

function spawnMapItems() {
  pickups.clear(); respawnQueue = [];
  for (const s of map.itemSpawns) addMapItem(s);
}
function addMapItem(s) {
  const id = nextId++;
  pickups.set(id, { id, item: s.item, x: s.x, z: s.z, expires: Infinity, spawn: s });
}

function startWave() {
  game.n++; game.state = 'active';
  gfx.waveMod = gfx.nextWaveMod; gfx.nextWaveMod = null;
  const w = map.waves || {};
  game.toSpawn = (w.base ?? 6) + (w.perWave ?? 4) * game.n; game.spawnCd = 0;
  toast(`Wave ${game.n} - ${game.toSpawn} zombies${gfx.waveMod ? ` - ${waveModText(gfx.waveMod)}` : ''}`);
}
function endWave() {
  game.state = 'intermission'; game.timer = 8; gfx.waveMod = null;
  for (const p of players.values()) {
    if (!p.alive) resetPlayer(p, false); else p.hp = Math.min(p.maxHp, p.hp + 20);
  }
  toast(`Wave ${game.n} cleared. Downed players are back up.`);
}
function resetGame() {
  game.n = 0; game.state = 'intermission'; game.timer = 5; clearEffects();
  zombies.clear(); rockets.length = 0; clearBarricades(); spawnMapItems();
  for (const p of players.values()) { resetPlayer(p, true); send(p, { t: 'restart', spawn: p.pos }); }
  toast('New game');
}
// Weighted spawn table. Each zombie type spawns with weight + weightPerWave * (wave - minWave),
// clamped to [0, maxWeight]. "normal" takes whatever chance is left over.
// A next-wave modifier multiplies the target type's weight by `mult`.
function pickType() {
  const mod = gfx.waveMod;
  const target = mod && (typeof mod === 'string' ? mod : mod.target);
  const mult = mod && typeof mod === 'object' ? num(mod.mult, 2) : 1;
  const n = game.n, list = [];
  let total = 0;
  for (const [k, c] of Object.entries(items.zombies)) {
    if (k === 'normal' || (n < num(c.minWave, 0) && k !== target)) continue;
    let w = Math.min(num(c.maxWeight, 1), Math.max(0, num(c.weight, 0) + num(c.weightPerWave, 0) * (n - num(c.minWave, 0))));
    if (k === target) w *= mult;
    if (w > 0) { list.push([k, w]); total += w; }
  }
  let rest = Math.max(0, 1 - total);
  if (target === 'normal') rest *= mult;
  if (rest > 0) list.push(['normal', rest]);
  if (!list.length) return 'normal';
  let r = Math.random() * (total + rest);
  for (const [k, w] of list) { r -= w; if (r <= 0) return k; }
  return list[list.length - 1][0];
}
function zombieSpawnPos() {
  const list = map.zombieSpawns;
  if (list.length) {
    const s = list[Math.floor(Math.random() * list.length)];
    return { x: s.x, z: s.z };
  }
  const a = Math.random() * 6.283, rad = arena - 1.5;
  return { x: Math.cos(a) * rad, z: Math.sin(a) * rad };
}
function spawnZombie() {
  const type = pickType(), cfg = items.zombies[type] || items.zombies.normal;
  const s = zombieSpawnPos();
  const maxHp = (40 + 8 * game.n) * (cfg.hp || 1);
  const z = { id: nextId++, type, x: s.x, z: s.z, r: 0, hp: maxHp, maxHp, last: 0 };
  z.y = heightAt(map.terrain, s.x, s.z);
  if (cfg.fly) {
    z.y += flyAlt(cfg);
    z.cruise = z.y;
    z.mode = 'climb';
    z.timer = 1 + Math.random() * 2;
  }
  zombies.set(z.id, z);
}

function dropConfig() { return map.drops && map.drops.table ? map.drops : items.drops; }
function rollDrop(z, killer) {
  const d = dropConfig(), cfg = items.zombies[z.type] || {};
  const up = killer?.up?.drop ?? 1;
  if (Math.random() > d.baseChance * (cfg.dropMult ?? 1) * up) return;
  const pool = d.table.filter(e => (e.minWave || 0) <= game.n && items.pickups[e.item]);
  const total = pool.reduce((s, e) => s + (e.weight || 0), 0);
  if (!total) return;
  let r = Math.random() * total, pick = pool[0];
  for (const e of pool) { r -= e.weight || 0; if (r <= 0) { pick = e; break; } }
  const id = nextId++;
  pickups.set(id, { id, item: pick.item, x: z.x, z: z.z, expires: Date.now() + (d.lifetime || 30) * 1000 });
}
function applyPowerup(def, key) {
  const now = Date.now(), until = now + num(def.duration, 15) * 1000;
  switch (def.effect) {
    case 'invulnerability': gfx.invUntil = Math.max(gfx.invUntil, until); break;
    case 'bullet_time': gfx.slowUntil = Math.max(gfx.slowUntil, until); gfx.slowMul = num(def.slow, 0.35); break;
    case 'moon_gravity':
      gfx.moonUntil = Math.max(gfx.moonUntil, until);
      gfx.moonGravity = num(def.gravity, 8);
      gfx.moonJump = num(def.jump, 8);
      break;
    case 'next_wave': {
      const target = items.zombies[def.target] ? def.target : 'normal';
      gfx.nextWaveMod = { target, mult: Math.max(1, num(def.mult, 2)) };
      toast(`Next wave: ${waveModText(gfx.nextWaveMod)}`);
      return;
    }
    case 'double_damage':
      gfx.dmgUntil = Math.max(gfx.dmgUntil, until);
      gfx.dmgMult = num(def.mult, 2);
      break;
    default:
      console.warn(`powerup ${key}: unknown effect "${def.effect}"`);
      toast(`${def.label || key}: unknown effect`);
      return;
  }
  toast(def.label || key);
}
function applyPickup(p, key) {
  const def = items.pickups[key];
  if (!def) return true;
  switch (def.type) {
    case 'health':
      if (p.hp >= p.maxHp) return false;
      p.hp = Math.min(p.maxHp, p.hp + def.amount); break;
    case 'ammo': {
      let any = false;
      for (const w of Object.keys(p.weapons)) {
        const wd = items.weapons[w];
        if (!wd || wd.infinite) continue;
        p.ammo[w] = Math.min(wd.maxAmmo, (p.ammo[w] || 0) + Math.ceil(wd.maxAmmo * def.fraction));
        any = true;
      }
      if (!any) return false; break;
    }
    case 'weapon': {
      const wd = items.weapons[def.weapon];
      if (!wd) return true;
      if (p.perk === 'rapid') for (const k of Object.keys(p.weapons)) {
        if (k !== 'pistol' && k !== def.weapon) { delete p.weapons[k]; delete p.ammo[k]; }
      }
      p.weapons[def.weapon] = true;
      p.ammo[def.weapon] = Math.min(wd.maxAmmo, (p.ammo[def.weapon] || 0) + (def.ammo ?? wd.startAmmo));
      p.cur = def.weapon; break;
    }
    case 'upgrade': {
      const pct = num(def.pct, 0.05);
      if (def.stat === 'speed') p.up.speed *= 1 + pct;
      else if (def.stat === 'health') { p.maxHp *= 1 + pct; p.up.health *= 1 + pct; p.hp = Math.min(p.maxHp, p.hp + p.maxHp * pct); }
      else if (def.stat === 'drop') p.up.drop *= 1 + pct;
      else { console.warn(`upgrade ${key}: unknown stat "${def.stat}"`); return true; }
      send(p, { t: 'msg', text: `${def.label || key} (total: ${upgradeText(p)})` });
      return true;
    }
    case 'powerup':
      applyPowerup(def, key); return true;
    case 'nuke':
      for (const z of [...zombies.values()]) killZombie(z, p, true); break;
  }
  send(p, { t: 'msg', text: def.label || key });
  return true;
}

function killZombie(z, killer, noDrop) {
  if (!zombies.delete(z.id)) return;
  const cfg = items.zombies[z.type] || {};
  if (killer) { killer.kills++; killer.score += cfg.score || 60; }
  if (!noDrop) rollDrop(z, killer);
}

function shoot(p, m) {
  const w = items.weapons[p.cur];
  if (!p.alive || !w) return;
  const now = Date.now();
  if (now - p.lastShot < (1000 / (w.rate * (p.perk === 'rapid' ? 1.5 : 1))) * 0.8) return;
  if (!w.infinite) { if ((p.ammo[p.cur] || 0) <= 0) return; p.ammo[p.cur]--; }
  p.lastShot = now;
  const yaw = num(m.yaw, p.yaw), pitch = Math.max(-1.55, Math.min(1.55, num(m.pitch, p.pitch)));
  const o = [p.pos[0], p.pos[1] + 1.6, p.pos[2]];
  const fwd = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const mult = (now < gfx.dmgUntil ? gfx.dmgMult : 1) * perkDmgMul(p.perk);
  if (w.melee) {
    // Swing in a cone in front of the player: damage, shove and stun every zombie inside it.
    const reach = num(w.range, 2.8), cosArc = Math.cos(num(w.arc, 110) * Math.PI / 360);
    const flat = Math.hypot(fwd[0], fwd[2]) || 1e-6;
    const fx = fwd[0] / flat, fz = fwd[2] / flat;
    const hits = [];
    for (const z of zombies.values()) {
      const cfg = items.zombies[z.type] || {}, s = cfg.scale || 1;
      const zy = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
      const dx = z.x - o[0], dz = z.z - o[2], d = Math.hypot(dx, dz);
      if (d > reach + 0.6 * s) continue;
      if (Math.abs(zy + 0.9 * s - o[1]) > 1.7 * s) continue;
      if (d > 0.05 && (dx / d) * fx + (dz / d) * fz < cosArc) continue;
      hits.push({ z, nx: d > 0.05 ? dx / d : fx, nz: d > 0.05 ? dz / d : fz });
    }
    // `knockback` is meters of travel; push velocity decays with ~6.5/s in tick().
    const push = num(w.knockback, 3) * 6.5;
    let anyKill = false;
    for (const h of hits) {
      const z = h.z;
      z.hp -= w.damage * mult;
      z.px = h.nx * push; z.pz = h.nz * push;
      z.stunUntil = Math.max(z.stunUntil || 0, now + num(w.stun, 0) * 1000);
      p.score += 10;
      if (z.hp <= 0) { killZombie(z, p, false); anyKill = true; }
    }
    broadcast({ t: 'fx', id: p.id, from: o, to: [], w: p.cur });
    if (hits.length) send(p, { t: 'hit', head: false, kill: anyKill });
    return;
  }
  if (w.place) {
    if (!placeBarricade(p, w, o, fwd, yaw)) { if (!w.infinite) p.ammo[p.cur]++; return; }
    broadcast({ t: 'fx', id: p.id, from: o, to: [], w: p.cur });
    return;
  }
  if (w.projectile) {
    const speed = num(w.projectileSpeed, 22);
    // Life defaults to the configured range so `range` governs projectiles too.
    const life = num(w.projectileLife, speed > 0 ? num(w.range, 200) / speed : 8);
    const r = {
      id: nextId++, owner: p.id, x: o[0] + fwd[0] * 0.7, y: o[1] + fwd[1] * 0.7, z: o[2] + fwd[2] * 0.7,
      vx: fwd[0] * speed, vy: fwd[1] * speed, vz: fwd[2] * speed,
      damage: w.damage * mult, radius: num(w.radius, 5.5), color: w.color || '#ff7a3d',
      life
    };
    if (w.homing) {
      const z = zombies.get(+m.target);
      if (z) {
        const cfg = items.zombies[z.type] || {}, s = cfg.scale || 1;
        const zy = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
        const dx = z.x - r.x, dy = zy + 0.9 * s - r.y, dz = z.z - r.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 0.5) {
          const T = Math.max(0.6, Math.min(6.5, dist / Math.max(1, speed)));
          r.homing = true; r.target = z.id; r.guideT = T; r.grav = num(w.projectileGravity, 4.5);
          r.vx = dx / T; r.vy = dy / T + 0.5 * r.grav * T; r.vz = dz / T;
          r.life = Math.max(r.life, T + 1.5);
        }
      }
    }
    rockets.push(r);
    broadcast({ t: 'fx', id: p.id, from: o, to: [], w: p.cur });
    return;
  }
  const ends = []; let anyHit = false, anyHead = false, anyKill = false;
  const damage = new Map(), blockDamage = new Map();

  for (let i = 0; i < (w.pellets || 1); i++) {
    const d = [fwd[0] + (Math.random() - .5) * 2 * w.spread, fwd[1] + (Math.random() - .5) * 2 * w.spread, fwd[2] + (Math.random() - .5) * 2 * w.spread];
    const len = Math.hypot(...d); d[0] /= len; d[1] /= len; d[2] /= len;
    let best = w.range, hit = null, head = false, block = null;
    if (d[1] < 0) best = Math.min(best, -o[1] / d[1]);
    for (const b of obstacles) {
      if (b.solid === false) continue;
      const t = blockRay(b, o, d);
      if (t >= 0 && t < best) { best = t; block = b; }
    }
    for (const z of zombies.values()) {
      const cfg = items.zombies[z.type] || {}, s = cfg.scale || 1;
      const zy = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
      if (cfg.fly) {
        const hw = 0.5 * s, hh = 0.3 * s;
        const tb = rayBox(o, d, [z.x - hw, zy - hh, z.z - hw], [z.x + hw, zy + hh, z.z + hw]);
        if (tb >= 0 && tb < best) { best = tb; hit = z; head = false; block = null; }
        continue;
      }
      const hw = num(cfg.hitWidth, 0.35) * s, hd = num(cfg.hitDepth, 0.35) * s;
      const top = num(cfg.hitHeight, 1.9) * s, headH = num(cfg.headHeight, 0.5) * s;
      const th = rayBox(o, d, [z.x - hw * .72, zy + top - headH, z.z - hd * .72], [z.x + hw * .72, zy + top, z.z + hd * .72]);
      if (th >= 0 && th < best) { best = th; hit = z; head = true; block = null; }
      const tb = rayBox(o, d, [z.x - hw, zy, z.z - hd], [z.x + hw, zy + top - headH, z.z + hd]);
      if (tb >= 0 && tb < best) { best = tb; hit = z; head = false; block = null; }
    }
    ends.push([r2(o[0] + d[0] * best), r2(o[1] + d[1] * best), r2(o[2] + d[2] * best)]);
    if (hit) {
      anyHit = true; anyHead = anyHead || head;
      damage.set(hit, (damage.get(hit) || 0) + w.damage * (head ? 2 : 1) * mult);
      p.score += head ? 15 : 10;
    } else if (block && block.bid !== undefined) {
      blockDamage.set(block, (blockDamage.get(block) || 0) + w.damage * mult);
    }
  }
  for (const [z, dmg] of damage) {
    z.hp -= dmg;
    if (z.hp <= 0) { killZombie(z, p, false); anyKill = true; }
  }
  for (const [b, dmg] of blockDamage) {
    const bar = barricades.get(b.bid);
    if (bar && damageBarricade(bar, dmg)) anyHit = true;
  }
  broadcast({ t: 'fx', id: p.id, from: o, to: ends, w: p.cur });
  if (anyHit) send(p, { t: 'hit', head: anyHead, kill: anyKill });
}

function rocketSegmentHit(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-6) return null;
  const d = [dx / dist, dy / dist, dz / dist], o = [ax, ay, az];
  let best = dist, hit = false;
  for (const b of obstacles) {
    if (b.solid === false) continue;
    const t = blockRay(b, o, d);
    if (t >= 0 && t < best) { best = t; hit = true; }
  }
  for (const z of zombies.values()) {
    const cfg = items.zombies[z.type] || {}, s = cfg.scale || 1;
    const zy = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
    let t;
    if (cfg.fly) {
      const hw = 0.5 * s, hh = 0.3 * s;
      t = rayBox(o, d, [z.x - hw, zy - hh, z.z - hw], [z.x + hw, zy + hh, z.z + hw]);
    } else {
      const hw = num(cfg.hitWidth, 0.35) * s, hd = num(cfg.hitDepth, 0.35) * s;
      const top = num(cfg.hitHeight, 1.9) * s;
      t = rayBox(o, d, [z.x - hw, zy, z.z - hd], [z.x + hw, zy + top, z.z + hd]);
    }
    if (t >= 0 && t < best) { best = t; hit = true; }
  }
  const steps = Math.max(1, Math.ceil(dist / 0.5));
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    const x = ax + dx * f, y = ay + dy * f, z = az + dz * f;
    if (Math.abs(x) >= arena || Math.abs(z) >= arena || y <= heightAt(map.terrain, x, z)) {
      const t = dist * f;
      if (t < best) { best = t; hit = true; }
      break;
    }
  }
  return hit ? [ax + d[0] * best, ay + d[1] * best, az + d[2] * best] : null;
}

function explodeRocket(r, at) {
  const R = Math.max(0.5, r.radius);
  const owner = players.get(r.owner) || null;
  let anyHit = false, anyKill = false;
  for (const z of [...zombies.values()]) {
    const cfg = items.zombies[z.type] || {}, s = cfg.scale || 1;
    const zy = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
    const d = Math.hypot(z.x - at[0], zy + 0.9 * s - at[1], z.z - at[2]);
    if (d >= R) continue;
    const dmg = r.damage * (1 - d / R);
    if (dmg <= 0) continue;
    z.hp -= dmg; anyHit = true;
    if (z.hp <= 0) { killZombie(z, owner, false); anyKill = true; }
  }
  for (const b of [...barricades.values()]) {
    const blk = b.block;
    const d = Math.hypot(blk.x - at[0], (blk.y || 0) + blk.h / 2 - at[1], blk.z - at[2]);
    if (d >= R) continue;
    const dmg = r.damage * (1 - d / R);
    if (dmg > 0 && damageBarricade(b, dmg)) anyHit = true;
  }
  broadcast({ t: 'boom', id: r.id, x: r2(at[0]), y: r2(at[1]), z: r2(at[2]), r: R, color: r.color });
  if (owner && (anyHit || anyKill)) send(owner, { t: 'hit', head: false, kill: anyKill });
}

function stepRockets() {
  for (let i = rockets.length - 1; i >= 0; i--) {
    const r = rockets[i];
    r.life -= DT;
    if (r.homing) {
      const grav = r.grav ?? 4.5;
      const z = zombies.get(r.target);
      if (z) {
        const cfg = items.zombies[z.type] || {}, s = cfg.scale || 1;
        const zy = Number.isFinite(z.y) ? z.y : heightAt(map.terrain, z.x, z.z);
        r.guideT = Math.max(0.2, r.guideT - DT);
        const tx = z.x, ty = zy + 0.9 * s, tz = z.z;
        // ballistic velocity needed to reach the target in the remaining time
        const dx = (tx - r.x) / r.guideT, dy = (ty - r.y) / r.guideT + 0.5 * grav * r.guideT, dz = (tz - r.z) / r.guideT;
        const k = 1 - Math.exp(-9 * DT);
        r.vx += (dx - r.vx) * k; r.vy += (dy - r.vy) * k; r.vz += (dz - r.vz) * k;
      }
      r.vy -= grav * DT;
    }
    const nx = r.x + r.vx * DT, ny = r.y + r.vy * DT, nz = r.z + r.vz * DT;
    const at = rocketSegmentHit(r.x, r.y, r.z, nx, ny, nz);
    if (at || r.life <= 0) {
      explodeRocket(r, at || [nx, ny, nz]);
      rockets.splice(i, 1);
      continue;
    }
    r.x = nx; r.y = ny; r.z = nz;
  }
}

function hurt(p, dmg, attacker) {
  if (!p.alive || Date.now() < gfx.invUntil) return;
  p.hp -= dmg;
  if (attacker) log('info', `${attacker} has attacked player ${p.name} (${dmg} dmg, hp ${Math.max(0, Math.round(p.hp))})`);
  send(p, { t: 'hurt' });
  if (p.hp <= 0) {
    p.hp = 0; p.alive = false;
    toast(`${p.name} is down`);
  }
}

function tick() {
  if (!players.size) return;
  const now = Date.now();
  const bt = now < gfx.slowUntil ? gfx.slowMul : 1;
  const live = [...players.values()].filter(p => p.alive);

  if (game.state === 'intermission') {
    game.timer -= DT;
    if (game.timer <= 0) startWave();
  } else if (game.state === 'active') {
    game.spawnCd -= DT;
    if (game.toSpawn > 0 && game.spawnCd <= 0 && zombies.size < MAX_ZOMBIES) {
      spawnZombie(); game.toSpawn--; game.spawnCd = Math.max(0.3, 1.2 - 0.05 * game.n);
    }
    if (game.toSpawn === 0 && zombies.size === 0) endWave();
    if (!live.length) { game.state = 'over'; game.timer = 6; toast('Everyone is down!'); }
  } else if (game.state === 'over') {
    game.timer -= DT;
    if (game.timer <= 0) resetGame();
  }

  for (let i = respawnQueue.length - 1; i >= 0; i--) {
    if (now >= respawnQueue[i].at) { addMapItem(respawnQueue[i].spawn); respawnQueue.splice(i, 1); }
  }

  const zs = [...zombies.values()];
  const aiEnv = {
    dt: DT, now, bt, arena, game, items, live, zs,
    heightAt: (x, z) => heightAt(map.terrain, x, z),
    walkGround, walkStep, buildingAt, shellAtPoint, doorGoal, rampGoal, pushOut,
    barricades: () => barricades.values(),
    hurt, damageBarricade, killZombie, zombieLabel,
    getPlayer: id => players.get(id),
    PLAYER_EYE
  };
  for (const z of zs) stepZombie(z, aiEnv);

  for (const k of [...pickups.values()]) {
    if (now > k.expires) { pickups.delete(k.id); continue; }
    for (const p of live) {
      if (Math.hypot(p.pos[0] - k.x, p.pos[2] - k.z) < 1.5 && applyPickup(p, k.item)) {
        pickups.delete(k.id);
        if (k.spawn) respawnQueue.push({ spawn: k.spawn, at: now + (k.spawn.respawn ?? 20) * 1000 });
        break;
      }
    }
  }

  stepRockets();

  const snap = JSON.stringify({
    t: 'snap',
    w: { n: game.n, state: game.state, timer: Math.ceil(game.timer), left: game.toSpawn + zombies.size, map: map.name },
    g: {
      d: Math.max(0, Math.ceil((gfx.dmgUntil - now) / 1000)),
      i: Math.max(0, Math.ceil((gfx.invUntil - now) / 1000)),
      b: Math.max(0, Math.ceil((gfx.slowUntil - now) / 1000)),
      m: Math.max(0, Math.ceil((gfx.moonUntil - now) / 1000)),
      mg: gfx.moonGravity, mj: gfx.moonJump,
      nw: gfx.nextWaveMod, wm: gfx.waveMod
    },
    p: [...players.values()].map(p => [p.id, p.name, r2(p.pos[0]), r2(p.pos[1]), r2(p.pos[2]), r2(p.yaw), r2(p.pitch), p.alive ? 1 : 0, p.cur, p.score, p.kills]),
    z: [...zombies.values()].map(z => {
      const a = [z.id, z.type, r2(z.x), r2(z.z), r2(z.r), Math.round(z.hp), Math.round(z.maxHp)];
      a.push(z.y !== undefined ? r2(z.y) : null);
      a.push(z.mode || '');
      a.push(z.stunUntil > now ? Math.round((z.stunUntil - now) / 100) / 10 : 0);
      return a;
    }),
    k: [...pickups.values()].map(k => [k.id, k.item, r2(k.x), r2(k.z)]),
    b: [...barricades.values()].map(b => [b.id, b.key, r2(b.block.x), r2(b.block.z), r2(b.block.rot), Math.max(0, Math.round(b.hp / b.maxHp * 100))]),
    r: rockets.map(r => [r.id, r2(r.x), r2(r.y), r2(r.z), r2(r.vx), r2(r.vy), r2(r.vz)])
  });
  for (const p of players.values()) {
    if (p.ws.readyState !== 1) continue;
    p.ws.send(snap);
    const order = Object.keys(items.weapons).filter(w => p.weapons[w]);
    send(p, { t: 'me', hp: Math.round(p.hp / p.maxHp * 100), maxHp: Math.round(p.maxHp), up: p.up, alive: p.alive, weapons: order, ammo: p.ammo, cur: p.cur });
  }
}
let tickTimer = null;

wss.on('connection', ws => {
  let p = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join' && !p) {
      p = newPlayer(ws, m.name, m.perk); players.set(p.id, p);
      send(p, { t: 'welcome', id: p.id, perk: p.perk, items, obstacles, arena, map: { id: activeId, name: map.name, size: map.size, terrain: map.terrain }, spawn: spawnPoint() });
      toast(`${p.name} joined`);
      return;
    }
    if (!p) return;
    if (m.t === 'state' && p.alive && Array.isArray(m.p)) {
      const px = Math.max(-arena + .5, Math.min(arena - .5, num(m.p[0]))), pz = Math.max(-arena + .5, Math.min(arena - .5, num(m.p[2])));
      const gy = heightAt(map.terrain, px, pz);
      p.pos = [px, Math.max(gy - 1, Math.min(gy + 30, num(m.p[1]))), pz];
      p.yaw = num(m.yaw); p.pitch = num(m.pitch);
    } else if (m.t === 'shoot') shoot(p, m);
    else if (m.t === 'restart') resetGame();
    else if (m.t === 'weapon' && p.weapons[m.id] && items.weapons[m.id]) p.cur = m.id;
  });
  ws.on('close', () => {
    if (p) { players.delete(p.id); toast(`${p.name} left`); }
    if (!players.size) resetGame();
  });
});

function start(port = PORT, host = '0.0.0.0') {
  if (tickTimer) return Promise.resolve(server.address().port);
  tickTimer = setInterval(tick, 1000 / TICK);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const proto = useTLS ? 'https' : 'http';
      log('info', `Block Zombies running (${proto.toUpperCase()}). Share one of these with your LAN:`);
      for (const list of Object.values(os.networkInterfaces()))
        for (const i of list) if (i.family === 'IPv4' && !i.internal) log('info', `  ${proto}://${i.address}:${server.address().port}`);
      log('info', `  Game: …/  Map editor: …/editor  Active map: ${activeId}`);
      resolve(server.address().port);
    });
  });
}

function stop() {
  clearInterval(tickTimer);
  tickTimer = null;
  for (const c of wss.clients) c.terminate();
  return new Promise(resolve => {
    wss.close(() => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
  });
}

if (require.main === module) start();

/* Exports exist for tests: `start(0)` gives an ephemeral port, `stop()` closes
   it, and the game state is exposed so a test can drive one tick at a time. */
module.exports = {
  start, stop, tick, server, wss, handler, api,
  get map() { return map; },
  get activeId() { return activeId; },
  get arena() { return arena; },
  get items() { return items; },
  players, zombies, pickups, rockets, barricades, obstacles, game, gfx,
  spawnZombie, startWave, endWave, resetGame, shoot, killZombie, hurt,
  resetPlayer, newPlayer, applyPickup, applyPowerup, placeBarricade,
  damageBarricade, dropBarricade, clearBarricades, rollDrop,
  pickType, spawnPoint, zombieSpawnPos, spawnMapItems, stepRockets, explodeRocket,
  sanitizeMap, sanitizeBlock, sanitizeTerrain, readMap, saveMap, listMaps,
  setActive, applyMapFile, enterParts, blockRay, blockedAt, walkGround, pushOut,
  heightAt, BUILDING_MODELS, buildingAt, shellAtPoint, doorGoal, nearBlocks
};

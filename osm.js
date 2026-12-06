const https = require('https');

const UA = 'block-zombies-map-editor/1.0';
const OVERPASS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];

function request(url, { method = 'GET', body = null, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return request(res.headers.location, { method, body, timeout }).then(resolve, reject);
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => data += c);
      res.on('end', () => res.statusCode >= 200 && res.statusCode < 300 ? resolve(data) : reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`)));
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error('request timeout')));
    if (body) req.write(body);
    req.end();
  });
}

function parseOverpass(text) {
  const t = text.trim();
  if (t.startsWith('{')) return JSON.parse(t);
  const m = t.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i) || t.match(/<remark>([\s\S]*?)<\/remark>/i) || t.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i);
  let reason = m ? m[1].replace(/<[^>]+>/g, '') : t.replace(/<[^>]+>/g, ' ');
  reason = reason.replace(/\s+/g, ' ').trim().slice(0, 160) || 'empty response';
  throw new Error('Overpass refused the query: ' + reason);
}

async function overpass(query) {
  const errs = [];
  for (const url of OVERPASS) {
    const host = new URL(url).host;
    try {
      return parseOverpass(await request(url, { method: 'POST', body: 'data=' + encodeURIComponent(query) }));
    } catch (e) {
      errs.push(`${host}: ${e.message}`);
    }
  }
  console.warn('[osm] overpass failures:', errs.join(' | '));
  // one fast sweep of the mirrors only; the client retries with exponential backoff
  throw new Error('Overpass servers busy — try again in a minute or load a .osm/.json file');
}

const M_PER_DEG_LAT = 111320;

// bbox -> square in meters, project lat/lon to world meters (x east, z south)
function projector(bbox) {
  const lat0 = (bbox.n + bbox.s) / 2, lon0 = (bbox.e + bbox.w) / 2;
  const mLon = M_PER_DEG_LAT * Math.cos(lat0 * Math.PI / 180);
  return {
    lat0, lon0,
    toWorld: (lat, lon) => [(lon - lon0) * mLon, -(lat - lat0) * M_PER_DEG_LAT]
  };
}

// even-odd test over every ring, so inner rings (courtyards) count as holes
function pointInRings(x, z, rings) {
  let inside = false;
  for (const poly of rings) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) inside = !inside;
    }
  }
  return inside;
}

function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}

// join (possibly split) member ways into closed rings of {lat, lon}
function joinRings(ways) {
  const same = (a, b) => Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
  const segs = ways.map(w => (w || []).filter(Boolean)).filter(w => w.length >= 2);
  const rings = [];
  while (segs.length) {
    let ring = segs.shift();
    while (!same(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1];
      const i = segs.findIndex(s => same(s[0], end) || same(s[s.length - 1], end));
      if (i < 0) break;
      let s = segs.splice(i, 1)[0];
      if (!same(s[0], end)) s = s.slice().reverse();
      ring = ring.concat(s.slice(1));
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

// Sutherland–Hodgman clip of a ring against the map square
function clipToSquare(poly, half) {
  const edges = [
    p => p[0] >= -half, p => p[0] <= half, p => p[1] >= -half, p => p[1] <= half
  ];
  const cut = [
    (a, b) => { const t = (-half - a[0]) / (b[0] - a[0]); return [-half, a[1] + (b[1] - a[1]) * t]; },
    (a, b) => { const t = (half - a[0]) / (b[0] - a[0]); return [half, a[1] + (b[1] - a[1]) * t]; },
    (a, b) => { const t = (-half - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, -half]; },
    (a, b) => { const t = (half - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, half]; }
  ];
  let out = poly;
  for (let e = 0; e < 4 && out.length; e++) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length];
      const ci = edges[e](cur), pi = edges[e](prev);
      if (ci) { if (!pi) out.push(cut[e](prev, cur)); out.push(cur); }
      else if (pi) out.push(cut[e](prev, cur));
    }
  }
  return out;
}

function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

const toLocal = (x, z, a) => { const c = Math.cos(a), s = Math.sin(a); return [x * c + z * s, -x * s + z * c]; };
const toWorld2 = (x, z, a) => { const c = Math.cos(a), s = Math.sin(a); return [x * c - z * s, x * s + z * c]; };

function extentsAt(pts, a) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of pts) {
    const [lx, lz] = toLocal(x, z, a);
    if (lx < x0) x0 = lx; if (lx > x1) x1 = lx; if (lz < z0) z0 = lz; if (lz > z1) z1 = lz;
  }
  return { x0, x1, z0, z1, area: (x1 - x0) * (z1 - z0) };
}

// building orientation (radians, in [0, 90°)): length-weighted mean of edge
// directions mod 90°, unless a hull edge gives a clearly tighter bounding box
function orientation(outer) {
  let sx = 0, sz = 0;
  for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
    const dx = outer[i][0] - outer[j][0], dz = outer[i][1] - outer[j][1];
    const len = Math.hypot(dx, dz), a = Math.atan2(dz, dx);
    sx += len * Math.cos(4 * a); sz += len * Math.sin(4 * a);
  }
  let best = Math.atan2(sz, sx) / 4, bestArea = extentsAt(outer, best).area;
  const meanArea = bestArea;
  const hull = convexHull(outer);
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i], q = hull[(i + 1) % hull.length];
    const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const area = extentsAt(outer, a).area;
    if (area < bestArea) { best = a; bestArea = area; }
  }
  if (bestArea > meanArea * 0.95) best = Math.atan2(sz, sx) / 4; // prefer wall-aligned frame
  const q = Math.PI / 2;
  best = ((best % q) + q) % q;
  if (best < 0.5 * Math.PI / 180 || best > q - 0.5 * Math.PI / 180) best = 0;
  return best;
}

// grid lines from polygon vertices (merged when closer than `tol`), split so no
// cell is wider than `step` unless the shape is orthogonal in this frame
function gridLines(vals, lo, hi, step, subdivide, tol = 0.35) {
  const v = vals.concat([lo, hi]).sort((a, b) => a - b);
  const merged = [];
  for (const x of v) {
    if (merged.length && x - merged[merged.length - 1].last < tol) { const m = merged[merged.length - 1]; m.sum += x; m.n++; m.last = x; }
    else merged.push({ sum: x, n: 1, last: x });
  }
  const lines = merged.map(m => m.sum / m.n);
  lines[0] = lo; lines[lines.length - 1] = hi;
  if (!subdivide) return lines;
  const out = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i] - lines[i - 1], n = Math.max(1, Math.ceil(g / step - 1e-6));
    for (let k = 1; k <= n; k++) out.push(lines[i - 1] + g * k / n);
  }
  return out;
}

// footprint (outer + inner rings, world meters) -> rotated blocks
function footprintToBlocks(rings, h, kind, c, out, limit, clipped = false) {
  const outer = rings[0];
  const area = rings.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * Math.abs(ringArea(r)), 0);
  if (area < 4) return 0;
  const a = orientation(outer);
  const rotDeg = Math.round(a * 180 / Math.PI * 10) / 10;
  const ar = rotDeg * Math.PI / 180;
  const local = rings.map(r => r.map(([x, z]) => toLocal(x, z, ar)));
  const ex = extentsAt(local[0], 0);
  const emit = (x0, x1, z0, z1) => {
    const w = x1 - x0, d = z1 - z0;
    if (w < 0.3 || d < 0.3) return;
    const [wx, wz] = toWorld2((x0 + x1) / 2, (z0 + z1) / 2, ar);
    out.push({
      x: Math.round(wx * 100) / 100, z: Math.round(wz * 100) / 100,
      w: Math.round(w * 100) / 100, d: Math.round(d * 100) / 100,
      h: Math.round(h * 10) / 10, rot: rotDeg, kind, c, solid: true
    });
  };
  const before = out.length;
  // near-rectangular (or tiny) footprints become one block; footprints cut by
  // the map edge never do, their bounding box would poke out of the map
  const fill = area / ex.area, overfill = ex.area - area;
  if (rings.length === 1 && !clipped && (fill >= 0.92 || (fill >= 0.8 && overfill < 8) || area < 25)) {
    emit(ex.x0, ex.x1, ex.z0, ex.z1);
    return out.length - before;
  }

  // orthogonal in this frame? then vertex grid alone is exact
  const tol = 6 * Math.PI / 180;
  let ortho = true;
  for (const r of local) for (let i = 0, j = r.length - 1; i < r.length && ortho; j = i++) {
    const dx = r[i][0] - r[j][0], dz = r[i][1] - r[j][1];
    if (Math.hypot(dx, dz) < 0.5) continue;
    const t = Math.abs(Math.atan2(dz, dx)) % (Math.PI / 2);
    if (t > tol && t < Math.PI / 2 - tol) ortho = false;
  }
  const size = Math.sqrt(area);
  let step = size < 20 ? 1 : size < 60 ? 1.5 : 2;
  while (((ex.x1 - ex.x0) / step) * ((ex.z1 - ex.z0) / step) > 40000) step *= 1.5;
  const all = local.flat();
  const xs = gridLines(all.map(p => p[0]), ex.x0, ex.x1, step, !ortho);
  const zs = gridLines(all.map(p => p[1]), ex.z0, ex.z1, step, !ortho);
  const cols = xs.length - 1, rows = zs.length - 1;
  if (cols <= 0 || rows <= 0) return 0;
  const mask = new Uint8Array(cols * rows), used = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let ci = 0; ci < cols; ci++)
      if (pointInRings((xs[ci] + xs[ci + 1]) / 2, (zs[r] + zs[r + 1]) / 2, local)) mask[r * cols + ci] = 1;

  // greedy merge into the fewest large rectangles: grow along the longer run first
  for (let r = 0; r < rows; r++) {
    for (let ci = 0; ci < cols; ci++) {
      const i = r * cols + ci;
      if (!mask[i] || used[i]) continue;
      let w = 1;
      while (ci + w < cols && mask[i + w] && !used[i + w]) w++;
      let d = 1;
      outer: while (r + d < rows) {
        for (let k = 0; k < w; k++) { const j = (r + d) * cols + ci + k; if (!mask[j] || used[j]) break outer; }
        d++;
      }
      // a taller, narrower rectangle may cover more
      let bestW = w, bestD = d, bestA = (xs[ci + w] - xs[ci]) * (zs[r + d] - zs[r]);
      for (let ww = w - 1; ww >= 1; ww--) {
        let dd = d;
        outer2: while (r + dd < rows) {
          for (let k = 0; k < ww; k++) { const j = (r + dd) * cols + ci + k; if (!mask[j] || used[j]) break outer2; }
          dd++;
        }
        const aa = (xs[ci + ww] - xs[ci]) * (zs[r + dd] - zs[r]);
        if (aa > bestA) { bestA = aa; bestW = ww; bestD = dd; }
      }
      for (let rr = 0; rr < bestD; rr++) for (let k = 0; k < bestW; k++) used[(r + rr) * cols + ci + k] = 1;
      emit(xs[ci], xs[ci + bestW], zs[r], zs[r + bestD]);
      if (out.length >= limit) break;
    }
    if (out.length >= limit) break;
  }
  return out.length - before;
}

// parse "12", "12 m", "12.5m", "40'", "40 ft", "12'6\""
function parseLength(v) {
  if (v == null) return NaN;
  const s = String(v).trim().toLowerCase().replace(',', '.');
  const ft = s.match(/^(\d+(?:\.\d+)?)\s*(?:ft|feet|')\s*(?:(\d+(?:\.\d+)?)\s*(?:in|"))?$/);
  if (ft) return +ft[1] * 0.3048 + (+ft[2] || 0) * 0.0254;
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

// typical heights by building=* value when no height/levels tags exist
const TYPE_HEIGHT = {
  house: 6.5, detached: 6.5, semidetached_house: 6.5, terrace: 7, bungalow: 4, static_caravan: 3, cabin: 3.5,
  residential: 9, apartments: 15, dormitory: 12, hotel: 18,
  garage: 3, garages: 3, carport: 2.5, shed: 2.5, hut: 3, kiosk: 3, toilets: 3, service: 3.5, greenhouse: 3.5,
  commercial: 10, retail: 6, supermarket: 7, office: 16, industrial: 9, warehouse: 9, factory: 10, manufacture: 10,
  church: 15, cathedral: 25, chapel: 8, mosque: 12, temple: 9, synagogue: 10, shrine: 4,
  school: 10, university: 14, college: 12, kindergarten: 5, hospital: 18,
  train_station: 12, transportation: 8, civic: 10, public: 10, government: 12, stadium: 20, sports_hall: 10,
  parking: 9, farm: 7, farm_auxiliary: 5, barn: 7, stable: 5, cowshed: 5, ruins: 3, bunker: 3, construction: 6
};
const SKIP_BUILDING = new Set(['no', 'roof', 'demolished', 'razed', 'abandoned:yes', 'proposed', 'disused:roof']);

function buildingHeight(tags) {
  const type = tags.building && tags.building !== 'yes' ? tags.building : tags['building:part'];
  let h = parseLength(tags.height) || parseLength(tags['building:height']);
  if (!h) {
    const levels = parseFloat(tags['building:levels']);
    const roof = parseFloat(tags['roof:levels']) || 0;
    if (Number.isFinite(levels) && levels > 0) h = levels * 3.2 + roof * 1.6 + 0.6;
  }
  if (!h) h = TYPE_HEIGHT[type] || 7 + (hash(type || 'x') % 4) * 1.5;
  return Math.max(2.5, Math.min(80, h));
}

// should this building element be skipped (underground, floating, not a building)?
function skipBuilding(tags) {
  const b = tags.building || tags['building:part'];
  if (!b || SKIP_BUILDING.has(b)) return true;
  if (tags.location === 'underground' || parseFloat(tags.layer) < 0) return true;
  // the game has no floating blocks: drop overhangs / skybridges
  if (parseLength(tags.min_height) > 2 || parseFloat(tags['building:min_level']) >= 1) return true;
  return false;
}

// Overpass exports made with `out body; >; out skel;` carry node ids, not
// coordinates: fill in way.geometry and relation member geometry from them
function resolveGeometry(osm) {
  const els = osm.elements || [];
  if (!els.some(e => (e.type === 'way' && !e.geometry && e.nodes) || (e.type === 'relation' && e.members && e.members.some(m => m.type === 'way' && !m.geometry)))) return osm;
  const nodes = new Map(), ways = new Map();
  for (const e of els) if (e.type === 'node') nodes.set(e.id, { lat: e.lat, lon: e.lon });
  for (const e of els) if (e.type === 'way') {
    if (!e.geometry && Array.isArray(e.nodes)) e.geometry = e.nodes.map(id => nodes.get(id)).filter(Boolean);
    ways.set(e.id, e.geometry);
  }
  for (const e of els) if (e.type === 'relation' && Array.isArray(e.members))
    for (const m of e.members) if (m.type === 'way' && !m.geometry && ways.has(m.ref)) m.geometry = ways.get(m.ref);
  return osm;
}

function osmToMap(osm, opts) {
  resolveGeometry(osm);
  const { bbox, name } = opts;
  const { lat0, lon0, toWorld } = projector(bbox);
  const mPerDegLat = M_PER_DEG_LAT, mLon = mPerDegLat * Math.cos(lat0 * Math.PI / 180);
  const sizeM = Math.round(Math.max((bbox.n - bbox.s) * mPerDegLat, (bbox.e - bbox.w) * mLon));
  const size = Math.max(20, Math.round(sizeM));
  const half = size / 2;

  const blocks = [];
  const stats = { buildings: 0, roadTiles: 0, streets: 0 };
  const roadSeen = new Set();
  const BUILD_LIMIT = 3000, ROAD_LIMIT = 4000;

  // collect building footprints (ways and multipolygon relations)
  const feats = [];
  for (const el of osm.elements || []) {
    const tags = el.tags || {};
    if (!(tags.building || tags['building:part']) || skipBuilding(tags)) continue;
    let outers = [], inners = [];
    if (el.type === 'way' && Array.isArray(el.geometry)) outers = joinRings([el.geometry]);
    else if (el.type === 'relation' && Array.isArray(el.members) && (tags.type === 'multipolygon' || tags.type === 'building' || !tags.type)) {
      const ways = role => el.members.filter(m => m.type === 'way' && (m.role || 'outer') === role).map(m => m.geometry);
      outers = joinRings(ways('outer'));
      inners = joinRings(ways('inner'));
      if (tags.type === 'building') outers = joinRings(ways('outline'));
    }
    if (!outers.length) continue;
    const proj = r => r.slice(0, -1).map(g => toWorld(g.lat, g.lon));
    const innerW = inners.map(proj);
    for (const o of outers) {
      const ow = proj(o);
      const holes = innerW.filter(r => pointInRings(r[0][0], r[0][1], [ow]));
      const outerC = clipToSquare(ow, half);
      if (outerC.length < 3 || Math.abs(ringArea(outerC)) < 4) continue;
      const clipped = [outerC, ...holes.map(r => clipToSquare(r, half)).filter(r => r.length >= 3 && Math.abs(ringArea(r)) > 0.5)];
      let cx = 0, cz = 0;
      for (const [x, z] of clipped[0]) { cx += x; cz += z; }
      cx /= clipped[0].length; cz /= clipped[0].length;
      feats.push({ id: el.type + el.id, tags, rings: clipped, cx, cz, part: !!tags['building:part'] && !tags.building, cut: Math.abs(ringArea(outerC)) < Math.abs(ringArea(ow)) - 0.5 });
    }
  }
  // OSM simple-3D convention: an outline fully described by building:part pieces
  // is drawn as those parts only. When parts cover just a piece of it (partial
  // mapping, or floating parts we drop), keep the outline as a podium no taller
  // than its lowest part so the footprint stays whole and taller parts show
  const parts = feats.filter(f => f.part);
  for (const f of feats) f.h = buildingHeight(f.tags);
  // share of the outline covered by the union of its parts (parts may overlap)
  const coverage = (f, inside) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of f.rings[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const s = Math.max(0.5, Math.sqrt((x1 - x0) * (z1 - z0) / 2500));
    let tot = 0, cov = 0;
    for (let x = x0 + s / 2; x < x1; x += s) for (let z = z0 + s / 2; z < z1; z += s) {
      if (!pointInRings(x, z, f.rings)) continue;
      tot++;
      if (inside.some(p => pointInRings(x, z, p.rings))) cov++;
    }
    return tot ? cov / tot : 1;
  };
  const drawn = feats.filter(f => {
    if (f.part || !parts.length) return true;
    const inside = parts.filter(p => pointInRings(p.cx, p.cz, [f.rings[0]]));
    if (!inside.length) return true;
    if (coverage(f, inside) >= 0.95) return false;
    f.h = Math.min(f.h, ...inside.map(p => p.h));
    return true;
  });
  // nearest to the center first so the block cap trims the edges, not random buildings
  drawn.sort((a, b) => Math.hypot(a.cx, a.cz) - Math.hypot(b.cx, b.cz));
  for (const f of drawn) {
    if (blocks.length >= BUILD_LIMIT) break;
    const n = footprintToBlocks(f.rings, f.h, 'building', hash(f.id + (f.tags.name || '')) % 5, blocks, BUILD_LIMIT, f.cut);
    if (n) stats.buildings++;
  }

  for (const el of osm.elements || []) {
    if (!el.type || el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const tags = el.tags || {};
    const pts = el.geometry.map(g => toWorld(g.lat, g.lon));
    if (pts.every(([x]) => Math.abs(x) > half) || pts.every(([, z]) => Math.abs(z) > half)) continue;

    if (tags.building || tags['building:part']) continue;
    if (tags.highway && !['footway', 'path', 'cycleway', 'steps', 'pedestrian', 'bridleway'].includes(tags.highway)) {
      const widths = { motorway: 12, trunk: 11, primary: 9, secondary: 8, tertiary: 7, residential: 6, service: 4, unclassified: 5, living_street: 5 };
      const w = widths[tags.highway] || (parseFloat(tags.width) || 6);
      let tiles = 0;
      for (let i = 1; i < pts.length; i++) {
        const [x0, z0] = pts[i - 1], [x1, z1] = pts[i];
        const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(len / 3));
        for (let k = 0; k <= n; k++) {
          const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n;
          if (Math.abs(x) > half || Math.abs(z) > half) continue;
          // road ribbon: tiles across the street width
          for (let o = -w / 2 + 1.5; o <= w / 2 - 1.5 + 0.01; o += 3) {
            const ox = x + (len ? (z1 - z0) / len : 0) * o, oz = z - (len ? (x1 - x0) / len : 0) * o;
            const key = `${Math.round(ox / 3)},${Math.round(oz / 3)}`;
            if (roadSeen.has(key)) continue;
            roadSeen.add(key);
            blocks.push({ x: Math.round(ox * 10) / 10, z: Math.round(oz * 10) / 10, w: 3, d: 3, h: 0.06, kind: 'road', c: 0, solid: false });
            if (++stats.roadTiles >= ROAD_LIMIT) break;
          }
        }
        tiles++;
      }
      if (tiles) stats.streets++;
    }
  }

  return {
    name: name || 'OSM import',
    size,
    origin: { lat: +lat0.toFixed(6), lon: +lon0.toFixed(6), bbox },
    blocks,
    playerSpawns: [],
    zombieSpawns: [],
    itemSpawns: [],
    stats
  };
}

function bboxOf(osm) {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const el of osm.elements || []) {
    const geoms = [el.geometry || [], ...(el.members || []).map(m => m.geometry || [])];
    for (const g of geoms) for (const p of g) { if (!p) continue; if (p.lat < s) s = p.lat; if (p.lat > n) n = p.lat; if (p.lon < w) w = p.lon; if (p.lon > e) e = p.lon; }
    if (el.bounds) { s = Math.min(s, el.bounds.minlat); w = Math.min(w, el.bounds.minlon); n = Math.max(n, el.bounds.maxlat); e = Math.max(e, el.bounds.maxlon); }
    if (el.lat !== undefined) { s = Math.min(s, el.lat); n = Math.max(n, el.lat); w = Math.min(w, el.lon); e = Math.max(e, el.lon); }
  }
  if (!Number.isFinite(s)) throw new Error('No geometry found in file');
  return { s, w, n, e };
}

function osmToMapFromJson(osm, { name, size } = {}) {
  resolveGeometry(osm);
  const bbox = bboxOf(osm);
  const lat0 = (bbox.n + bbox.s) / 2;
  const mPerLon = M_PER_DEG_LAT * Math.cos(lat0 * Math.PI / 180);
  const span = Math.max((bbox.n - bbox.s) * M_PER_DEG_LAT, (bbox.e - bbox.w) * mPerLon, 40);
  return osmToMap(osm, { bbox, name, size: Math.min(2000, Math.round(span)) });
}

async function fetchOsmData({ lat, lon, size = 150 }) {
  const half = size / 2;
  const dLat = half / M_PER_DEG_LAT;
  const dLon = half / (M_PER_DEG_LAT * Math.cos(lat * Math.PI / 180));
  const bbox = { s: lat - dLat, w: lon - dLon, n: lat + dLat, e: lon + dLon };
  const b = `${bbox.s},${bbox.w},${bbox.n},${bbox.e}`;
  // relations need full body to keep their members (outer/inner rings)
  const q = `[out:json][timeout:25];
    (way["building"](${b}); way["building:part"](${b}); way["highway"](${b}););
    out tags geom;
    (relation["building"](${b}); relation["building:part"](${b}););
    out geom;`;
  return { osm: await overpass(q), bbox };
}

async function fetchOsmMap({ lat, lon, size = 150, name }) {
  const { osm, bbox } = await fetchOsmData({ lat, lon, size });
  const map = osmToMap(osm, { bbox, name, size });
  map.size = Math.round(size);
  return map;
}

const xmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Overpass JSON (out geom) -> .osm XML that Blosm can read
function osmToXml(osm) {
  let nextNode = 2000000000, nextWay = 1500000000;
  const nodes = new Map(), nodeXml = [], wayXml = [], relXml = [], seenWays = new Set();
  const nodeId = (lat, lon) => {
    const key = lat.toFixed(7) + ',' + lon.toFixed(7);
    let id = nodes.get(key);
    if (id === undefined) {
      id = nextNode++;
      nodes.set(key, id);
      nodeXml.push(`<node id="${id}" lat="${lat}" lon="${lon}"/>`);
    }
    return id;
  };
  const tagsXml = tags => Object.entries(tags || {}).map(([k, v]) => `<tag k="${xmlEsc(k)}" v="${xmlEsc(v)}"/>`).join('');
  const addWay = (id, geom, tags) => {
    const pts = (geom || []).filter(Boolean);
    if (pts.length < 2) return null;
    const wid = id || nextWay++;
    if (seenWays.has(wid)) return wid;
    seenWays.add(wid);
    wayXml.push(`<way id="${wid}">${pts.map(p => `<nd ref="${nodeId(p.lat, p.lon)}"/>`).join('')}${tagsXml(tags)}</way>`);
    return wid;
  };
  for (const el of osm.elements || []) {
    if (el.type === 'node' && Number.isFinite(el.lat)) nodeId(el.lat, el.lon);
    else if (el.type === 'way') addWay(el.id, el.geometry, el.tags);
  }
  for (const el of osm.elements || []) {
    if (el.type !== 'relation' || !Array.isArray(el.members)) continue;
    const members = [];
    for (const m of el.members) {
      if (m.type === 'way') {
        const wid = addWay(m.ref, m.geometry, null);
        if (wid) members.push(`<member type="way" ref="${wid}" role="${xmlEsc(m.role || 'outer')}"/>`);
      } else if (m.type === 'node' && m.lat !== undefined) {
        members.push(`<member type="node" ref="${nodeId(m.lat, m.lon)}" role="${xmlEsc(m.role || '')}"/>`);
      }
    }
    if (members.length) relXml.push(`<relation id="${el.id || nextWay++}">${members.join('')}${tagsXml(el.tags)}</relation>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="zumbi-blocks">\n${nodeXml.join('\n')}\n${wayXml.join('\n')}\n${relXml.join('\n')}\n</osm>`;
}

async function geocode(q) {
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=6&q=' + encodeURIComponent(q);
  return JSON.parse(await request(url));
}

module.exports = { fetchOsmData, fetchOsmMap, geocode, osmToMap, osmToMapFromJson, osmToXml, bboxOf, projector };

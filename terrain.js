'use strict';
// SRTM elevation, same source as Blosm: AWS skadi 1 arc-second HGT tiles.
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const UA = 'block-zombies-map-editor/1.0';
const M_PER_DEG_LAT = 111320;
const HOST = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi';
const CACHE_DIR = path.join(__dirname, '.cache', 'terrain');
const GRID = 65; // samples per side (64 cells)

const tileMem = new Map();
const tileJobs = new Map();

function tileName(lat, lon) {
  const la = Math.floor(lat), lo = Math.floor(lon);
  return `${la < 0 ? 'S' : 'N'}${String(Math.abs(la)).padStart(2, '0')}${lo < 0 ? 'W' : 'E'}${String(Math.abs(lo)).padStart(3, '0')}`;
}

function download(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': UA } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return download(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`terrain HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('terrain download timeout')));
  });
}

async function readTile(lat, lon) {
  const name = tileName(lat, lon);
  if (tileMem.has(name)) return tileMem.get(name);
  if (tileJobs.has(name)) return tileJobs.get(name);
  const job = (async () => {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const raw = path.join(CACHE_DIR, name + '.hgt');
    let buf;
    if (fs.existsSync(raw)) buf = fs.readFileSync(raw);
    else {
      const gz = await download(`${HOST}/${name.slice(0, 3)}/${name}.hgt.gz`);
      buf = zlib.gunzipSync(gz);
      fs.writeFileSync(raw + '.tmp', buf);
      fs.renameSync(raw + '.tmp', raw);
    }
    const samples = Math.round(Math.sqrt(buf.length / 2));
    if (samples * samples * 2 !== buf.length) throw new Error(`bad HGT tile ${name}`);
    const tile = { name, lat: Math.floor(lat), lon: Math.floor(lon), samples, buf };
    tileMem.set(name, tile);
    if (tileMem.size > 6) tileMem.delete(tileMem.keys().next().value);
    return tile;
  })();
  tileJobs.set(name, job);
  try { return await job; } finally { tileJobs.delete(name); }
}

function rawHeight(tile, row, col) {
  const i = (row * tile.samples + col) * 2;
  const v = tile.buf.readInt16BE(i);
  return v === -32768 ? null : v;
}

function sampleTile(tile, lat, lon) {
  const n = tile.samples - 1;
  const y = Math.min(n, Math.max(0, (tile.lat + 1 - lat) * n));
  const x = Math.min(n, Math.max(0, (lon - tile.lon) * n));
  const y0 = Math.floor(y), x0 = Math.floor(x);
  const y1 = Math.min(n, y0 + 1), x1 = Math.min(n, x0 + 1);
  const fy = y - y0, fx = x - x0;
  const v = [[y0, x0], [y0, x1], [y1, x0], [y1, x1]].map(([r, c]) => rawHeight(tile, r, c));
  if (v.every(h => h === null)) return 0;
  let sum = 0, wsum = 0;
  const ws = [(1 - fy) * (1 - fx), (1 - fy) * fx, fy * (1 - fx), fy * fx];
  for (let i = 0; i < 4; i++) if (v[i] !== null) { sum += v[i] * ws[i]; wsum += ws[i]; }
  return sum / wsum;
}

async function elevation(lat, lon) {
  const tile = await readTile(lat, lon);
  return sampleTile(tile, lat, lon);
}

function bboxOf({ lat, lon, size }) {
  const half = size / 2;
  const dLat = half / M_PER_DEG_LAT;
  const dLon = half / (M_PER_DEG_LAT * Math.cos(lat * Math.PI / 180));
  return { s: lat - dLat, w: lon - dLon, n: lat + dLat, e: lon + dLon };
}

async function buildTerrain({ lat, lon, size, cols = GRID, rows = GRID }) {
  const half = size / 2;
  const mLon = M_PER_DEG_LAT * Math.cos(lat * Math.PI / 180);
  const heights = new Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    const z = -half + (j / (rows - 1)) * size;
    const la = lat - z / M_PER_DEG_LAT;
    for (let i = 0; i < cols; i++) {
      const x = -half + (i / (cols - 1)) * size;
      const lo = lon + x / mLon;
      heights[j * cols + i] = Math.round((await elevation(la, lo)) * 10) / 10;
    }
  }
  let min = Infinity, max = -Infinity;
  for (const h of heights) { if (h < min) min = h; if (h > max) max = h; }
  return { cols, rows, min, max, heights };
}

function heightAt(t, x, z, size) {
  if (!t || !Array.isArray(t.heights) || t.cols < 2 || t.rows < 2) return 0;
  size = size || t.size || 150;
  if (t.rot) {
    const a = t.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const qx = x * c + z * s, qz = -x * s + z * c;
    x = qx; z = qz;
  }
  const half = size / 2;
  const u = Math.min(1, Math.max(0, (x + half) / size)) * (t.cols - 1);
  const v = Math.min(1, Math.max(0, (z + half) / size)) * (t.rows - 1);
  const i0 = Math.floor(u), j0 = Math.floor(v);
  const i1 = Math.min(t.cols - 1, i0 + 1), j1 = Math.min(t.rows - 1, j0 + 1);
  const fu = u - i0, fv = v - j0;
  const h = (j, i) => Number.isFinite(t.heights[j * t.cols + i]) ? t.heights[j * t.cols + i] : 0;
  return (h(j0, i0) * (1 - fu) + h(j0, i1) * fu) * (1 - fv) +
         (h(j1, i0) * (1 - fu) + h(j1, i1) * fu) * fv;
}

module.exports = { buildTerrain, heightAt, elevation, bboxOf, tileName, GRID };

'use strict';
// Headless Blender + Blosm: turn imported OSM building meshes into oriented blocks.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'tools', 'blosm_export.py');
const DATA_DIR = path.join(os.homedir(), '.cache', 'zumbi-blosm');
const TIMEOUT = +(process.env.BLOSM_TIMEOUT || 240000);
const M_PER_DEG_LAT = 111320;

function bboxOf(lat, lon, size) {
  const half = size / 2;
  const dLat = half / M_PER_DEG_LAT;
  const dLon = half / (M_PER_DEG_LAT * Math.cos(lat * Math.PI / 180));
  return { s: lat - dLat, w: lon - dLon, n: lat + dLat, e: lon + dLon };
}

function blenderPath() {
  const candidates = [
    process.env.BLOSM_BLENDER,
    process.env.BLENDER,
    'blender',
    '/Applications/Blender.app/Contents/MacOS/Blender',
    '/usr/local/bin/blender',
    '/usr/bin/blender'
  ].filter(Boolean);
  for (const p of candidates) {
    if (p === 'blender') {
      if (spawnSync('sh', ['-c', 'command -v blender'], { stdio: 'ignore' }).status === 0) return p;
    } else if (fs.existsSync(p) || spawnSync('sh', ['-c', `command -v ${JSON.stringify(p)}`], { stdio: 'ignore' }).status === 0) return p;
  }
  return null;
}

function runBlender(bin, config, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-b', '--factory-startup', '--python', SCRIPT, '--', config], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const add = d => { log = (log + d).slice(-4000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const kill = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Blender timed out')); }, TIMEOUT);
    child.on('error', e => { clearTimeout(kill); reject(e); });
    child.on('close', code => {
      clearTimeout(kill);
      if (code !== 0) return reject(new Error(`Blender exited ${code}: ${log.slice(-700)}`));
      resolve(log);
    });
  });
}

async function buildAccurateBuildings({ lat, lon, size, xml }) {
  const bin = blenderPath();
  if (!bin) throw new Error('Blender not found — set BLOSM_BLENDER or install Blender');
  const bbox = bboxOf(lat, lon, size);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zumbi-blosm-'));
  const osmFile = path.join(dir, 'area.osm'), outFile = path.join(dir, 'blocks.json'), cfgFile = path.join(dir, 'config.json');
  try {
    if (!xml) throw new Error('OSM XML required');
    fs.writeFileSync(osmFile, xml);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({
      osmFile, outFile, dataDir: DATA_DIR,
      minLat: bbox.s, maxLat: bbox.n, minLon: bbox.w, maxLon: bbox.e,
      half: size / 2, limit: 6000
    }));
    const started = Date.now();
    const log = await runBlender(bin, cfgFile, dir);
    if (!fs.existsSync(outFile)) throw new Error(`Blender produced no output: ${log.slice(-700)}`);
    const result = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return { blocks: result.blocks || [], ms: Date.now() - started, stats: result.stats || {} };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = { buildAccurateBuildings, blenderPath, bboxOf };

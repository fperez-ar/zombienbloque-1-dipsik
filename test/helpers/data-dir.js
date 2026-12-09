'use strict';
// Temporary data dirs so server tests never read or write the repo's maps/,
// items/ or config.json.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

const TEST_MAP = {
  name: 'Test arena',
  size: 40,
  origin: null,
  blocks: [
    { x: 12, z: 0, w: 4, d: 4, h: 5, kind: 'building', c: 1 },
    { x: 0, z: 12, w: 4, d: 4, h: 0.06, kind: 'road', c: 0 },
    { x: -12, z: 0, w: 4, d: 4, h: 5, kind: 'building', c: 2, rot: 45 }
  ],
  playerSpawns: [{ x: 0, z: 0 }],
  zombieSpawns: [{ x: -16, z: -16 }],
  itemSpawns: [{ x: 6, z: 6, item: 'medkit', respawn: 20 }],
  waves: { base: 2, perWave: 1 }
};

function makeDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zumbi-test-'));
  const itemsDir = path.join(dir, 'items');
  const mapsDir = path.join(dir, 'maps');
  fs.mkdirSync(itemsDir);
  fs.mkdirSync(mapsDir);
  for (const f of fs.readdirSync(path.join(ROOT, 'items'))) {
    fs.copyFileSync(path.join(ROOT, 'items', f), path.join(itemsDir, f));
  }
  fs.writeFileSync(path.join(mapsDir, 'arena.json'), JSON.stringify(TEST_MAP));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ map: 'arena' }));
  return { dir, itemsDir, mapsDir, configPath };
}

// Must run before require('../../src/server.js'): the data dirs are read at load.
function useDataDir() {
  const d = makeDataDir();
  process.env.ITEMS_DIR = d.itemsDir;
  process.env.MAPS_DIR = d.mapsDir;
  process.env.CONFIG_PATH = d.configPath;
  process.env.LOG_LEVEL = 'silent';
  return d;
}

function cleanup(d) {
  try { fs.rmSync(d.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

module.exports = { ROOT, TEST_MAP, makeDataDir, useDataDir, cleanup };

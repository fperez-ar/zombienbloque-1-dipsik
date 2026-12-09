'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./helpers/data-dir');

const items = {
  weapons: require('../items/weapons.json'),
  zombies: require('../items/zombies.json'),
  pickups: require('../items/pickups.json'),
  drops: require('../items/drops.json')
};
const catalog = require('../public/buildings.js').BUILDING_MODELS;
const enter = require('../public/buildings.enter.json');

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const KEY = /^[a-z][a-z0-9_]*$/;

test('every items file uses snake_case keys', () => {
  for (const [file, table] of Object.entries(items)) {
    for (const key of Object.keys(table)) {
      if (file === 'drops') continue;               // top level holds settings
      assert.match(key, KEY, `${file}: "${key}"`);
    }
  }
});

test('zombies have the fields the AI and the spawner read', () => {
  for (const [id, z] of Object.entries(items.zombies)) {
    assert.ok(isNum(z.hp) && z.hp > 0, `${id}.hp`);
    assert.ok(isNum(z.damage) && z.damage >= 0, `${id}.damage`);
    assert.ok(isNum(z.speed) && z.speed > 0, `${id}.speed`);
    assert.ok(isNum(z.scale) && z.scale > 0, `${id}.scale`);
    assert.ok(z.weight === undefined || (isNum(z.weight) && z.weight > 0), `${id}.weight`);
    assert.ok(isNum(z.score) && z.score >= 0, `${id}.score`);
    assert.ok(z.minWave === undefined || isNum(z.minWave), `${id}.minWave`);
    assert.match(z.color, /^#[0-9a-f]{6}$/i, `${id}.color`);
    if (z.fly) {
      assert.ok(isNum(z.altMin) && isNum(z.altMax) && z.altMax >= z.altMin, `${id} altitude band`);
      continue;
    }
    assert.ok(z.behavior === undefined || z.behavior === 'charge' || z.behavior === '', `${id}.behavior`);
    if (z.behavior === 'charge') {
      for (const k of ['fleeDistance', 'chargeRange', 'chargeSpeed', 'hitRange']) {
        assert.ok(isNum(z[k]) && z[k] > 0, `${id}.${k}`);
      }
    }
  }
  assert.ok(items.zombies.normal, 'the AI falls back to zombies.normal');
});

test('weapons have the fields the server reads', () => {
  for (const [id, w] of Object.entries(items.weapons)) {
    assert.ok(w.name, `${id}.name`);
    assert.ok(isNum(w.rate) && w.rate > 0, `${id}.rate`);
    if (!w.place) assert.ok(isNum(w.range) && w.range > 0, `${id}.range`);
    assert.ok(isNum(w.maxAmmo), `${id}.maxAmmo`);
    assert.ok(isNum(w.startAmmo), `${id}.startAmmo`);
    assert.ok(isNum(w.pellets) && w.pellets >= 0, `${id}.pellets`);
    assert.ok(isNum(w.spread) && w.spread >= 0, `${id}.spread`);
    if (w.melee) assert.ok(isNum(w.damage) && w.damage > 0, `${id}.damage`);
    if (w.place) {
      assert.equal(w.place, true, `${id}.place`);
      assert.ok(isNum(w.hp) && w.hp > 0, `${id}.hp`);
      assert.ok(isNum(w.w) && isNum(w.d) && isNum(w.h), `${id} barricade size`);
      assert.ok(isNum(w.placeRange) && w.placeRange > 0, `${id}.placeRange`);
    }
    if (w.projectile) assert.ok(isNum(w.projectileSpeed) && w.projectileSpeed > 0, `${id}.projectileSpeed`);
  }
  assert.equal(items.weapons.pistol.infinite, true, 'players always keep a pistol');
});

test('pickups declare a known effect type', () => {
  const types = new Set(['ammo', 'health', 'weapon', 'powerup', 'upgrade', 'nuke']);
  for (const [id, p] of Object.entries(items.pickups)) {
    assert.ok(types.has(p.type), `${id}.type "${p.type}"`);
    assert.ok(p.label, `${id}.label`);
    assert.ok(p.fraction === undefined || (isNum(p.fraction) && p.fraction >= 0), `${id}.fraction`);
    if (p.type === 'weapon') assert.ok(items.weapons[p.weapon || id], `${id} grants a real weapon`);
  }
});

test('the drop table only references real pickups and weapons', () => {
  assert.ok(isNum(items.drops.baseChance));
  assert.ok(isNum(items.drops.lifetime) && items.drops.lifetime > 0);
  assert.ok(Array.isArray(items.drops.table) && items.drops.table.length > 0);
  for (const row of items.drops.table) {
    assert.ok(items.pickups[row.item], `drop "${row.item}" exists`);
    assert.ok(isNum(row.weight) && row.weight > 0, `drop "${row.item}" weight`);
    assert.ok(row.minWave === undefined || isNum(row.minWave), `drop "${row.item}" minWave`);
  }
});

test('the building catalog is consistent', () => {
  const ids = new Set();
  for (const m of catalog) {
    assert.match(m.id, KEY, 'catalog id');
    assert.ok(!ids.has(m.id), `duplicate catalog id ${m.id}`);
    ids.add(m.id);
    assert.ok(m.label, `${m.id}.label`);
    assert.ok(Array.isArray(m.dims) && m.dims.length === 3, `${m.id}.dims`);
    const glb = path.join(ROOT, 'public', 'models', 'buildings', `${m.id}.glb`);
    assert.ok(fs.existsSync(glb), `missing model ${m.id}.glb`);
  }
});

// stairs is walkable geometry, not an enclosed shell (server.js special-cases it)
const NO_SHELL = new Set(['stairs']);

test('every solid building model has an enter shell', () => {
  for (const m of catalog) {
    if (NO_SHELL.has(m.id)) {
      assert.equal(enter[m.id], undefined, `${m.id} needs no shell`);
      continue;
    }
    const shell = enter[m.id];
    assert.ok(shell, `buildings.enter.json entry for ${m.id}`);
    assert.ok(isNum(shell.halfW) && isNum(shell.halfD) && isNum(shell.top), `${m.id} shell extents`);
    assert.ok(Array.isArray(shell.doors), `${m.id}.doors`);
  }
  for (const id of Object.keys(enter)) assert.ok(catalog.some(m => m.id === id), `enter shell ${id} has a catalog row`);
});

test('the server block list is the catalog', () => {
  // require server without booting it
  const d = require('./helpers/data-dir').makeDataDir();
  process.env.ITEMS_DIR = d.itemsDir;
  process.env.MAPS_DIR = d.mapsDir;
  process.env.CONFIG_PATH = d.configPath;
  process.env.LOG_LEVEL = 'silent';
  const server = require('../src/server.js');
  try {
    assert.deepEqual([...server.BUILDING_MODELS].sort(), catalog.map(m => m.id).sort());
  } finally {
    require('./helpers/data-dir').cleanup(d);
  }
});

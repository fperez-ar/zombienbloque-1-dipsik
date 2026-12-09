'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateCity, makeRng, CITY_DEFAULTS } = require('../public/citygen.js');
const catalog = require('../public/buildings.js').BUILDING_MODELS;

const overlap = (a, b, pad = 0) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pad && Math.abs(a.z - b.z) < (a.d + b.d) / 2 + pad;
const buildings = out => out.blocks.filter(b => b.kind === 'building');
const roads = out => out.blocks.filter(b => b.kind === 'road');

test('makeRng is deterministic and in [0,1)', () => {
  const a = makeRng(42), b = makeRng(42);
  for (let i = 0; i < 20; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
  }
});

test('same seed gives the same city, a new seed changes it', () => {
  const p = { size: 200, seed: 7 };
  const a = generateCity(p, catalog), b = generateCity(p, catalog);
  assert.deepEqual(a.blocks, b.blocks);
  const c = generateCity({ ...p, seed: 8 }, catalog);
  assert.notDeepEqual(a.blocks, c.blocks);
});

test('generated buildings never overlap each other', () => {
  const out = generateCity({ size: 300, seed: 3 }, catalog);
  const bs = buildings(out);
  assert.ok(bs.length > 10);
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
    assert.ok(!overlap(bs[i], bs[j]), `overlap ${i}/${j}`);
  }
});

test('roads are non-solid flat road blocks', () => {
  const out = generateCity({ size: 200 }, catalog);
  const rs = roads(out);
  assert.ok(rs.length > 0);
  for (const r of rs) {
    assert.equal(r.kind, 'road');
    assert.equal(r.solid, false);
    assert.ok(r.h <= 0.1);
  }
});

test('city fits inside the map and the grid adapts', () => {
  const out = generateCity({ size: 120, street: 8, lot: 30, cells: 0 }, catalog);
  assert.ok(out.stats.fits);
  const h = 120 / 2;
  for (const b of out.blocks) {
    assert.ok(Math.abs(b.x) + b.w / 2 <= h + 0.01, 'x out of map');
    assert.ok(Math.abs(b.z) + b.d / 2 <= h + 0.01, 'z out of map');
  }
  const too = generateCity({ size: 100, street: 8, lot: 40, cells: 9 }, catalog);
  assert.ok(too.stats.cells >= 1 && too.stats.cells <= 9);
  assert.ok(too.stats.fits);
});

test('default size uses the model catalogue dimensions', () => {
  const out = generateCity({ size: 300, lot: 26, perLot: 1, density: 1, seed: 5, autoModel: true, defaultSize: true }, catalog);
  const byId = new Map(catalog.map(m => [m.id, m.dims]));
  let checked = 0;
  for (const b of buildings(out)) {
    if (!b.model) continue;
    const [w, d, h] = byId.get(b.model);
    assert.ok(b.w <= w + 0.01 && b.d <= d + 0.01, `${b.model} scaled up`);
    assert.ok(Math.abs(b.h - h) < 1e-6, `${b.model} height`);
    checked++;
  }
  assert.ok(checked > 5);
});

test('without autoModel no model is assigned and sizes are free', () => {
  const out = generateCity({ size: 200, density: 1, autoModel: false }, catalog);
  for (const b of buildings(out)) assert.equal(b.model, undefined);
});

test('avoid rects are respected (no building overlaps an existing block)', () => {
  const avoid = [{ x: 0, z: 0, w: 40, d: 40 }];
  const out = generateCity({ size: 200, seed: 2, avoid }, catalog);
  for (const b of buildings(out)) assert.ok(!overlap(b, avoid[0]));
});

test('a zero-density city is only roads', () => {
  const out = generateCity({ size: 200, density: 0 }, catalog);
  assert.equal(buildings(out).length, 0);
  assert.ok(roads(out).length > 0);
  for (const k of ['size', 'seed', 'cells', 'lot', 'street', 'density', 'autoModel', 'defaultSize'])
    assert.ok(k in CITY_DEFAULTS, `default ${k}`);
});

test('a building bigger than its slot is scaled down or falls back', () => {
  const huge = [{ id: 'huge', label: 'Huge', dims: [40, 40, 80] }];
  const out = generateCity({ size: 120, lot: 22, perLot: 4, density: 1 }, huge);
  const list = buildings(out);
  assert.ok(list.length > 0);
  for (const b of list) assert.ok(b.w <= 22 && b.d <= 22, 'fits its lot');
});

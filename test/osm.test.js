'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { osmToMap, osmToMapFromJson, osmToXml } = require('../src/osm');

const LAT = 48.2, LON = 16.37, D = 0.00015; // ~16 m

// Square building + a street, in Overpass "out geom" shape.
function sampleOsm() {
  const ring = [
    [LAT - D, LON - D], [LAT - D, LON + D], [LAT + D, LON + D], [LAT + D, LON - D], [LAT - D, LON - D]
  ].map(([lat, lon]) => ({ lat, lon }));
  return {
    elements: [
      { type: 'way', id: 1, tags: { building: 'yes', 'building:levels': '3' }, geometry: ring },
      {
        type: 'way', id: 2, tags: { highway: 'residential', name: 'Testgasse' },
        geometry: [{ lat: LAT, lon: LON - 4 * D }, { lat: LAT, lon: LON + 4 * D }]
      },
      { type: 'node', id: 3, lat: LAT, lon: LON, tags: { amenity: 'bench' } }
    ]
  };
}

const BBOX = { s: LAT - 10 * D, w: LON - 10 * D, n: LAT + 10 * D, e: LON + 10 * D };

test('osmToMap turns footprints and streets into blocks inside the arena', () => {
  const map = osmToMap(sampleOsm(), { bbox: BBOX, name: 'Unit', size: 40 });
  assert.equal(map.name, 'Unit');
  assert.ok(map.size >= 20, 'arena size derived from the bbox');
  const half = map.size / 2;
  assert.ok(map.blocks.length > 0, 'produced blocks');
  for (const b of map.blocks) {
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.z));
    assert.ok(b.w > 0 && b.d > 0 && b.h > 0);
    assert.ok(Math.abs(b.x) <= half + b.w && Math.abs(b.z) <= half + b.d);
  }
  const buildings = map.blocks.filter(b => b.kind === 'building');
  assert.ok(buildings.length > 0, 'has building blocks');
  assert.ok(buildings.some(b => b.h > 3), 'multi-storey footprint is taller than a road');
  assert.ok(map.stats.buildings >= 1);
  assert.deepEqual(map.playerSpawns, []);
  assert.deepEqual(map.zombieSpawns, []);
});

test('osmToMap resolves node references instead of inline geometry', () => {
  const nodes = [
    { type: 'node', id: 10, lat: LAT - D, lon: LON - D },
    { type: 'node', id: 11, lat: LAT - D, lon: LON + D },
    { type: 'node', id: 12, lat: LAT + D, lon: LON + D },
    { type: 'node', id: 13, lat: LAT + D, lon: LON - D }
  ];
  const way = { type: 'way', id: 20, tags: { building: 'house' }, nodes: [10, 11, 12, 13, 10] };
  const map = osmToMap({ elements: [...nodes, way] }, { bbox: BBOX, name: 'Nodes', size: 40 });
  assert.ok(map.blocks.some(b => b.kind === 'building'));
});

test('osmToMapFromJson derives its own bounds', () => {
  const map = osmToMapFromJson(sampleOsm(), { name: 'Auto' });
  assert.equal(map.name, 'Auto');
  assert.ok(map.size >= 20 && map.size <= 2000);
  assert.ok(map.blocks.length > 0);
});

test('osmToMapFromJson rejects input without geometry', () => {
  assert.throws(() => osmToMapFromJson({ elements: [] }), /No geometry found/);
});

test('osmToXml emits nodes, ways and escaped tags', () => {
  const xml = osmToXml({
    elements: [{
      type: 'way', id: 5, tags: { highway: 'path', name: 'A & B "x"' },
      geometry: [{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }]
    }]
  });
  assert.match(xml, /^<\?xml version="1\.0"/);
  assert.match(xml, /<osm version="0\.6"/);
  assert.equal((xml.match(/<node /g) || []).length, 2);
  assert.match(xml, /<way id="5">/);
  assert.match(xml, /k="name" v="A &amp; B &quot;x&quot;"/);
  assert.match(xml, /<\/osm>$/);
});

test('osmToXml dedupes shared nodes and skips degenerate ways', () => {
  const p = { lat: 1, lon: 2 };
  const xml = osmToXml({
    elements: [
      { type: 'way', id: 1, geometry: [p, { lat: 3, lon: 4 }], tags: {} },
      { type: 'way', id: 2, geometry: [{ lat: 3, lon: 4 }, p], tags: {} },
      { type: 'way', id: 3, geometry: [p], tags: {} }
    ]
  });
  assert.equal((xml.match(/<node /g) || []).length, 2);
  assert.equal((xml.match(/<way /g) || []).length, 2);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { useDataDir, cleanup, TEST_MAP } = require('./helpers/data-dir');
const d = useDataDir();            // must run before the server is required
const server = require('../src/server.js');

let base;

test.before(async () => {
  const port = await server.start(0, '127.0.0.1');
  base = `http://127.0.0.1:${port}`;
});
test.after(async () => {
  await server.stop();
  cleanup(d);
});

const get = path => fetch(base + path);
const send = (method, path, body) => fetch(base + path, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
});

test('GET /api/maps lists the fixture map as active', async () => {
  const r = await get('/api/maps');
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.active, 'arena');
  assert.ok(body.maps.some(m => m.id === 'arena'));
  const row = body.maps.find(m => m.id === 'arena');
  assert.equal(row.name, TEST_MAP.name);
  assert.equal(row.blocks, TEST_MAP.blocks.length);
});

test('unknown api endpoints answer 404 json', async () => {
  const r = await get('/api/nope');
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { error: 'unknown endpoint' });
});

test('GET /api/maps/:id returns the map, or 404', async () => {
  const ok = await get('/api/maps/arena');
  assert.equal(ok.status, 200);
  const map = await ok.json();
  assert.equal(map.size, TEST_MAP.size);
  assert.equal(map.blocks.length, TEST_MAP.blocks.length);
  assert.equal(map.playerSpawns.length, 1);

  assert.equal((await get('/api/maps/ghost')).status, 404);
});

test('rejects path traversal in map ids', async () => {
  const r = await get('/api/maps/..%2Fconfig');
  assert.equal(r.status, 404);
});

test('PUT /api/maps/:id creates a map and applies it when active', async () => {
  const created = { ...TEST_MAP, name: 'Second', blocks: TEST_MAP.blocks.slice(0, 1) };
  const r = await send('PUT', '/api/maps/second', created);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.equal(body.map.name, 'Second');
  assert.equal(body.map.id, 'second');

  const back = await (await get('/api/maps/second')).json();
  assert.equal(back.blocks.length, 1);

  const arena = await (await get('/api/maps/arena')).json();
  assert.equal(arena.blocks.length, TEST_MAP.blocks.length, 'other maps are untouched');

  assert.equal((await get('/api/maps')).status, 200);
});

test('PUT with a bad id fails without writing', async () => {
  const r = await send('PUT', '/api/maps/..%2Fx', TEST_MAP);
  assert.equal(r.status, 404);                     // url regex does not match
  const bad = await send('PUT', '/api/maps/bad id', TEST_MAP);
  assert.notEqual(bad.status, 200);
});

test('PUT /api/maps/arena applies the edit to the running game', async () => {
  const edited = { ...TEST_MAP, name: 'Edited arena', blocks: TEST_MAP.blocks.slice(1) };
  const r = await send('PUT', '/api/maps/arena', edited);
  assert.equal(r.status, 200);
  assert.equal(server.map.name, 'Edited arena');
  assert.equal(server.obstacles.length, TEST_MAP.blocks.length - 1);

  await send('PUT', '/api/maps/arena', TEST_MAP);   // restore
  assert.equal(server.map.name, TEST_MAP.name);
});

test('malformed map bodies report a 500 with a message', async () => {
  const r = await send('PUT', '/api/maps/broken', '{not json');
  assert.equal(r.status, 500);
  assert.match((await r.json()).error, /JSON|Unexpected|position/i);
});

test('POST /api/active switches maps and refuses unknown ids', async () => {
  await send('PUT', '/api/maps/second', TEST_MAP);
  const r = await send('POST', '/api/active', { id: 'second' });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.equal(body.active, 'second');
  assert.equal(server.activeId, 'second');

  const missing = await send('POST', '/api/active', { id: 'ghost' });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).active, 'second');

  await send('POST', '/api/active', { id: 'arena' });
});

test('DELETE refuses the active map and removes inactive ones', async () => {
  const active = await send('DELETE', '/api/maps/arena');
  assert.equal(active.status, 400);
  assert.match((await active.json()).error, /active/);

  assert.equal((await send('DELETE', '/api/maps/second')).status, 200);
  assert.equal((await get('/api/maps/second')).status, 404);
  assert.equal((await send('DELETE', '/api/maps/second')).status, 200, 'delete is idempotent');
});

test('GET /api/items returns the loaded tables', async () => {
  const r = await get('/api/items');
  assert.equal(r.status, 200);
  const items = await r.json();
  for (const k of ['weapons', 'zombies', 'pickups', 'drops']) assert.ok(items[k], k);
  assert.ok(items.weapons.pistol);
});

test('PUT /api/items validates and persists', async () => {
  const before = await (await get('/api/items')).json();
  const bad = await send('PUT', '/api/items', { weapons: {} });
  assert.equal(bad.status, 500);
  assert.match((await bad.json()).error, /weapons, zombies and pickups/);

  const r = await send('PUT', '/api/items', before);
  assert.equal(r.status, 200);
  assert.equal(server.items.weapons.pistol.name, before.weapons.pistol.name);
});

test('static files: game, editor and assets', async () => {
  const index = await get('/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(await index.text(), /<canvas|<script/i);

  const editor = await get('/editor');
  assert.equal(editor.status, 200);
  assert.match(await editor.text(), /editor\.js/);

  const js = await get('/client.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);

  assert.equal((await get('/nope.js')).status, 404);
});

test('static handler refuses to escape the public dir', async () => {
  const port = new URL(base).port;
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/..%2Fpackage.json' }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('the running tick loop does not throw with no players', () => {
  assert.doesNotThrow(() => server.tick());
});

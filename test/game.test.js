'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');

const { useDataDir, cleanup } = require('./helpers/data-dir');
const d = useDataDir();
const server = require('../src/server.js');

let ws, me, inbox = [];

function recv(type, ms = 2000) {
  const i = inbox.findIndex(m => m.t === type);
  if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${type}" message in ${ms}ms`)), ms);
    const onMsg = raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.t !== type) return;
      clearTimeout(timer);
      ws.off('message', onMsg);
      resolve(m);
    };
    ws.on('message', onMsg);
  });
}

function clearZombies() { server.zombies.clear(); }
// Drop queued frames: the server broadcasts every tick, so a stale message
// could satisfy a `recv()` before the action under test is applied.
function drain() { inbox.length = 0; }

function putZombie(over) {
  const z = { id: 90000 + (server.zombies.size + 1), type: 'normal', x: 0, z: -10, y: 0, r: 0, hp: 40, maxHp: 40, last: 0, ...over };
  server.zombies.set(z.id, z);
  return z;
}

test.before(async () => {
  const port = await server.start(0, '127.0.0.1');
  ws = new WebSocket(`ws://127.0.0.1:${port}`);
  ws.on('message', raw => { try { inbox.push(JSON.parse(raw)); } catch { /* ignore */ } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ t: 'join', name: 'Tester' }));
  const w = await recv('welcome');
  me = server.players.get(w.id);
});

test.after(async () => {
  ws.close();
  await server.stop();
  cleanup(d);
});

test('join returns a welcome with items, obstacles and a spawn', async () => {
  assert.ok(me, 'player created');
  assert.equal(me.name, 'Tester');
  assert.equal(me.hp, 100);
  assert.deepEqual(Object.keys(me.weapons), ['pistol']);
  assert.equal(me.cur, 'pistol');
  assert.ok(Array.isArray(server.obstacles));
  assert.ok(server.items.weapons.pistol);
  const welcome = inbox.find(m => m.t === 'welcome');
  assert.ok(welcome, 'join answered with a welcome');
  assert.ok(Number.isFinite(welcome.spawn.x) && Number.isFinite(welcome.spawn.z), 'spawn point is usable');
});

test('state messages move the player inside the arena', async () => {
  ws.send(JSON.stringify({ t: 'state', p: [5, 0, -5], yaw: 1, pitch: 0.2 }));
  await recv('me');
  assert.deepEqual(me.pos.slice(0, 1), [5]);
  assert.equal(me.pos[2], -5);
  assert.equal(me.yaw, 1);
  assert.ok(Math.abs(me.pitch - 0.2) < 1e-9);

  drain();
  ws.send(JSON.stringify({ t: 'state', p: [9999, 0, -9999] }));
  await recv('me');
  // the handler clamps to arena - 0.5, well inside the tick clamp at arena - 1
  assert.equal(me.pos[0], server.arena - 0.5, 'x clamped');
  assert.equal(me.pos[2], -(server.arena - 0.5), 'z clamped');
});

test('startWave queues base + perWave * wave zombies', () => {
  server.game.n = 0;
  server.startWave();
  assert.equal(server.game.n, 1);
  assert.equal(server.game.state, 'active');
  assert.equal(server.game.toSpawn, 2 + 1 * 1);   // fixture waves {base:2, perWave:1}
});

test('tick spawns zombies until the queue empties', () => {
  clearZombies();
  server.game.state = 'active';
  server.game.toSpawn = 2;
  server.game.spawnCd = 0;
  server.tick();
  assert.equal(server.zombies.size, 1, 'one zombie per tick');
  assert.equal(server.game.toSpawn, 1, 'the queue shrank by one');
  for (let i = 0; i < 40 && server.game.toSpawn > 0; i++) { server.game.spawnCd = 0; server.tick(); }
  assert.equal(server.game.toSpawn, 0, 'the queue drains');
  assert.equal(server.zombies.size, 2, 'both queued zombies exist');
  for (const z of server.zombies.values()) {
    assert.ok(server.items.zombies[z.type], `known type ${z.type}`);
    assert.ok(z.maxHp > 0 && z.hp === z.maxHp);
  }
});

test('zombies walk toward the player', () => {
  clearZombies();
  server.game.state = 'active';
  server.game.toSpawn = 5;
  me.pos = [0, 0, 0];
  me.alive = true;
  const z = putZombie({ x: 0, z: -12, hp: 500, maxHp: 500 });
  const before = Math.hypot(z.x - me.pos[0], z.z - me.pos[2]);
  server.tick();
  const after = Math.hypot(z.x - me.pos[0], z.z - me.pos[2]);
  assert.ok(after < before, `moved closer (${before} -> ${after})`);
  assert.ok(z.mode, 'has a behaviour mode the client can render');
});

test('a zombie in reach damages the player', () => {
  clearZombies();
  server.game.toSpawn = 5;
  me.pos = [0, 0, 0]; me.hp = me.maxHp; me.alive = true;
  putZombie({ x: 0, z: 0.9, hp: 500, maxHp: 500, last: 0 });
  server.tick();
  assert.ok(me.hp < me.maxHp, `player took damage (hp ${me.hp})`);
});

test('a pistol hit removes hp, scores and kills', () => {
  clearZombies();
  server.game.toSpawn = 5;
  me.pos = [0, 0, 0]; me.yaw = 0; me.pitch = 0; me.cur = 'pistol'; me.lastShot = 0;
  const score = me.score, kills = me.kills;
  const z = putZombie({ x: 0, z: -5, hp: 1, maxHp: 40 });
  server.shoot(me, { yaw: 0, pitch: 0 });
  assert.equal(server.zombies.has(z.id), false, 'zombie died');
  assert.ok(me.score > score, 'score went up');
  assert.equal(me.kills, kills + 1);
});

test('turning around misses', () => {
  clearZombies();
  server.game.toSpawn = 5;
  me.pos = [0, 0, 0]; me.yaw = Math.PI; me.lastShot = 0;
  const z = putZombie({ x: 0, z: -5, hp: 40, maxHp: 40 });
  server.shoot(me, { yaw: Math.PI, pitch: 0 });
  assert.ok(server.zombies.has(z.id), 'zombie survived');
  assert.equal(z.hp, 40);
});

test('the sledgehammer hits a cone and shoves the target', () => {
  clearZombies();
  server.game.toSpawn = 5;
  me.pos = [0, 0, 0]; me.weapons.hammer = true; me.cur = 'hammer'; me.lastShot = 0;
  const near = putZombie({ id: 91001, x: 0, z: -2, hp: 30, maxHp: 30 });
  const behind = putZombie({ id: 91002, x: 0, z: 2, hp: 30, maxHp: 30 });
  server.shoot(me, { yaw: 0, pitch: 0 });
  assert.equal(server.zombies.has(near.id), false, 'front zombie died');
  assert.ok(server.zombies.has(behind.id), 'outside the cone survived');
  me.cur = 'pistol';
});

test('barricades are placed, block zombies and break', () => {
  clearZombies();
  server.clearBarricades();
  server.game.toSpawn = 5;
  me.pos = [0, 0, 0]; me.yaw = 0; me.pitch = 0;
  me.weapons.barricade_wood = true; me.cur = 'barricade_wood';
  me.ammo.barricade_wood = 5; me.lastShot = 0;
  const obstacles = server.obstacles.length;
  server.shoot(me, { yaw: 0, pitch: 0 });
  assert.equal(server.barricades.size, 1, 'one barricade');
  assert.equal(server.obstacles.length, obstacles + 1);

  const bar = [...server.barricades.values()][0];
  assert.equal(bar.owner, me.id);
  assert.ok(bar.hp > 0);
  server.damageBarricade(bar, bar.hp);
  assert.equal(server.barricades.size, 0, 'destroyed barricade is removed');
  assert.equal(server.obstacles.length, obstacles);
  me.cur = 'pistol';
});

test('pickups: weapon grants ammo, medkit heals, health at full hp is refused', () => {
  const shotgun = server.applyPickup(me, 'shotgun');
  assert.equal(shotgun, true);
  assert.equal(me.weapons.shotgun, true);
  assert.ok(me.ammo.shotgun > 0);

  me.hp = 50;
  server.applyPickup(me, 'medkit');
  assert.ok(me.hp > 50);

  me.hp = me.maxHp;
  assert.equal(server.applyPickup(me, 'medkit'), false, 'cannot waste a medkit');
  assert.equal(server.applyPickup(me, 'does_not_exist'), true, 'unknown items are ignored');
});

test('map item spawns are collected on contact', () => {
  server.spawnMapItems();
  assert.ok(server.pickups.size >= 1, 'fixture map has an item spawn');
  me.hp = 10; me.pos = [6, 0, 6]; me.alive = true;
  server.tick();
  assert.ok(me.hp > 10, 'walked over the medkit');
});

test('a downed player ends the wave', () => {
  clearZombies();
  server.game.state = 'active';
  server.game.toSpawn = 0;
  server.hurt(me, 9999, 'test');
  assert.equal(me.alive, false);
  assert.equal(me.hp, 0);
  server.tick();
  assert.equal(server.game.state, 'over');
});

test('restart resets the game and the players', async () => {
  server.game.n = 3;
  server.game.state = 'active';
  ws.send(JSON.stringify({ t: 'restart' }));
  const m = await recv('restart');
  assert.ok(m.spawn, 'restart carries the spawn point');
  assert.equal(server.game.n, 0);
  assert.equal(me.alive, true);
  assert.equal(me.hp, me.maxHp);
  assert.deepEqual(Object.keys(me.weapons), ['pistol']);
});

test('weapon selection only accepts owned weapons', async () => {
  ws.send(JSON.stringify({ t: 'weapon', id: 'sniper' }));
  await recv('snap');
  assert.equal(me.cur, 'pistol', 'unowned weapon is ignored');
});

test('snapshots describe the wave state for the HUD', async () => {
  clearZombies();
  server.game.state = 'active';
  server.game.n = 2;
  server.game.toSpawn = 3;
  drain();
  const snap = await recv('snap');
  assert.equal(snap.w.state, 'active');
  assert.equal(snap.w.n, 2);
  assert.equal(snap.w.left, server.zombies.size + server.game.toSpawn);
});

test('garbage frames do not crash the socket', async () => {
  ws.send('not json');
  ws.send(JSON.stringify({ t: 'shoot', yaw: 'x' }));
  ws.send(JSON.stringify({ t: 'state', p: 'nope' }));
  drain();
  ws.send(JSON.stringify({ t: 'state', p: [2, 0, 2], yaw: 0.5 }));
  await recv('me');
  assert.deepEqual(me.pos.slice(0, 3), [2, me.pos[1], 2], 'frames still apply after garbage');
});

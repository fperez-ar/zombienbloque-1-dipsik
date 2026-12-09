'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { useDataDir, cleanup } = require('./helpers/data-dir');
const d = useDataDir();
const server = require('../src/server.js');

let me;

test.before(() => {
  const ws = { readyState: 1, send() {}, on() {}, terminate() {} };
  me = server.newPlayer(ws, 'Unit', 'tank');
  server.players.set(me.id, me);
  server.startWave();                     // game.n = 1
  server.game.state = 'active';
  server.game.toSpawn = 99;               // keep the wave running
  me.alive = true;
});

test.after(async () => {
  await server.stop();
  cleanup(d);
});

const zombie = over => {
  const z = { id: 50000 + server.zombies.size + 1, type: 'normal', x: 0, z: 0, y: 0, r: 0, hp: 40, maxHp: 40, last: 0, ...over };
  server.zombies.set(z.id, z);
  return z;
};

test('a perk sets the starting hit points', () => {
  assert.equal(server.newPlayer({}, 'x', 'tank').maxHp, 120);
  assert.equal(server.newPlayer({}, 'x', '').maxHp, 100);
  assert.equal(server.newPlayer({}, 'x', 'nonsense').perk, '', 'unknown perks are dropped');
});

test('sanitizeBlock clamps and normalizes every field', () => {
  const b = server.sanitizeBlock({
    x: 1.23456, z: 'nope', w: -4, d: 0, h: 0, rot: -30, kind: 'road',
    c: 9, model: 'house_a', solid: true, y: 3.333, color: '#ABCDEF'
  });
  assert.equal(b.x, 1.23);
  assert.equal(b.z, 0);
  assert.equal(b.w, 0.2);
  assert.equal(b.d, 0.2);
  assert.equal(b.h, 0.02);
  assert.equal(b.rot, 330);
  assert.equal(b.c, 1);
  assert.equal(b.solid, false, 'roads are never solid');
  assert.equal(b.model, undefined, 'roads take no model');
  assert.equal(b.y, 3.33);
  assert.equal(b.color, '#abcdef');

  const house = server.sanitizeBlock({ kind: 'building', model: 'house_a', h: 0 });
  assert.equal(house.model, 'house_a');
  assert.equal(house.solid, true);
  assert.equal(server.sanitizeBlock({ kind: 'building', model: 'nope' }).model, undefined);
  assert.equal(server.sanitizeBlock({ color: 'red' }).color, undefined);
});

test('sanitizeTerrain fills and clamps the height grid', () => {
  const t = server.sanitizeTerrain({ cols: 2, rows: 2, heights: [1, 99999], size: 1, rot: -90 });
  assert.equal(t.cols, 2);
  assert.equal(t.size, 20);
  assert.equal(t.rot, 270);
  assert.equal(t.heights.length, 4);
  assert.equal(t.heights[1], 1000);
  assert.equal(t.heights[2], 0);
  assert.equal(server.sanitizeTerrain(null), undefined);
  assert.equal(server.sanitizeTerrain({ heights: 'x' }), undefined);
});

test('sanitizeMap keeps the shape the client expects', () => {
  const m = server.sanitizeMap({ size: 5, blocks: [{ x: 0, z: 0 }], playerSpawns: [{ x: 1, z: 2 }] }, 'id1');
  assert.equal(m.id, 'id1');
  assert.equal(m.size, 20);
  assert.equal(m.name, 'id1');
  assert.equal(m.blocks.length, 1);
  assert.deepEqual(m.playerSpawns, [{ x: 1, z: 2 }]);
  assert.deepEqual(m.zombieSpawns, []);
  assert.equal(m.origin, null);
});

test('blockRay stops a bullet at a solid block', () => {
  const b = { x: 0, z: 0, w: 4, d: 4, h: 4, rot: 0 };
  const t = server.blockRay(b, [0, 1, 10], [0, 0, -1]);
  assert.ok(t > 7 && t < 9, `hit distance ${t}`);
  assert.equal(server.blockRay(b, [0, 1, 10], [0, 0, 1]), -1, 'looking away misses');
});

test('blockRay finds the doorway of an enterable model', () => {
  const shell = server.enterParts({ model: 'house_a', x: 0, z: 0, w: 10, d: 10, h: 7.5 });
  assert.ok(shell, 'house_a has a shell');
  assert.ok(shell.parts.length > 0);
  const b = { model: 'house_a', x: 0, z: 0, w: 10, d: 10, h: 7.5 };
  const wall = server.blockRay(b, [0, 1, 20], [0, 0, -1]);
  const box = server.blockRay({ x: 0, z: 0, w: 10, d: 10, h: 7.5 }, [0, 1, 20], [0, 0, -1]);
  assert.ok(wall > 0, 'the wall stops the ray');
  assert.ok(Math.abs(wall - box) > 1e-6, 'the shell is not just the full box');
});

test('a house doorway is walkable at head height, its walls are not', () => {
  const before = server.activeId;
  const probe = { ...server.map, name: 'Shell probe', blocks: [{ model: 'house_a', x: 0, z: 0, w: 10, d: 10, h: 7.5, kind: 'building' }] };
  server.saveMap('shell-probe', probe);
  assert.equal(server.applyMapFile('shell-probe'), true);
  try {
    let open = 0, closed = 0;
    for (let a = 0; a < 360; a += 2) {
      const r = a * Math.PI / 180;
      // sample just outside the 10x10 footprint and inside it, at chest height
      const hit = server.blockedAt(Math.cos(r) * 4.9, Math.sin(r) * 4.9, 1.2, 0.3);
      hit ? closed++ : open++;
    }
    assert.ok(open > 0, 'the doors let a player walk through');
    assert.ok(closed > 0, 'the walls still stop a player');
  } finally {
    server.applyMapFile(before);
  }
});

// Apply a one-building map for the navigation tests below.
function shellMap(id, block) {
  const before = server.activeId;
  server.saveMap(id, { ...server.map, name: id, blocks: [block], playerSpawns: [], zombieSpawns: [], itemSpawns: [] });
  assert.equal(server.applyMapFile(id), true);
  return before;
}

const HOUSE = { model: 'house_a', x: 0, z: 0, w: 10, d: 10, h: 7.5, kind: 'building' };

test('only the space inside the walls counts as inside a building', () => {
  const before = shellMap('inside-probe', HOUSE);
  try {
    // 4.9 is inside the 10x10 footprint but outside the 8.2x8.2 walled envelope
    assert.equal(server.buildingAt({ x: 0, z: 4.9, y: 0 }), null, 'the ring outside the walls is outdoors');
    assert.equal(server.shellAtPoint(0, 1.6, 4.9), null);
    assert.ok(server.buildingAt({ x: 0, z: 3, y: 0 }), 'the room is indoors');
    assert.ok(server.shellAtPoint(0, 1.6, 3), 'and a player in it is a target to walk to');
  } finally {
    server.applyMapFile(before);
  }
});

test('the door goal crosses the threshold instead of parking outside', () => {
  const g = server.doorGoal({ x: 0, z: 5.2, y: 0 }, HOUSE, false);
  assert.ok(g.z < 4.1, `goal z ${g.z.toFixed(2)} is past the outer face, not 1 m in front of it`);
  assert.ok(Math.abs(g.x) < 0.1, 'dead ahead of the door');
  const far = server.doorGoal({ x: 0, z: 14, y: 0 }, HOUSE, false);
  assert.ok(far.z > 4.2, 'from a distance the walker lines up outside first');
  const side = server.doorGoal({ x: 14, z: 0, y: 0 }, HOUSE, false);
  assert.ok(side.x > 4.6, 'from the side it rounds the corner');
  const back = server.doorGoal({ x: 0, z: -12, y: 0 }, HOUSE, false);
  assert.ok(back.z < -4.1, 'from behind it heads for the back corner first');
});

test('walkers enter a house from every side and reach a player inside', () => {
  const before = shellMap('enter-probe', HOUSE);
  const savedSpawn = server.game.toSpawn;
  server.game.toSpawn = 0;                  // no extra spawns: one walker, deterministic
  const savedPos = me.pos;
  try {
    for (const [sx, sz] of [[0, 12], [0, -12], [-14, 0], [14, 2], [-12, -9]]) {
      server.zombies.clear();
      me.pos = [0, 1.6, 0];
      const z = zombie({ x: sx, z: sz, hp: 900, maxHp: 900 });
      let t = -1;
      for (let i = 0; i < 500 && t < 0; i++) {
        server.tick();
        if (server.buildingAt(z) === server.map.blocks[0]) t = i;
      }
      assert.ok(t >= 0, `walker from ${sx},${sz} stalls at ${z.x.toFixed(1)},${z.z.toFixed(1)}`);
    }
  } finally {
    server.game.toSpawn = savedSpawn;
    me.pos = savedPos;
    server.zombies.clear();
    server.applyMapFile(before);
  }
});

test('generated storeys are 50% taller, so tall blocks get fewer floors', () => {
  const b = { model: 'apartment', x: 0, z: 0, w: 14, d: 13, h: 27 };
  const c = server.enterParts(b);
  assert.equal(c.surf.ramps.length, 4, '5 storeys: one ramp per gap');
  const sh = c.surf.ramps[0].y1 - c.surf.ramps[0].y0;
  assert.ok(sh > 4.6 && sh < 5.0, `storey height ${sh}`);
  const house = server.enterParts({ model: 'house_a', x: 0, z: 0, w: 10, d: 10, h: 7.5 });
  assert.equal(house.surf.ramps.length, 0, 'single-storey houses stay single-storey');
});

test('walkers climb to a player on an upper storey', () => {
  const before = shellMap('floor-probe', { model: 'apartment', x: 0, z: 0, w: 14, d: 13, h: 27, kind: 'building' });
  const savedSpawn = server.game.toSpawn;
  server.game.toSpawn = 0;
  const savedPos = me.pos;
  try {
    me.pos = [0, 1.6 + 6, 0];               // second storey
    const z = zombie({ x: 0, z: 12, hp: 900, maxHp: 900 });
    let up = false;
    for (let i = 0; i < 600 && !up; i++) { server.tick(); up = z.y > 3; }
    assert.ok(up, `walker stayed at y ${z.y.toFixed(2)}`);
  } finally {
    server.game.toSpawn = savedSpawn;
    me.pos = savedPos;
    server.zombies.clear();
    server.applyMapFile(before);
  }
});

test('walkGround follows the terrain and drops off building edges', () => {
  assert.equal(server.walkGround(0, 0, 0), 0);
  const terrain = { cols: 2, rows: 2, size: 40, heights: [3, 3, 3, 3] };
  const saved = server.map.terrain;
  server.map.terrain = terrain;
  try {
    assert.equal(server.walkGround(0, 0, 0), 3);
    assert.equal(server.walkGround(0, 0, 100), 3, 'clamped, never NaN');
  } finally {
    server.map.terrain = saved;
  }
});

test('spawns fall back to a ring when the map has no zombie spawns', () => {
  const saved = server.map.zombieSpawns;
  server.map.zombieSpawns = [];
  try {
    for (let i = 0; i < 20; i++) {
      const p = server.zombieSpawnPos();
      const r = Math.hypot(p.x, p.z);
      assert.ok(Math.abs(r - (server.arena - 1.5)) < 1e-6, `on the ring (${r})`);
    }
  } finally {
    server.map.zombieSpawns = saved;
  }
});

test('pickType only returns configured zombies', () => {
  for (let i = 0; i < 200; i++) {
    const t = server.pickType();
    assert.ok(server.items.zombies[t], `unknown type ${t}`);
  }
});

test('spawnZombie scales hit points with the wave', () => {
  server.zombies.clear();
  server.game.n = 3;
  server.spawnZombie();
  const z = [...server.zombies.values()][0];
  const cfg = server.items.zombies[z.type];
  assert.equal(z.hp, (40 + 8 * 3) * cfg.hp);
  assert.equal(z.maxHp, z.hp);
});

test('rockets fly, explode and hurt everything in the blast', () => {
  server.zombies.clear();
  server.rockets.length = 0;
  me.pos = [0, 0, 0]; me.weapons.rocket = true; me.cur = 'rocket';
  me.ammo.rocket = 3; me.lastShot = 0; me.alive = true;
  const near = zombie({ x: 0, z: -3, hp: 30, maxHp: 30 });
  const far = zombie({ x: 0, z: -40, hp: 30, maxHp: 30 });
  server.shoot(me, { yaw: 0, pitch: 0 });
  assert.equal(server.rockets.length, 1);
  const score = me.score;
  for (let i = 0; i < 200 && server.rockets.length; i++) server.stepRockets();
  assert.equal(server.rockets.length, 0, 'rocket went off');
  assert.equal(server.zombies.has(near.id), false, 'blast killed the close zombie');
  assert.ok(server.zombies.has(far.id), 'zombie outside the blast lived');
  assert.ok(me.score > score);
  me.cur = 'pistol';
});

test('homing rockets steer toward their target', () => {
  server.zombies.clear();
  server.rockets.length = 0;
  me.pos = [0, 0, 0]; me.cur = 'homing'; me.lastShot = 0; me.ammo.homing = 3;
  me.weapons.homing = true;
  const z = zombie({ x: 8, z: -8, hp: 500, maxHp: 500 });
  server.shoot(me, { yaw: 0, pitch: 0, target: z.id });
  assert.equal(server.rockets[0].homing, true);
  const x0 = server.rockets[0].x;
  server.stepRockets();
  assert.equal(server.rockets.length, 1, 'still in flight');
  assert.ok(server.rockets[0].x !== x0, 'steered off the launch axis');
  me.cur = 'pistol';
});

test('killZombie scores, counts and can drop loot', () => {
  server.zombies.clear();
  const z = zombie({ hp: 1, maxHp: 40 });
  const score = me.score, kills = me.kills;
  server.killZombie(z, me, true);
  assert.equal(server.zombies.size, 0);
  assert.ok(me.score > score);
  assert.equal(me.kills, kills + 1);
  const after = { score: me.score, kills: me.kills };
  server.killZombie({ id: 999999 }, me, true);
  assert.deepEqual({ score: me.score, kills: me.kills }, after, 'a stale id changes nothing');
});

test('rollDrop respects the map override and the chance', () => {
  const saved = server.map.drops;
  server.map.drops = { baseChance: 1, lifetime: 5, table: [{ item: 'medkit', weight: 1 }] };
  server.pickups.clear();
  try {
    server.rollDrop({ x: 1, z: 2, type: 'normal' }, me);
    assert.equal(server.pickups.size, 1, 'guaranteed drop');
    const p = [...server.pickups.values()][0];
    assert.equal(p.item, 'medkit');
    assert.ok(p.expires > Date.now());

    server.pickups.clear();
    server.map.drops = { baseChance: 1, lifetime: 5, table: [{ item: 'medkit', minWave: 99, weight: 1 }] };
    server.rollDrop({ x: 0, z: 0, type: 'normal' }, me);
    assert.equal(server.pickups.size, 0, 'wave-gated table is empty');
  } finally {
    server.map.drops = saved;
    server.pickups.clear();
  }
});

test('powerups set a global timer', () => {
  server.applyPowerup({ effect: 'double_damage', duration: 2, mult: 3 }, 'double_damage');
  assert.ok(server.gfx.dmgUntil > Date.now());
  assert.equal(server.gfx.dmgMult, 3);
});

test('a nuke clears the field', () => {
  server.zombies.clear();
  zombie({ id: 70001 });
  zombie({ id: 70002 });
  me.alive = true; me.pos = [0, 0, 0];
  server.applyPickup(me, 'nuke');
  assert.equal(server.zombies.size, 0);
});

test('a barricade blocks walkers and zombies break it down', () => {
  server.clearBarricades();
  server.zombies.clear();
  me.pos = [0, 0, 0];
  server.placeBarricade(me, server.items.weapons.barricade_wire, [0, 1.6, 0], [0, 0, -1], 0);
  assert.equal(server.barricades.size, 1);
  const bar = [...server.barricades.values()][0];
  assert.equal(bar.thorns > 0, true, 'wire has thorns');
  const z = zombie({ x: bar.block.x, z: bar.block.z + 1.2, hp: 500, maxHp: 500 });
  server.tick();
  assert.ok(bar.hp < bar.maxHp, 'zombie chewed on the barricade');
  assert.ok(z.hp < 500, 'thorns hurt the zombie');
  server.clearBarricades();
  assert.equal(server.obstacles.length, server.map.blocks.length);
});

test('resetGame wipes the field and respawns map items', () => {
  server.zombies.clear();
  zombie({ id: 71001 });
  server.rockets.length = 0;
  server.game.n = 4;
  server.resetGame();
  assert.equal(server.game.n, 0);
  assert.equal(server.game.state, 'intermission');
  assert.equal(server.zombies.size, 0);
  assert.equal(server.pickups.size, 1, 'map item spawns are back');
});

test('resetPlayer keeps unlocks on a soft reset', () => {
  me.score = 500; me.weapons.shotgun = true;
  server.resetPlayer(me, false);
  assert.equal(me.hp, me.maxHp);
  assert.equal(me.weapons.shotgun, true);
  server.resetPlayer(me, true);
  assert.equal(me.weapons.shotgun, undefined);
  assert.equal(me.score, 0);
});

test('damageBarricade drops the block when the hp runs out', () => {
  server.clearBarricades();
  server.placeBarricade(me, server.items.weapons.barricade_wood, [0, 1.6, 0], [0, 0, -1], 0);
  const bar = [...server.barricades.values()][0];
  const n = server.obstacles.length;
  assert.equal(server.damageBarricade(bar, 1), false, 'survives a small hit');
  assert.equal(server.damageBarricade(bar, 1e9), true, 'reports the kill');
  assert.equal(server.obstacles.length, n - 1, 'block removed from collision');
  assert.equal(server.damageBarricade(bar, 1), false, 'second hit is a no-op');
});

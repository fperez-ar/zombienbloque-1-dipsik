'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepZombie, flyAlt } = require('../src/zombies');
const ZOMBIES = require('../items/zombies.json');

const DT = 1 / 20;

function makeEnv(over = {}) {
  const calls = { hurt: [], barricade: [], kills: [], pushOut: 0 };
  const env = {
    dt: DT, now: 100000, bt: 1, arena: 50,
    game: { n: 1 }, items: { zombies: ZOMBIES },
    live: [], zs: [],
    heightAt: () => 0,
    walkGround: (x, z, y) => (Number.isFinite(y) ? y : 0),
    walkStep: (z, tx, tz, len) => {
      const dx = tx - z.x, dz = tz - z.z, d = Math.hypot(dx, dz) || 1;
      z.x += dx / d * len; z.z += dz / d * len;
    },
    pushOut: () => { calls.pushOut++; },
    buildingAt: () => null,
    shellAtPoint: () => null,
    doorGoal: () => null,
    rampGoal: () => null,
    barricades: () => [],
    hurt: (p, dmg) => { calls.hurt.push(dmg); },
    damageBarricade: (b, dmg) => { calls.barricade.push(dmg); return false; },
    killZombie: z => { calls.kills.push(z.id); },
    zombieLabel: z => `Z${z.id}`,
    getPlayer: () => ({ id: 99 }),
    PLAYER_EYE: 1.6,
    ...over
  };
  return { env, calls };
}

function zombie(over = {}) {
  return { id: 1, type: 'normal', x: 0, z: 0, y: 0, r: 0, hp: 40, maxHp: 40, last: 0, ...over };
}

test('flyAlt stays inside the configured band', () => {
  const cfg = { altMin: 7, altMax: 12 };
  for (let i = 0; i < 200; i++) {
    const a = flyAlt(cfg);
    assert.ok(a >= 7 && a <= 12, `alt ${a}`);
  }
  assert.ok(flyAlt({}) >= 7 && flyAlt({}) <= 12);
  assert.ok(flyAlt({ altMin: 9, altMax: 3 }) >= 9);
});

test('walker pace scales with the wave number, capped at wave 12', () => {
  const at = n => {
    const z = zombie();
    const { env } = makeEnv({ live: [{ pos: [10, 0, 0] }], zs: [z], game: { n } });
    stepZombie(z, env);
    return z.x / DT;
  };
  assert.ok(Math.abs(at(1) - 2.52) < 1e-9);
  assert.ok(Math.abs(at(5) - (2.4 + 0.6)) < 1e-9);
  assert.equal(at(30), at(12), 'capped after wave 12');
});

test('walker chases the nearest player', () => {
  const z = zombie();
  const { env } = makeEnv({ live: [{ pos: [10, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  // one tick of walking: (2.4 + 0.12 * wave) * speed * dt
  assert.ok(Math.abs(z.x - 2.52 * DT) < 1e-9, `walked ${z.x}`);
  assert.equal(z.z, 0);
  assert.equal(z.mode, 'chase');
  assert.ok(Math.abs(z.r - Math.atan2(-10, 0)) < 1e-9, 'faces the player');
});

test('walker attacks and damages a player in melee range on the hit cadence', () => {
  const z = zombie();
  const { env, calls } = makeEnv({ live: [{ pos: [1, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.equal(z.mode, 'attack');
  assert.deepEqual(calls.hurt, [ZOMBIES.normal.damage]);
  stepZombie(z, env);                       // still cooling down
  assert.equal(calls.hurt.length, 1);
  env.now += 1100;
  stepZombie(z, env);
  assert.equal(calls.hurt.length, 2);
});

test('walker ignores a player on another storey', () => {
  const z = zombie();
  const { env, calls } = makeEnv({ live: [{ pos: [1, 3, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.deepEqual(calls.hurt, []);
  assert.equal(z.mode, 'chase');
});

test('walker sieges a barricade and takes thorns damage', () => {
  const z = zombie({ hp: 5 });
  const block = { x: 2, z: 0, w: 4, d: 0.5 };
  const bar = { id: 7, block, hp: 400, thorns: 100, owner: 99 };
  const { env, calls } = makeEnv({ live: [{ pos: [10, 0, 0] }], zs: [z], barricades: () => [bar] });
  stepZombie(z, env);
  assert.equal(z.mode, 'siege');
  assert.deepEqual(calls.barricade, [ZOMBIES.normal.damage]);
  assert.deepEqual(calls.kills, [1]);
  assert.ok(z.hp < 0);
});

test('barricade beyond the player is ignored', () => {
  const z = zombie();
  const block = { x: 30, z: 0, w: 4, d: 0.5 };
  const bar = { id: 7, block, hp: 400, thorns: 0, owner: 99 };
  const { env, calls } = makeEnv({ live: [{ pos: [1, 0, 0] }], zs: [z], barricades: () => [bar] });
  stepZombie(z, env);
  assert.deepEqual(calls.barricade, []);
  assert.equal(z.mode, 'attack');
});

test('bird climbs toward cruise altitude and dives when the timer runs out', () => {
  const z = zombie({ type: 'bird', y: 2, cruise: 9, timer: 0.1, mode: 'climb' });
  const { env } = makeEnv({ live: [{ pos: [10, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.ok(z.y > 2, 'gained altitude');
  assert.ok(z.x > 0, 'drifted toward the player');
  assert.equal(z.mode, 'climb');
  stepZombie(z, env);
  assert.equal(z.mode, 'dive');
});

test('bird dive hits a player at attack height and climbs again', () => {
  const cfg = ZOMBIES.bird;
  const z = zombie({ type: 'bird', y: cfg.diveAlt, cruise: 9, timer: 5, mode: 'dive' });
  const { env, calls } = makeEnv({ live: [{ pos: [0, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.deepEqual(calls.hurt, [cfg.damage]);
  assert.equal(z.mode, 'climb');
  assert.ok(z.timer >= cfg.climbMin && z.timer <= cfg.climbMax);
  assert.ok(z.cruise >= cfg.altMin && z.cruise <= cfg.altMax);
});

test('bird dive waits for the altitude before hitting', () => {
  const z = zombie({ type: 'bird', y: 5, cruise: 9, timer: 5, mode: 'dive' });
  const { env, calls } = makeEnv({ live: [{ pos: [0, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.deepEqual(calls.hurt, []);
  assert.equal(z.mode, 'dive');
});

test('charger approaches a distant player at flee speed', () => {
  const z = zombie({ type: 'horse', x: 0, y: 0 });
  const { env } = makeEnv({ live: [{ pos: [40, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.equal(z.mode, 'approach');
  assert.ok(z.x > 0);
});

test('charger flees, winds up, charges and lands one hit', () => {
  const z = zombie({ type: 'horse' });
  const { env, calls } = makeEnv({ live: [{ pos: [10, 0, 0] }], zs: [z] });
  stepZombie(z, env);                       // approach -> flee
  assert.equal(z.mode, 'flee');
  assert.ok(z.run >= 14 && z.run <= 21);

  z.x = z.fx + z.run;                       // ran far enough
  stepZombie(z, env);
  assert.equal(z.mode, 'windup');
  assert.ok(z.timer > 0);

  z.timer = -1;
  stepZombie(z, env);
  assert.equal(z.mode, 'charge');
  assert.equal(calls.hurt.length, 0);

  z.x = 9;                                  // inside hitRange
  stepZombie(z, env);
  assert.deepEqual(calls.hurt, [ZOMBIES.horse.damage]);
  assert.equal(z.mode, 'pause');

  z.timer = -1;
  stepZombie(z, env);
  assert.equal(z.mode, 'flee');
});

test('stunned zombies do not move or attack', () => {
  const z = zombie({ stunUntil: 200000 });
  const { env, calls } = makeEnv({ live: [{ pos: [1, 0, 0] }], zs: [z], now: 100000 });
  stepZombie(z, env);
  assert.equal(z.x, 0);
  assert.deepEqual(calls.hurt, []);
});

test('knockback velocity slides and decays', () => {
  const z = zombie({ px: 10, pz: 0 });
  const { env } = makeEnv({ live: [{ pos: [40, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.ok(z.x > 0.4, 'shoved along +x');
  assert.ok(z.px > 0 && z.px < 10, 'velocity decayed');
  z.px = 0.01; z.pz = 0; z.x = 0;
  stepZombie(z, env);
  assert.equal(z.px, 0);
  assert.equal(z.pz, 0);
});

test('zombies stay inside the arena', () => {
  const z = zombie({ x: 1000, z: -1000 });
  const { env } = makeEnv({ live: [{ pos: [0, 0, 0] }], zs: [z] });
  stepZombie(z, env);
  assert.ok(z.x <= 49.5);
  assert.ok(z.z >= -49.5);
});

test('unknown zombie types fall back to the normal config', () => {
  const z = zombie({ type: 'ghost' });
  const { env } = makeEnv({ live: [{ pos: [1, 0, 0] }], zs: [z] });
  assert.doesNotThrow(() => stepZombie(z, env));
  assert.equal(z.mode, 'attack');
});

test('a zombie without live players is left alone', () => {
  const z = zombie({ x: 3, z: 4 });
  const { env } = makeEnv({ live: [], zs: [z] });
  stepZombie(z, env);
  assert.equal(z.x, 3);
  assert.equal(z.z, 4);
});

test('crowding pushes zombies apart', () => {
  const live = [{ pos: [10, 0, 0] }];
  const solo = zombie({ id: 1 });
  stepZombie(solo, makeEnv({ live, zs: [solo] }).env);
  const a = zombie({ id: 1 });
  const b = zombie({ id: 2, x: 0.3 });
  const { env, calls } = makeEnv({ live, zs: [a, b] });
  stepZombie(a, env);
  assert.ok(a.x < solo.x, 'pushed back by the neighbour');
  assert.ok(calls.pushOut > 0);
});

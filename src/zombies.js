'use strict';

/* Zombie behaviour state machine.
   Each behaviour (walker, bird, charger) is a table of named states. A state
   function moves the zombie and returns the next state name. The mode is kept
   on z.mode because the client reads it from the snapshots (horse gallop and
   rear-up animation). All world access is injected through `env` by server.js. */

function num(v, d = 0) { return Number.isFinite(+v) ? +v : d; }

const clampArena = (env, v) => Math.max(-env.arena + 0.5, Math.min(env.arena - 0.5, v));

function flyAlt(cfg) {
  const a = num(cfg.altMin, 7), b = Math.max(a, num(cfg.altMax, 12));
  return a + Math.random() * (b - a);
}

/* ---------------- walkers ---------------- */

function walkerMove(z, env, c) {
  const { target, bd, reach } = c;
  if (bd > reach * 0.8 || Math.abs(target.pos[1] - z.y) > 1.8) {
    let gx = target.pos[0], gz = target.pos[2];
    const dy = target.pos[1] - env.PLAYER_EYE - z.y;   // feet level, not the camera
    const here = env.buildingAt(z);
    const there = env.shellAtPoint(target.pos[0], target.pos[1], target.pos[2]);
    // Once a climb is under way keep the same waypoint: y wanders across the
    // 1.2 threshold on the ramp itself, and re-deciding every tick makes the
    // walker shuffle back and forth under the player instead of climbing.
    let wp = null;
    if (z.nav) wp = env.rampGoal(z, z.nav.b, z.nav.up);
    else if (here && here === there) { if (Math.abs(dy) > 1.2) wp = env.rampGoal(z, here, dy > 0); }
    else if (here) wp = env.doorGoal(z, here, true);      // leave this one
    else if (there) wp = env.doorGoal(z, there, false);   // enter that one
    if (wp) { gx = wp.x; gz = wp.z; }
    env.walkStep(z, gx, gz, c.spd * c.cfg.speed * env.dt, 0.4 * c.cfg.scale);
  }
}

function settle(z, env, cfg) {
  // Crowding shove; skipped while on a ramp so a queue cannot push a walker
  // off the deck and stall the whole stairwell.
  if (!z.nav) for (const o of env.zs) {
    if (o === z) continue;
    const ox = z.x - o.x, oz = z.z - o.z, od = Math.hypot(ox, oz);
    if (od > 0 && od < 0.8) { z.x += ox / od * 0.04; z.z += oz / od * 0.04; }
  }
  env.pushOut(z, 0.4 * cfg.scale);
}

function nearestBarricade(z, env) {
  let blk = null, bdist = Infinity;
  for (const b of env.barricades()) {
    const d = Math.hypot(b.block.x - z.x, b.block.z - z.z) - Math.max(b.block.w, b.block.d) / 2;
    if (d < bdist) { bdist = d; blk = b; }
  }
  return { blk, bdist };
}

// Melee a barricade in the way, or the player behind it.
function walkerAct(z, env, c) {
  const { target, bd, reach, cfg } = c;
  const now = env.now;
  const { blk, bdist } = nearestBarricade(z, env);
  const hittingBarricade = blk && bdist < reach + 0.4 && bdist <= bd;
  if (hittingBarricade) {
    if (now - z.last > 1000 / env.bt) {
      z.last = now;
      env.damageBarricade(blk, cfg.damage || 8);
      // Spiked wire hurts the zombie that melees it (fixed value, not derived from guns).
      if (blk.thorns > 0) {
        z.hp -= blk.thorns;
        if (z.hp <= 0) env.killZombie(z, env.getPlayer(blk.owner), false);
      }
    }
    return 'siege';
  }
  if (bd < reach && Math.abs(target.pos[1] - z.y) < 1.8) {
    if (now - z.last > 1000 / env.bt) {
      z.last = now;
      env.hurt(target, cfg.damage, env.zombieLabel(z));
    }
    return 'attack';
  }
  return 'chase';
}

// Movement is the same while chasing, hitting a player or hitting a barricade:
// only the intent differs, and the mode lets the client show it.
const WALKER = {
  chase(z, env, c) { walkerMove(z, env, c); },
  attack(z, env, c) { walkerMove(z, env, c); },
  siege(z, env, c) { walkerMove(z, env, c); },
};

/* ---------------- birds ---------------- */

const BIRD = {
  climb(z, env, c) {
    const { cfg, dx, dz, bd } = c;
    const g = env.heightAt(z.x, z.z);
    const speed = (2.4 + Math.min(env.game.n, 12) * 0.12) * cfg.speed * env.bt;
    z.timer -= env.dt;
    z.y += (z.cruise - z.y) * Math.min(1, 2.2 * env.dt);
    if (bd > 2) {
      const sp = speed * 0.45 * env.dt;
      z.x += dx / bd * sp; z.z += dz / bd * sp;
    }
    z.y = Math.max(g + 0.9, z.y);
    z.x = clampArena(env, z.x);
    z.z = clampArena(env, z.z);
    return z.timer <= 0 ? 'dive' : 'climb';
  },
  dive(z, env, c) {
    const { cfg, target, dx, dz, reach } = c;
    const now = env.now;
    const g = env.heightAt(z.x, z.z);
    const speed = (2.4 + Math.min(env.game.n, 12) * 0.12) * cfg.speed * env.bt;
    const attackY = Math.max(g + 0.9, target.pos[1] + num(cfg.diveAlt, 1.4));
    const bd = Math.hypot(target.pos[0] - z.x, target.pos[2] - z.z);
    if (bd > reach * 0.6) {
      const sp = speed * 1.15 * env.dt;
      z.x += dx / bd * sp; z.z += dz / bd * sp;
    }
    z.y += (attackY - z.y) * Math.min(1, 3.5 * env.dt);
    let next = 'dive';
    if (bd < reach && Math.abs(z.y - attackY) < 1.4 && now - z.last > 1100 / env.bt) {
      z.last = now;
      env.hurt(target, cfg.damage, env.zombieLabel(z));
      next = 'climb';
      const lo = num(cfg.climbMin, 2), hi = Math.max(lo, num(cfg.climbMax, 6));
      z.timer = lo + Math.random() * (hi - lo);
      z.cruise = env.heightAt(z.x, z.z) + flyAlt(cfg);
    }
    z.y = Math.max(g + 0.9, z.y);
    z.x = clampArena(env, z.x);
    z.z = clampArena(env, z.z);
    return next;
  },
};

/* ---------------- chargers ---------------- */

function chargeMove(z, env, c, sign, mul) {
  const { dx, dz, dist, dist0 } = c;
  const step = c.spd * env.dt;
  const d = dist0 || dist;
  z.x += sign * dx / d * step * mul;
  z.z += sign * dz / d * step * mul;
}

const CHARGER = {
  approach(z, env, c) {
    if (c.dist > c.range) { chargeMove(z, env, c, 1, c.fleeMul); return 'approach'; }
    return startFlee(z, env, c);
  },
  flee(z, env, c) {
    chargeMove(z, env, c, -1, c.fleeMul);
    if (Math.hypot(z.x - z.fx, z.z - z.fz) >= z.run || z.timer <= 0) {
      z.timer = c.windup;
      return 'windup';
    }
    return 'flee';
  },
  windup(z, env, c) {
    if (z.timer <= 0) { z.timer = c.dur; return 'charge'; }
    return 'windup';
  },
  charge(z, env, c) {
    chargeMove(z, env, c, 1, c.chargeMul);
    const { target } = c;
    const nd = Math.hypot(target.pos[0] - z.x, target.pos[2] - z.z);
    if (nd < c.reach || z.timer <= 0) {
      if (nd < c.reach) env.hurt(target, c.cfg.damage, env.zombieLabel(z));
      z.timer = c.cool;
      return 'pause';
    }
    return 'charge';
  },
  pause(z, env, c) {
    if (z.timer <= 0) return startFlee(z, env, c);
    return 'pause';
  },
};

function startFlee(z, env, c) {
  z.run = c.flee + Math.random() * c.jitter;
  z.fx = z.x; z.fz = z.z;
  z.timer = z.run / Math.max(0.2, c.spd * c.fleeMul) + 1;
  return 'flee';
}

/* ---------------- driver ---------------- */

function stepZombie(z, env) {
  const now = env.now;
  const cfg = env.items.zombies[z.type] || env.items.zombies.normal;

  // Melee shove: slide with the stored push velocity, which decays with ~6.5/s.
  if (z.px || z.pz) {
    z.x += z.px * env.dt; z.z += z.pz * env.dt;
    const damp = Math.pow(0.0015, env.dt);
    z.px *= damp; z.pz *= damp;
    if (Math.abs(z.px) + Math.abs(z.pz) < 0.05) z.px = z.pz = 0;
    env.pushOut(z, 0.4 * cfg.scale);
  }

  // Stunned: no movement, no target, no attacks until the timer runs out.
  if (z.stunUntil > now) {
    z.x = clampArena(env, z.x);
    z.z = clampArena(env, z.z);
    return;
  }

  let target = null, bd = Infinity;
  for (const p of env.live) {
    const d = Math.hypot(p.pos[0] - z.x, p.pos[2] - z.z);
    if (d < bd) { bd = d; target = p; }
  }
  if (!target) return;

  const dx = target.pos[0] - z.x, dz = target.pos[2] - z.z;
  const reach = 0.6 + 0.5 * cfg.scale;
  const spd = (2.4 + Math.min(env.game.n, 12) * 0.12) * env.bt;
  const c = { cfg, target, dx, dz, bd, reach, spd, dist: bd };

  if (cfg.behavior === 'charge') {
    c.fleeMul = num(cfg.fleeSpeed, 1);
    c.chargeMul = num(cfg.chargeSpeed, 4.5);
    c.range = num(cfg.chargeRange, 30);
    c.windup = num(cfg.chargeDelay, 0.7);
    c.dur = num(cfg.chargeDuration, 2);
    c.cool = num(cfg.cooldown, 1.6);
    c.flee = num(cfg.fleeDistance, 14);
    c.jitter = num(cfg.fleeJitter, 7);
    c.reach = num(cfg.hitRange, 1.6);
    c.spd *= cfg.speed;
    c.dist0 = Math.hypot(dx, dz) || 1e-3;
    if (!CHARGER[z.mode]) { z.mode = 'approach'; z.timer = 0; z.run = 0; }
    z.timer -= env.dt;
    z.mode = CHARGER[z.mode](z, env, c);
    settle(z, env, cfg);
    z.x = clampArena(env, z.x);
    z.z = clampArena(env, z.z);
    z.y = env.walkGround(z.x, z.z, z.y);
  } else if (cfg.fly) {
    z.mode = BIRD[z.mode] ? BIRD[z.mode](z, env, c) : BIRD.climb(z, env, c);
  } else {
    const state = WALKER[z.mode] ? z.mode : 'chase';
    WALKER[state](z, env, c);
    settle(z, env, cfg);
    z.x = clampArena(env, z.x);
    z.z = clampArena(env, z.z);
    z.y = env.walkGround(z.x, z.z, z.y);
    z.mode = walkerAct(z, env, c);
  }

  z.r = Math.atan2(-dx, -dz);
}

module.exports = { stepZombie, flyAlt };

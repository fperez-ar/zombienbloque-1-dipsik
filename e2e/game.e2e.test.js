'use strict';
// Headless browser smoke test: the game and the editor must boot without
// console errors, and the server-driven game loop must move the player and
// the zombies.
//
//   npm run test:e2e      (needs `npx playwright install chromium` once)
//
// This file is kept out of `npm test` on purpose: it needs a browser and it
// takes seconds instead of milliseconds.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const { useDataDir, cleanup } = require('../test/helpers/data-dir');
const d = useDataDir();                     // before the server is required
const server = require('../src/server.js');

// Noise the browser prints regardless of the app (GPU sandbox in CI).
const IGNORE = [/Failed to load resource.*favicon/i, /WebGL.*(fallback|software|SwiftShader)/i, /GroupMarkerNotSet/i, /GPU stall/i];

let browser, base;
const problems = [];

function track(page) {
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (IGNORE.some(r => r.test(text))) return;
    problems.push(`console: ${text}`);
  });
}

test.before(async () => {
  const port = await server.start(0, '127.0.0.1');
  base = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox']
  });
});

test.after(async () => {
  await browser?.close();
  await server.stop();
  cleanup(d);
});

test('game boots, joins and renders the HUD', async () => {
  const page = await browser.newPage();
  track(page);
  await page.goto(base + '/?debug', { waitUntil: 'load' });

  await page.waitForFunction(() => document.querySelector('#play') && document.querySelector('#editor-link, a[href="/editor"]'));
  assert.equal(await page.isVisible('#menu'), true, 'menu is shown');
  assert.equal(await page.isVisible('#hud'), false, 'HUD hidden until joined');

  await page.fill('#name', 'Bot');
  await page.click('#play');

  await page.waitForFunction(() => window.__game?.joined === true, null, { timeout: 15000 });
  assert.equal(await page.isVisible('#hud'), true, 'HUD is visible after join');
  assert.equal(await page.isVisible('#menu'), false, 'menu is hidden after join');

  const state = await page.evaluate(() => ({
    map: window.__game.mapName,
    obstacles: window.__game.obstacles.length,
    hp: window.__game.me.hp,
    weapon: window.__game.me.cur
  }));
  assert.equal(state.map, 'Test arena');
  assert.ok(state.obstacles > 0, 'map blocks reached the client');
  assert.equal(state.hp, 100);
  assert.equal(state.weapon, 'pistol');

  await page.waitForFunction(() => /Wave|zombie|survive/i.test(document.querySelector('#wave')?.textContent || ''), null, { timeout: 20000 });
  assert.deepEqual(problems, [], 'no console errors during boot');
  await page.close();
});

test('player moves and zombies close in', async () => {
  const page = await browser.newPage();
  track(page);
  await page.goto(base + '/?debug', { waitUntil: 'load' });
  await page.fill('#name', 'Walker');
  await page.click('#play');
  await page.waitForFunction(() => window.__game?.joined === true, null, { timeout: 15000 });

  // the player must actually move while W is held
  const start = await page.evaluate(() => ({ ...window.__game.pos }));
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyW');
  const moved = await page.evaluate(([x, z]) => Math.hypot(window.__game.pos.x - x, window.__game.pos.z - z), [start.x, start.z]);
  assert.ok(moved > 0.3, `player moved (${moved.toFixed(2)} m)`);

  // force the first wave, then let the horde walk in
  server.game.state = 'intermission';
  server.game.timer = 0;
  await page.waitForFunction(() => window.__game.wave.n >= 1 && window.__game.wave.state === 'active', null, { timeout: 20000 });

  await page.waitForFunction(() => window.__game.zombies.size > 0, null, { timeout: 20000 });
  const gap = () => page.evaluate(() => {
    const g = window.__game, p = g.pos;
    let best = Infinity;
    for (const e of g.zombies.values()) {
      const m = e.mesh.position;
      best = Math.min(best, Math.hypot(m.x - p.x, m.z - p.z));
    }
    return { best, alive: g.zombies.size, hp: g.me.hp };
  });

  const before = await gap();
  await page.waitForTimeout(2000);
  const after = await gap();
  assert.ok(before.alive > 0, 'zombies spawned');
  assert.ok(after.best < before.best, `closest zombie approached (${before.best.toFixed(1)} -> ${after.best.toFixed(1)} m)`);
  assert.ok(after.hp > 0, 'player survived the walk-in');

  assert.deepEqual(problems, [], 'no console errors during play');
  await page.close();
});

test('editor loads a map without errors', async () => {
  const page = await browser.newPage();
  track(page);
  await page.goto(base + '/editor', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__S && window.__S.map && window.__S.map.blocks, null, { timeout: 15000 });
  await page.waitForFunction(() => /Loaded/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 15000 });

  const state = await page.evaluate(() => ({
    id: window.__S.id,
    name: window.__S.map.name,
    blocks: window.__S.map.blocks.length,
    size: window.__S.map.size,
    status: document.querySelector('#status').textContent.trim(),
    items: Object.keys(window.__S.items || {}).length
  }));
  assert.equal(state.name, 'Test arena');
  assert.ok(state.blocks > 0, 'map blocks loaded');
  assert.ok(state.size > 0);
  assert.match(state.status, /Loaded/);
  assert.ok(state.items > 0, 'item tables loaded into the editor');

  assert.deepEqual(problems, [], 'no console errors on the editor');
  await page.close();
});

test('city generator previews and applies blocks', async () => {
  const page = await browser.newPage();
  track(page);
  await page.goto(base + '/editor?debug', { waitUntil: 'load' });
  await page.waitForFunction(() => /Loaded/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 15000 });

  await page.click('#btn-city');
  await page.waitForFunction(() => window.__ed?.city.preview.length > 0, null, { timeout: 5000 });
  const preview = await page.evaluate(() => window.__ed.city.preview.length);

  // a parameter change regenerates the preview live
  await page.evaluate(() => {
    const i = document.querySelector('#city [data-cp="density"]');
    i.value = 0.2;
    i.dispatchEvent(new Event('input'));
  });
  await page.waitForFunction(() => window.__ed.city.params.density === 0.2, null, { timeout: 5000 });
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => window.__ed.city.stats.buildings >= 0), 'stats updated');

  const before = await page.evaluate(() => ({ blocks: window.__S.map.blocks.length, undo: window.__S.undo.length }));
  await page.click('#cityapply');
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => ({
    blocks: window.__S.map.blocks.length,
    undo: window.__S.undo.length,
    open: window.__ed.city.open,
    preview: window.__ed.city.preview.length
  }));
  assert.ok(preview > 0, 'preview blocks exist');
  assert.ok(after.blocks > before.blocks, 'city blocks were added');
  assert.equal(after.undo, before.undo + 1, 'one undo step');
  assert.equal(after.open, false, 'panel closes after apply');
  assert.equal(after.preview, 0, 'preview cleared');

  assert.deepEqual(problems, [], 'no console errors from the city panel');
  await page.close();
});

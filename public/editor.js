import { BUILDING_MODELS } from './buildings.js';

const $ = id => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
let W = 0, H = 0;
const DPR = Math.min(devicePixelRatio || 1, 2);

const S = {
  id: null, active: null,
  map: { name: 'Untitled', size: 150, blocks: [], playerSpawns: [], zombieSpawns: [], itemSpawns: [], origin: null },
  tool: 'select', sel: null, selKind: null,
  view: { x: 0, y: 0, k: 4 },
  drag: null, hover: null, space: false, dirty: false,
  undo: [], redo: [], items: null
};

window.__S = S;
const KIND_FILL = { building: null, wall: '#59616d', road: '#3d434d', water: '#26506b' };
const OBST = ['#8d6e63', '#78909c', '#a1887f', '#607d8b', '#7e8f6a'];
const PALETTE = [...OBST, '#6b7280', '#3d434d', '#26506b', '#c2a83e', '#8e44ad', '#e0e6ef', '#20242c'];
const colorOf = b => b.color || (b.kind === 'building' ? OBST[(b.c || 0) % OBST.length] : (KIND_FILL[b.kind] || '#444'));
const SNAP = 1;

/* ---------- utils ---------- */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const snap = v => Math.round(v / SNAP) * SNAP;
const r2 = v => Math.round(v * 100) / 100;
function hideToast() {
  const t = $('toast');
  clearTimeout(toast._t);
  t.style.opacity = 0; t.dataset.live = '0';
  $('toastcancel').hidden = true;
  toast._cancel = null;
}
/* opts.onCancel renders a Cancel button in the toast; ms <= 0 keeps it up until hidden */
function toast(msg, ms = 2200, opts = {}) {
  const t = $('toast'), b = $('toastcancel');
  $('toastmsg').textContent = msg;
  t.style.opacity = 1;
  clearTimeout(toast._t);
  toast._cancel = opts.onCancel || null;
  t.dataset.live = opts.onCancel ? '1' : '0';
  b.hidden = !opts.onCancel;
  if (opts.onCancel) {
    b.textContent = opts.cancelLabel || 'Cancel';
    b.onclick = () => { const f = toast._cancel; hideToast(); if (f) f(); };
  }
  if (ms > 0) toast._t = setTimeout(hideToast, ms);
}
function say(msg) { $('status').textContent = msg; }
const abortErr = () => new DOMException('Aborted', 'AbortError');
function sleep(ms, signal) {
  return new Promise((res, rej) => {
    if (signal?.aborted) return rej(abortErr());
    const onAbort = () => { clearTimeout(id); rej(abortErr()); };
    const id = setTimeout(() => { signal?.removeEventListener('abort', onAbort); res(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
async function api(url, opts) {
  const r = await fetch(url, opts);
  const txt = await r.text();
  let data; try { data = JSON.parse(txt); } catch { data = txt; }
  if (!r.ok) {
    const e = new Error((data && data.error) || r.statusText);
    e.status = r.status;
    e.retryable = r.status === 429 || r.status >= 500;
    throw e;
  }
  return data;
}
/* retry transient failures (5xx/429/network) with exponential backoff + jitter */
const OSM_RETRY = { tries: 6, baseMs: 1000, maxMs: 20000 };
async function apiWithBackoff(url, opts = {}, { signal, tries = OSM_RETRY.tries, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api(url, { ...opts, signal });
    } catch (e) {
      if (e.name === 'AbortError' || signal?.aborted) throw abortErr();
      const retryable = e.retryable ?? (e.status === undefined);
      if (!retryable || attempt + 1 >= tries) throw e;
      const wait = Math.min(OSM_RETRY.maxMs, OSM_RETRY.baseMs * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      if (onRetry) onRetry(attempt + 1, tries, wait, e);
      await sleep(wait, signal);
    }
  }
}
const slug = s => String(s || 'map').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'map';
const data = () => ({
  name: S.map.name, size: S.map.size, origin: S.map.origin, blocks: S.map.blocks,
  playerSpawns: S.map.playerSpawns, zombieSpawns: S.map.zombieSpawns, itemSpawns: S.map.itemSpawns,
  ...(S.map.terrain ? { terrain: S.map.terrain } : {}),
  ...(S.map.drops ? { drops: S.map.drops } : {}), ...(S.map.waves ? { waves: S.map.waves } : {})
});

function snapshot() {
  S.undo.push(JSON.stringify(data()));
  if (S.undo.length > 80) S.undo.shift();
  S.redo.length = 0;
  markDirty();
}
function markDirty() { S.dirty = true; document.title = '* Block Zombies map editor'; }
function restore(json) {
  const d = JSON.parse(json);
  Object.assign(S.map, { name: d.name, size: d.size, blocks: d.blocks, playerSpawns: d.playerSpawns, zombieSpawns: d.zombieSpawns, itemSpawns: d.itemSpawns, origin: d.origin });
  $('mname').value = S.map.name; $('msize').value = S.map.size;
  S.sel = null; S.selKind = null;
  renderInsp();
}

/* ---------- view ---------- */
function resize() {
  W = innerWidth; H = innerHeight;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
}
const s2w = (sx, sy) => [(sx - S.view.x) / S.view.k, (sy - S.view.y) / S.view.k];
const w2s = (wx, wz) => [S.view.x + wx * S.view.k, S.view.y + wz * S.view.k];
const DEG = Math.PI / 180;
const rot2 = (x, z, deg) => { const a = (deg || 0) * DEG, c = Math.cos(a), s = Math.sin(a); return [x * c - z * s, x * s + z * c]; };
const unrot2 = (x, z, deg) => { const a = (deg || 0) * DEG, c = Math.cos(a), s = Math.sin(a); return [x * c + z * s, -x * s + z * c]; };
function blockCorners(b) {
  const hw = b.w / 2, hd = b.d / 2;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([x, z]) => {
    const [dx, dz] = rot2(x, z, b.rot || 0);
    return [b.x + dx, b.z + dz];
  });
}
function blockExtents(b) {
  const cs = blockCorners(b);
  const xs = cs.map(c => c[0]), zs = cs.map(c => c[1]);
  return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
}
function rotHandle(b) {
  const off = b.d / 2 + 26 / S.view.k;
  const [dx, dz] = rot2(0, -off, b.rot || 0);
  return [b.x + dx, b.z + dz];
}
function fitView() {
  S.view.k = Math.min(W, H) / (S.map.size * 1.15);
  S.view.x = W / 2; S.view.y = H / 2;
}

/* ---------- drawing ---------- */
function draw() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = '#0f131a'; ctx.fillRect(0, 0, W, H);
  const k = S.view.k, half = S.map.size / 2;
  const [wx0, wz0] = s2w(0, 0), [wx1, wz1] = s2w(W, H);

  // grid
  const step = k > 26 ? 1 : k > 9 ? 5 : 10;
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#18202c';
  ctx.beginPath();
  for (let x = Math.floor(wx0 / step) * step; x <= wx1; x += step) { const sx = w2s(x, 0)[0]; ctx.moveTo(sx, 0); ctx.lineTo(sx, H); }
  for (let z = Math.floor(wz0 / step) * step; z <= wz1; z += step) { const sy = w2s(0, z)[1]; ctx.moveTo(0, sy); ctx.lineTo(W, sy); }
  ctx.stroke();

  // map bounds
  const [bx, by] = w2s(-half, -half), [bx2, by2] = w2s(half, half);
  ctx.save();
  ctx.beginPath(); ctx.rect(bx, by, bx2 - bx, by2 - by); ctx.clip();
  ctx.fillStyle = '#101a15'; ctx.fillRect(bx, by, bx2 - bx, by2 - by);
  ctx.strokeStyle = '#18221c'; ctx.strokeRect(bx, by, bx2 - bx, by2 - by);
  ctx.restore();
  ctx.strokeStyle = '#3c5a45'; ctx.lineWidth = 2;
  ctx.strokeRect(bx, by, bx2 - bx, by2 - by);

  // blocks: roads/water first
  const blocks = S.map.blocks;
  for (let pass = 0; pass < 2; pass++) {
    for (const b of blocks) {
      const nonSolid = b.solid === false;
      if ((pass === 0) !== nonSolid) continue;
      const [ex0, ex1, ez0, ez1] = blockExtents(b);
      if (ex1 < wx0 || ex0 > wx1 || ez1 < wz0 || ez0 > wz1) continue;
      const [csx, csy] = w2s(b.x, b.z);
      const w = Math.max(1, b.w * k), d = Math.max(1, b.d * k);
      ctx.save();
      ctx.translate(csx, csy);
      ctx.rotate((b.rot || 0) * DEG);
      ctx.fillStyle = colorOf(b);
      ctx.fillRect(-w / 2, -d / 2, w, d);
      if (b.kind === 'building' && k > 3) {
        ctx.fillStyle = 'rgba(0,0,0,.18)';
        const s = Math.min(6, d * .3);
        ctx.fillRect(-w / 2, d / 2 - s, w, s);
      }
      ctx.restore();
    }
  }

  // spawns
  const r = clamp(k * .55, 5, 11);
  const spawns = [
    [S.map.itemSpawns, 'item'], [S.map.zombieSpawns, 'zombie'], [S.map.playerSpawns, 'player']
  ];
  const colors = { item: '#ffd166', zombie: '#e5384f', player: '#3ddc84' };
  for (const [arr, kind] of spawns) {
    for (const s of arr) {
      const [sx, sy] = w2s(s.x, s.z);
      if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
      ctx.beginPath();
      if (kind === 'zombie') { ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r, sy); ctx.lineTo(sx, sy + r); ctx.lineTo(sx - r, sy); ctx.closePath(); }
      else ctx.arc(sx, sy, r, 0, 6.2832);
      ctx.fillStyle = kind === 'item' && s.item && S.items?.pickups?.[s.item] ? S.items.pickups[s.item].color : colors[kind];
      ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.stroke();
      if (k > 6) {
        ctx.fillStyle = '#000'; ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(kind === 'player' ? 'P' : kind === 'zombie' ? 'Z' : 'I', sx, sy + .5);
      }
      if (S.sel === s) { ctx.beginPath(); ctx.arc(sx, sy, r + 4, 0, 6.2832); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
    }
  }

  // selection
  if (S.sel && S.selKind === 'block' && blocks.includes(S.sel)) {
    const b = S.sel;
    const corners = blockCorners(b);
    ctx.strokeStyle = '#7fd0ff'; ctx.lineWidth = 2;
    ctx.beginPath();
    corners.forEach(([hx, hz], i) => { const [x, y] = w2s(hx, hz); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.closePath(); ctx.stroke();
    if (S.tool === 'select') {
      ctx.fillStyle = '#7fd0ff';
      for (const [hx, hz] of corners) { const [x, y] = w2s(hx, hz); ctx.fillRect(x - 4, y - 4, 8, 8); }
      const [rx, rz] = rotHandle(b), [x, y] = w2s(rx, rz);
      const [tx, tz] = rot2(0, -b.d / 2, b.rot || 0), [mx, my] = w2s(b.x + tx, b.z + tz);
      ctx.strokeStyle = 'rgba(127,208,255,.6)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(x, y); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 5.5, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#0f131a'; ctx.beginPath(); ctx.arc(x, y, 2, 0, 6.2832); ctx.fill();
    }
  }

  // create preview
  if (S.drag && S.drag.mode === 'create') {
    const d = S.drag, x = Math.min(d.x0, d.x1), z = Math.min(d.z0, d.z1);
    const [sx, sy] = w2s(x, z);
    ctx.fillStyle = 'rgba(127,208,255,.28)';
    ctx.fillRect(sx, sy, Math.abs(d.x1 - d.x0) * k, Math.abs(d.z1 - d.z0) * k);
    ctx.strokeStyle = '#7fd0ff'; ctx.strokeRect(sx, sy, Math.abs(d.x1 - d.x0) * k, Math.abs(d.z1 - d.z0) * k);
  }
  if (S.tool === 'block' && !S.drag && S.hover) {
    const [sx, sy] = w2s(snap(S.hover[0]), snap(S.hover[1]));
    ctx.strokeStyle = 'rgba(127,208,255,.5)'; ctx.strokeRect(sx, sy, 10 * k, 10 * k);
  }

  // axis labels
  ctx.fillStyle = '#4d5c72'; ctx.font = '11px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(`N ↑   ${S.map.size} m   zoom ${k.toFixed(1)} px/m`, 110, 56);
}
function handles(b) { return blockCorners(b); }
function handleAt(sx, sy, b) {
  const [rx, rz] = rotHandle(b), [x, y] = w2s(rx, rz);
  if (Math.hypot(sx - x, sy - y) < 9) return { rot: true };
  for (const [hx, hz] of handles(b)) {
    const [px, py] = w2s(hx, hz);
    if (Math.abs(sx - px) < 8 && Math.abs(sy - py) < 8) return { h: [hx, hz] };
  }
  return null;
}

/* ---------- hit test ---------- */
function hitTest(wx, wz, sx, sy) {
  const rr = 14 / S.view.k;
  for (const [arr, kind] of [[S.map.itemSpawns, 'item'], [S.map.zombieSpawns, 'zombie'], [S.map.playerSpawns, 'player']]) {
    for (let i = arr.length - 1; i >= 0; i--) {
      const s = arr[i];
      if (Math.hypot(s.x - wx, s.z - wz) < rr) return { kind, obj: s, arr, index: i };
    }
  }
  // handles first
  if (S.sel && S.selKind === 'block') {
    const h = handleAt(sx, sy, S.sel);
    if (h) return { kind: 'handle', h, obj: S.sel };
  }
  for (let i = S.map.blocks.length - 1; i >= 0; i--) {
    const b = S.map.blocks[i];
    const [lx, lz] = unrot2(wx - b.x, wz - b.z, b.rot || 0);
    if (Math.abs(lx) <= b.w / 2 && Math.abs(lz) <= b.d / 2) return { kind: 'block', obj: b, index: i };
  }
  return null;
}

/* ---------- interaction ---------- */
let pan = null;
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('pointerdown', e => {
  try { cv.setPointerCapture(e.pointerId); } catch {}
  const [wx, wz] = s2w(e.offsetX, e.offsetY);
  if (e.button === 1 || e.button === 2 || S.space) { pan = { sx: e.offsetX, sy: e.offsetY, vx: S.view.x, vy: S.view.y }; return; }
  if (e.button !== 0) return;
  const hit = hitTest(wx, wz, e.offsetX, e.offsetY);

  if (S.tool === 'erase') {
    if (!hit) return;
    snapshot();
    if (hit.kind === 'block') S.map.blocks.splice(hit.index, 1);
    else hit.arr.splice(hit.index, 1);
    if (S.sel === hit.obj) { S.sel = null; S.selKind = null; }
    renderInsp();
    return;
  }
  if (S.tool === 'player' || S.tool === 'zombie' || S.tool === 'item') {
    snapshot();
    const p = { x: snap(wx), z: snap(wz) };
    if (S.tool === 'item') { p.item = defaultItem(); p.respawn = 20; }
    const arr = S.tool === 'player' ? S.map.playerSpawns : S.tool === 'zombie' ? S.map.zombieSpawns : S.map.itemSpawns;
    arr.push(p);
    S.sel = p; S.selKind = S.tool;
    renderInsp();
    return;
  }
  if (S.tool === 'block') {
    S.drag = { mode: 'create', x0: snap(wx), z0: snap(wz), x1: snap(wx), z1: snap(wz) };
    return;
  }

  // select tool
  if (hit && hit.kind === 'handle') {
    snapshot();
    const o = hit.obj;
    if (hit.h.rot) { S.drag = { mode: 'rotate', obj: o, orig: { ...o } }; return; }
    const [lx, lz] = unrot2(hit.h.h[0] - o.x, hit.h.h[1] - o.z, o.rot || 0);
    S.drag = { mode: 'resize', obj: o, sign: [lx >= 0 ? 1 : -1, lz >= 0 ? 1 : -1], orig: { ...o } };
    return;
  }
  if (hit) {
    S.sel = hit.obj; S.selKind = hit.kind;
    if (hit.kind === 'block' || hit.kind === 'player' || hit.kind === 'zombie' || hit.kind === 'item') {
      snapshot();
      S.drag = { mode: 'move', kind: hit.kind, obj: hit.obj, sx: wx, sz: wz, orig: { x: hit.obj.x, z: hit.obj.z } };
    }
    renderInsp();
    return;
  }
  S.sel = null; S.selKind = null; renderInsp();
});

cv.addEventListener('pointermove', e => {
  const [wx, wz] = s2w(e.offsetX, e.offsetY);
  S.hover = [wx, wz];
  if (pan) {
    S.view.x = pan.vx + (e.offsetX - pan.sx);
    S.view.y = pan.vy + (e.offsetY - pan.sy);
    return;
  }
  const d = S.drag;
  if (!d) {
    cv.style.cursor = S.tool === 'select' ? (hitTest(wx, wz, e.offsetX, e.offsetY) ? 'move' : 'default') : S.tool === 'erase' ? 'not-allowed' : 'crosshair';
    return;
  }
  if (d.mode === 'create') { d.x1 = snap(wx); d.z1 = snap(wz); }
  else if (d.mode === 'move') {
    const free = e.altKey;
    const dx = (free ? wx - d.sx : snap(wx - d.sx)), dz = (free ? wz - d.sz : snap(wz - d.sz));
    d.obj.x = r2(d.orig.x + dx); d.obj.z = r2(d.orig.z + dz);
    S.map.size = Math.max(20, S.map.size);
    renderInsp(true);
  } else if (d.mode === 'resize') {
    const o = d.orig, ang = o.rot || 0, hw = o.w / 2, hd = o.d / 2;
    const ax = -d.sign[0] * hw, az = -d.sign[1] * hd;
    const px = e.altKey ? wx : snap(wx), pz = e.altKey ? wz : snap(wz);
    const [bx2, bz2] = unrot2(px - o.x, pz - o.z, ang);
    const cx = (ax + bx2) / 2, cz = (az + bz2) / 2;
    o.w = Math.max(1, r2(Math.abs(bx2 - ax)));
    o.d = Math.max(1, r2(Math.abs(bz2 - az)));
    const [dcx, dcz] = rot2(cx, cz, ang);
    o.x = r2(d.orig.x + dcx); o.z = r2(d.orig.z + dcz);
    renderInsp(true);
  } else if (d.mode === 'rotate') {
    const b = d.obj;
    let deg = Math.atan2(wz - b.z, wx - b.x) / DEG + 90;
    if (!e.altKey) deg = Math.round(deg / 5) * 5;
    b.rot = r2(((deg % 360) + 360) % 360);
    renderInsp(true);
  }
  clampInsideMap(S.sel);
});

cv.addEventListener('pointerup', e => {
  if (pan) { pan = null; return; }
  const d = S.drag; S.drag = null;
  if (!d) return;
  if (d.mode === 'create') {
    const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), z0 = Math.min(d.z0, d.z1), z1 = Math.max(d.z0, d.z1);
    if (x1 - x0 < .5 || z1 - z0 < .5) return;
    snapshot();
    const b = { x: r2((x0 + x1) / 2), z: r2((z0 + z1) / 2), w: r2(x1 - x0), d: r2(z1 - z0), h: 8, kind: 'building', c: 0, solid: true };
    clampInsideMap(b);
    S.map.blocks.push(b);
    S.sel = b; S.selKind = 'block'; S.tool = 'select';
    syncTools();
    renderInsp();
  } else {
    clampInsideMap(d.obj);
    renderInsp();
  }
});
cv.addEventListener('wheel', e => {
  e.preventDefault();
  const k = clamp(S.view.k * (e.deltaY < 0 ? 1.14 : 1 / 1.14), .4, 120);
  const wx = (e.offsetX - S.view.x) / S.view.k, wz = (e.offsetY - S.view.y) / S.view.k;
  S.view.k = k; S.view.x = e.offsetX - wx * k; S.view.y = e.offsetY - wz * k;
}, { passive: false });

function clampInsideMap(o) {
  if (!o) return;
  const h = S.map.size / 2;
  if (o.w) {
    const a = (o.rot || 0) * DEG;
    const ex = Math.abs(o.w / 2 * Math.cos(a)) + Math.abs(o.d / 2 * Math.sin(a));
    const ez = Math.abs(o.w / 2 * Math.sin(a)) + Math.abs(o.d / 2 * Math.cos(a));
    o.x = clamp(o.x, -h + ex, h - ex); o.z = clamp(o.z, -h + ez, h - ez);
  }
  else { o.x = clamp(o.x, -h, h); o.z = clamp(o.z, -h, h); }
}

addEventListener('keydown', e => {
  if (/input|textarea|select/i.test(e.target.tagName)) return;
  if (e.code === 'Space') { S.space = true; cv.style.cursor = 'grab'; e.preventDefault(); }
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); save(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'c') { if (copySel()) e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'v') { if (pasteClip()) e.preventDefault(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); delSel(); return; }
  if (e.ctrlKey || e.metaKey) return;
  const map = { v: 'select', b: 'block', p: 'player', z: 'zombie', i: 'item', x: 'erase' };
  if (map[k]) { S.tool = map[k]; syncTools(); }
  if (k === 'escape') { S.sel = null; S.selKind = null; renderInsp(); }
  if (k === 'r' && S.sel && S.selKind === 'block') {
    e.preventDefault(); snapshot();
    const step = e.shiftKey ? 90 : 15;
    S.sel.rot = r2((((S.sel.rot || 0) + step) % 360 + 360) % 360);
    renderInsp(); 
  }
});
addEventListener('keyup', e => { if (e.code === 'Space') { S.space = false; } });
addEventListener('resize', () => { resize(); draw(); });

function syncTools() { for (const b of document.querySelectorAll('.tool')) b.classList.toggle('on', b.dataset.tool === S.tool); }
for (const b of document.querySelectorAll('.tool')) b.addEventListener('click', () => { S.tool = b.dataset.tool; syncTools(); });

/* ---------- undo / delete ---------- */
function undo() { if (!S.undo.length) return toast('Nothing to undo'); S.redo.push(JSON.stringify(data())); restore(S.undo.pop()); }
function redo() { if (!S.redo.length) return toast('Nothing to redo'); S.undo.push(JSON.stringify(data())); restore(S.redo.pop()); }
function delSel() {
  if (!S.sel) return;
  snapshot();
  if (S.selKind === 'block') { const i = S.map.blocks.indexOf(S.sel); if (i >= 0) S.map.blocks.splice(i, 1); }
  else if (S.selKind === 'player') S.map.playerSpawns.splice(S.map.playerSpawns.indexOf(S.sel), 1);
  else if (S.selKind === 'zombie') S.map.zombieSpawns.splice(S.map.zombieSpawns.indexOf(S.sel), 1);
  else if (S.selKind === 'item') S.map.itemSpawns.splice(S.map.itemSpawns.indexOf(S.sel), 1);
  S.sel = null; S.selKind = null; renderInsp();
}
const KB = { block: 'blocks', player: 'playerSpawns', zombie: 'zombieSpawns', item: 'itemSpawns' };
let clip = null;
function copySel() {
  if (!S.sel) return false;
  clip = { kind: S.selKind, obj: JSON.parse(JSON.stringify(S.sel)), n: 0 };
  toast(`Copied ${S.selKind}`);
  return true;
}
function pasteClip() {
  if (!clip) return false;
  snapshot();
  const o = JSON.parse(JSON.stringify(clip.obj));
  const off = 3 * (++clip.n);
  o.x = r2((o.x || 0) + off); o.z = r2((o.z || 0) + off);
  if (o.w) clampInsideMap(o);
  S.map[KB[clip.kind]].push(o);
  S.sel = o; S.selKind = clip.kind;
  renderInsp();
  return true;
}
function defaultItem() {
  const keys = Object.keys(S.items?.pickups || {});
  return keys.includes('medkit') ? 'medkit' : keys[0] || 'medkit';
}

/* ---------- inspector ---------- */
const insp = $('insp');
insp.addEventListener('input', e => {
  const n = e.target.dataset.k, o = S.sel;
  if (!n || !o) return;
  if (e.target.type === 'checkbox') o[n] = e.target.checked;
  else if (e.target.type === 'number') o[n] = clamp(+e.target.value || 0, n === 'w' || n === 'd' ? .2 : -1e4, 1e4);
  else o[n] = e.target.value;
  if (n === 'rot') o.rot = r2((((+e.target.value || 0) % 360) + 360) % 360);
  if (n === 'model') { if (e.target.value) o.model = e.target.value; else delete o.model; markDirty(); return; }
  if (n === 'kind') {
    if (e.target.value !== 'building') {
      o.h = e.target.value === 'road' || e.target.value === 'water' ? .06 : 3;
      o.solid = !(e.target.value === 'road' || e.target.value === 'water');
      delete o.model;
    }
    markDirty(); renderInsp(true); return;
  }
  if (n === 'size') { S.map.size = clamp(+e.target.value || 150, 20, 2000); }
  markDirty();
});
insp.addEventListener('click', e => {
  const a = e.target.dataset.act;
  if (a === 'del') delSel();
  if (a === 'dup' && S.selKind === 'block') {
    snapshot();
    const b = { ...S.sel, x: S.sel.x + 3, z: S.sel.z + 3 };
    S.map.blocks.push(b); S.sel = b;
    renderInsp();
  }
  if (a === 'focus') { document.querySelector(`[data-k="${e.target.dataset.k}"]`)?.focus(); }
  if (a === 'color') {
    snapshot();
    S.sel.color = e.target.dataset.c;
    markDirty(); renderInsp();
  }
  if (a === 'color-auto') {
    snapshot();
    delete S.sel.color;
    markDirty(); renderInsp();
  }
});
function row(label, key, val, type = 'number', step = 1) {
  return `<div class="row"><label>${label}</label><input data-k="${key}" type="${type}" ${type === 'number' ? `step="${step}"` : ''} value="${val ?? ''}"></div>`;
}
function renderInsp(light) {
  if (!S.sel) { insp.style.display = 'none'; insp.innerHTML = ''; return; }
  insp.style.display = 'block';
  const o = S.sel;
  let h = '';
  if (S.selKind === 'block') {
    h = `<h3>Block</h3>
      <div class="row"><label>kind</label><select data-k="kind">${['building', 'wall', 'road', 'water'].map(k => `<option ${o.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
      ${o.kind === 'building' ? `<div class="row"><label>model</label><select data-k="model"><option value="">Block (default)</option>${BUILDING_MODELS.map(m => `<option value="${m.id}" ${o.model === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select></div>` : ''}
      ${row('x', 'x', r2(o.x), 'number', .5)}${row('z', 'z', r2(o.z), 'number', .5)}
      ${row('width', 'w', r2(o.w), 'number', .5)}${row('depth', 'd', r2(o.d), 'number', .5)}
      ${row('height', 'h', r2(o.h), 'number', .5)}
      ${row('rotation °', 'rot', r2(o.rot || 0), 'number', 5)}
      <div class="row"><label>solid</label><input data-k="solid" type="checkbox" ${o.solid !== false ? 'checked' : ''} style="flex:0"></div>
      <div class="row"><label>color</label><input data-k="color" type="color" value="${colorOf(o)}" style="flex:1;padding:2px;height:26px"><button data-act="color-auto" title="Reset to automatic color">auto</button></div>
      <div class="swatches">${PALETTE.map(c => `<button data-act="color" data-c="${c}" style="background:${c}" class="${(o.color || '').toLowerCase() === c ? 'on' : ''}" title="${c}"></button>`).join('')}</div>
      <div class="row" style="gap:8px;margin-top:10px"><button data-act="dup" style="flex:1">Duplicate</button><button data-act="del" class="danger" style="flex:1">Delete</button></div>
      <div class="hintline">kind → height auto-set. Buildings can render a 3D model (scaled to w × h × d). Road/water are non-solid. Drag the circle handle or press R to rotate (Alt = free angle, Shift+R = 90°).</div>`;
  } else if (S.selKind === 'player') {
    h = `<h3>Player spawn</h3>${row('x', 'x', r2(o.x), 'number', .5)}${row('z', 'z', r2(o.z), 'number', .5)}
      <div class="row" style="margin-top:10px"><button data-act="del" class="danger" style="flex:1">Delete</button></div>`;
  } else if (S.selKind === 'zombie') {
    h = `<h3>Zombie spawn</h3>${row('x', 'x', r2(o.x), 'number', .5)}${row('z', 'z', r2(o.z), 'number', .5)}
      <div class="hintline">Zombies spawn at a random point from this list.</div>
      <div class="row" style="margin-top:10px"><button data-act="del" class="danger" style="flex:1">Delete</button></div>`;
  } else if (S.selKind === 'item') {
    const keys = keysOfPickups();
    h = `<h3>Item spawn</h3>
      <div class="row"><label>item</label><select data-k="item">${keys.map(k => `<option value="${k}" ${o.item === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
      ${row('x', 'x', r2(o.x), 'number', .5)}${row('z', 'z', r2(o.z), 'number', .5)}
      ${row('respawn s', 'respawn', o.respawn ?? 20, 'number', 5)}
      <div class="row" style="margin-top:10px"><button data-act="del" class="danger" style="flex:1">Delete</button></div>`;
  }
  insp.innerHTML = h;
  if (!light) insp.querySelector('input,select')?.blur();
}
const keysOfPickups = () => Object.keys(S.items?.pickups || {});

/* ---------- modal ---------- */
const modal = $('modal');
function openModal(title, body, foot) {
  $('pbody').onclick = null;
  $('ptitle').textContent = title;
  $('pbody').innerHTML = body || '';
  $('pfoot').innerHTML = foot || '';
  modal.classList.add('open');
}
function closeModal() { modal.classList.remove('open'); if (imp.raf) { cancelAnimationFrame(imp.raf); imp.raf = 0; } }
$('pclose').onclick = closeModal;
modal.addEventListener('click', e => { if (e.target.dataset.close !== undefined || e.target === modal) closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && modal.classList.contains('open')) closeModal(); });

/* ---------- save / load ---------- */
$('mname').addEventListener('input', e => { S.map.name = e.target.value; markDirty(); });
$('msize').addEventListener('change', e => { S.map.size = clamp(+e.target.value || 150, 20, 2000); markDirty(); fitView(); });
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
$('btn-play').onclick = () => location.href = '/';
$('btn-save').onclick = () => save();

async function save() {
  const id = S.id || slug(S.map.name);
  try {
    say('Saving…');
    const res = await api('/api/maps/' + encodeURIComponent(id), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data())
    });
    S.id = id; S.dirty = false; document.title = 'Block Zombies map editor';
    say(`Saved "${res.map.name}" → maps/${id}.json`);
  } catch (e) { say('Save failed: ' + e.message); toast('Save failed: ' + e.message); }
}

async function loadMapId(id) {
  const m = await api('/api/maps/' + encodeURIComponent(id));
  S.id = id;
  Object.assign(S.map, {
    name: m.name, size: m.size, origin: m.origin || null,
    blocks: m.blocks || [], playerSpawns: m.playerSpawns || [], zombieSpawns: m.zombieSpawns || [], itemSpawns: m.itemSpawns || []
  });
  S.sel = null; S.selKind = null; S.dirty = false; S.undo = []; S.redo = [];
  $('mname').value = S.map.name; $('msize').value = S.map.size;
  document.title = 'Block Zombies map editor';
  fitView(); renderInsp();
  say(`Loaded ${id}`);
}

/* ---------- maps modal ---------- */
$('btn-maps').onclick = openMaps;
async function openMaps() {
  const list = await api('/api/maps').catch(e => ({ maps: [], error: e.message }));
  const rows = (list.maps || []).map(m => `<tr class="${m.id === S.id ? 'sel' : ''}">
      <td>${m.name}${m.broken ? ' (broken)' : ''}</td>
      <td style="opacity:.6">${m.id}</td><td style="opacity:.6">${m.size ?? ''}m · ${m.blocks ?? ''} blocks</td>
      <td style="white-space:nowrap">${m.id === list.active ? '<span class="active">ACTIVE</span> ' : ''}
        <button data-load="${m.id}">Load</button>
        ${m.id !== list.active ? `<button data-activate="${m.id}">Set active</button>` : ''}
        <button data-del="${m.id}" class="danger">Del</button></td></tr>`).join('');
  openModal('Maps', `<table class="maps">${rows || '<tr><td>No maps yet</td></tr>'}</table>
    <div class="row" style="margin-top:14px"><input id="newmapname" placeholder="New map name"><input id="newmapsize" type="number" value="150" style="width:90px"><button id="newmapbtn">Create</button></div>
    <div class="hintline">Active map is what the game loads. Use Import OSM to build one from real streets.</div>`,
    `<span class="spacer">${list.error || ''}</span><button data-close>Close</button>`);
  const body = $('pbody');
  body.onclick = async e => {
    const t = e.target;
    if (t.dataset.load) { await loadMapId(t.dataset.load); closeModal(); }
    if (t.dataset.activate) { await api('/api/active', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: t.dataset.activate }) }); S.active = t.dataset.activate; toast('Active map set'); openMaps(); }
    if (t.dataset.del && confirm(`Delete map "${t.dataset.del}"?`)) { await api('/api/maps/' + t.dataset.del, { method: 'DELETE' }); if (t.dataset.del === S.id) { S.id = null; } openMaps(); }
    if (t.id === 'newmapbtn') {
      const name = $('newmapname').value.trim() || 'Untitled';
      const size = clamp(+$('newmapsize').value || 150, 20, 2000);
      const id = slug(name);
      await api('/api/maps/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, size, blocks: [], playerSpawns: [{ x: 0, z: 0 }], zombieSpawns: [], itemSpawns: [] }) });
      await loadMapId(id); closeModal();
    }
  };
}

/* ---------- items & drops editor ---------- */
$('btn-items').onclick = openItems;
async function openItems() {
  try { S.items = await api('/api/items'); } catch (e) { return toast('Cannot load items: ' + e.message); }
  const IT = JSON.parse(JSON.stringify(S.items));
  const body = $('pbody');
  openModal('Items & drops (items.json)', '<div id="itroot"></div>',
    `<span class="spacer" id="itstatus"></span><button data-close>Cancel</button><button id="itsave" class="primary">Save items.json</button>`);
  const root = $('itroot');
  root.className = 'items';
  body.onclick = null;

  function sec(title, obj, addFn, delFn) {
    const s = document.createElement('section');
    s.innerHTML = `<h4>${title}</h4>`;
    if (obj) {
      for (const key of Object.keys(obj)) s.appendChild(card(key, obj, () => { delFn(key); secRedraw(); }));
    }
    const add = document.createElement('button');
    add.textContent = '+ add ' + title.replace(/s$/, '');
    add.onclick = () => { addFn(); secRedraw(); };
    s.appendChild(add);
    return s;
  }
  function card(key, items, onDel) {
    const d = document.createElement('div');
    d.className = 'card';
    const head = document.createElement('div');
    head.className = 'chead';
    const nameInp = document.createElement('input');
    nameInp.value = key;
    nameInp.onchange = () => {
      const nk = nameInp.value.trim().replace(/[^a-zA-Z0-9_]/g, '_');
      if (!nk || nk === key) { nameInp.value = key; return; }
      if (items[nk]) { nameInp.value = key; toast('key "' + nk + '" already exists'); return; }
      items[nk] = items[key];
      delete items[key];
      IT.drops.table.forEach(r => { if (r.item === key) r.item = nk; });
      secRedraw();
    };
    const del = document.createElement('button');
    del.className = 'danger'; del.textContent = '✕';
    del.onclick = onDel;
    head.append(nameInp, del);
    d.appendChild(head);
    const obj = items[key];
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const k of Object.keys(obj)) {
      const lab = document.createElement('label');
      lab.textContent = k;
      let inp;
      if (typeof obj[k] === 'boolean') { inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = obj[k]; }
      else if (typeof obj[k] === 'number') { inp = document.createElement('input'); inp.type = 'number'; inp.step = 'any'; inp.value = obj[k]; }
      else if (k === 'color') { inp = document.createElement('input'); inp.type = 'color'; inp.value = obj[k]; }
      else { inp = document.createElement('input'); inp.value = obj[k]; }
      inp.oninput = () => {
        if (inp.type === 'checkbox') obj[k] = inp.checked;
        else if (inp.type === 'number') obj[k] = +inp.value;
        else obj[k] = inp.value;
      };
      lab.appendChild(inp); grid.appendChild(lab);
    }
    d.appendChild(grid);
    return d;
  }
  function secRedraw() { root.innerHTML = ''; render(); }

  function render() {
    // drops
    const ds = document.createElement('section');
    ds.innerHTML = `<h4>Drops</h4>
      <div class="grid"><label>baseChance<input id="dc" type="number" step=".01" value="${IT.drops.baseChance}"></label>
      <label>lifetime (s)<input id="dl" type="number" value="${IT.drops.lifetime}"></label></div><div id="drows" style="margin-top:8px"></div>`;
    const drows = ds.querySelector('#drows');
    IT.drops.table.forEach((row, i) => {
      const r = document.createElement('div');
      r.className = 'droprow';
      r.innerHTML = `<select>${Object.keys(IT.pickups).map(k => `<option ${row.item === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
        <input type="number" value="${row.weight ?? 1}" title="weight">
        <input type="number" value="${row.minWave ?? 0}" title="minWave">
        <button class="danger">✕</button>`;
      const [sel, w, mw, del] = r.querySelectorAll('select,input,button');
      sel.onchange = () => row.item = sel.value;
      w.oninput = () => row.weight = +w.value;
      mw.oninput = () => row.minWave = +mw.value;
      del.onclick = () => { IT.drops.table.splice(i, 1); secRedraw(); };
      drows.appendChild(r);
    });
    const add = document.createElement('button');
    add.textContent = '+ drop row';
    add.onclick = () => { IT.drops.table.push({ item: Object.keys(IT.pickups)[0], weight: 5 }); secRedraw(); };
    drows.appendChild(add);
    ds.querySelector('#dc').oninput = e => IT.drops.baseChance = +e.target.value;
    ds.querySelector('#dl').oninput = e => IT.drops.lifetime = +e.target.value;
    root.appendChild(ds);

    root.appendChild(sec('Pickups', IT.pickups, () => {
      let n = 1; while (IT.pickups['new_item' + n]) n++;
      IT.pickups['new_item' + n] = { type: 'health', amount: 25, color: '#ffaa33', label: 'New item' };
    }, k => delete IT.pickups[k]));
    root.appendChild(sec('Weapons', IT.weapons, () => {
      let n = 1; while (IT.weapons['new_weapon' + n]) n++;
      IT.weapons['new_weapon' + n] = { name: 'New weapon', damage: 20, rate: 5, pellets: 1, spread: .02, range: 50, auto: false, infinite: false, startAmmo: 60, maxAmmo: 180, color: '#cccccc', len: .6, pitch: 250 };
    }, k => delete IT.weapons[k]));
    root.appendChild(sec('Zombies', IT.zombies, () => {
      let n = 1; while (IT.zombies['new_zombie' + n]) n++;
      IT.zombies['new_zombie' + n] = { hp: 1, speed: 1, damage: 8, scale: 1, score: 60, dropMult: 1, color: '#7aa35c' };
    }, k => delete IT.zombies[k]));
  }
  render();
  $('itsave').onclick = async () => {
    try {
      await api('/api/items', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(IT) });
      S.items = IT;
      $('itstatus').textContent = 'Saved';
      toast('items.json saved');
      renderInsp();
    } catch (e) { $('itstatus').textContent = 'Error: ' + e.message; }
  };
}

/* ---------- OSM import ---------- */
const imp = { z: 15, center: null, rect: null, drag: null, pan: null, canvas: null, ctx: null, raf: 0, tiles: new Map(), sizeM: 0 };
const TILE = 256;
const lon2px = (lon, z) => (lon + 180) / 360 * Math.pow(2, z) * TILE;
const lat2px = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * Math.pow(2, z) * TILE; };
const px2lon = (px, z) => px / (Math.pow(2, z) * TILE) * 360 - 180;
const px2lat = (py, z) => { const n = Math.PI - 2 * Math.PI * py / (Math.pow(2, z) * TILE); return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); };
const mpp = (lat, z) => 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z);

$('btn-osm').onclick = () => openImport();
function openImport() {
  const o = S.map.origin;
  imp.center = o ? { lat: o.lat, lon: o.lon } : (JSON.parse(localStorage.getItem('bz-import-center') || 'null') || { lat: 48.8566, lon: 2.3522 });
  imp.rect = null; imp.drag = null; imp.tiles.clear();
  openModal('Import square from OpenStreetMap',
    `<div id="imp-search"><input id="impq" placeholder="Search place, address, city…"><button id="impgo">Search</button>
      <button id="impfit">Reset view</button></div>
     <div id="imp-wrap"><canvas id="imp" width="760" height="480"></canvas><div id="geo" style="display:none"></div></div>
     <div class="row" style="margin-top:8px"><label>New map name</label><input id="impname" placeholder="Imported square"></div>
     <div class="row"><label>Rotate map</label><input id="improt" type="number" min="-359" max="359" step="15" style="width:90px"><span style="opacity:.6">degrees clockwise</span></div>
     <div class="row"><label>From file</label><input id="impfile" type="file" accept=".json,application/json"></div>
     <div class="hintline">Drag a square on the map to choose the territory. Wheel zooms, right-drag pans. Brown = buildings, gray = streets.</div>
     <div class="hintline">Rotation turns the imported blocks around the arena center. The arena grows if the rotated blocks need more room.</div>
     <div class="hintline" style="opacity:.5">Imports become a new map — nothing is overwritten until you Save. File input accepts Overpass/Overpass Turbo JSON exports. Map data © OpenStreetMap contributors</div>`,
    `<span class="spacer" id="impinfo">Select an area</span><button data-close>Cancel</button>
     <button id="impdo" class="primary" disabled>Import this square</button>`);

  imp.canvas = $('imp'); imp.ctx = imp.canvas.getContext('2d');
  imp.z = 15;
  $('improt').value = localStorage.getItem('bz-import-rot') || 0;
  const c = imp.canvas;
  localStorage.setItem('bz-import-center', JSON.stringify(imp.center));

  c.addEventListener('pointerdown', e => {
    try { c.setPointerCapture(e.pointerId); } catch {}
    if (e.button === 2 || e.button === 1) { imp.pan = { x: e.offsetX, y: e.offsetY, c: { ...imp.center } }; return; }
    const [ox, oy] = [lon2px(imp.center.lon, imp.z) - c.width / 2, lat2px(imp.center.lat, imp.z) - c.height / 2];
    imp.drag = { ax: e.offsetX + ox, ay: e.offsetY + oy };
    imp.rect = null;
  });
  c.addEventListener('pointermove', e => {
    const c2 = c;
    const [ox, oy] = [lon2px(imp.center.lon, imp.z) - c2.width / 2, lat2px(imp.center.lat, imp.z) - c2.height / 2];
    if (imp.pan) {
      const dx = e.offsetX - imp.pan.x, dy = e.offsetY - imp.pan.y;
      const px = lon2px(imp.pan.c.lon, imp.z) - dx, py = lat2px(imp.pan.c.lat, imp.z) - dy;
      imp.center = { lon: px2lon(px, imp.z), lat: px2lat(py, imp.z) };
      return;
    }
    if (imp.drag) {
      const bx = e.offsetX + ox, by = e.offsetY + oy;
      const side = Math.max(Math.abs(bx - imp.drag.ax), Math.abs(by - imp.drag.ay));
      const sx = bx < imp.drag.ax ? imp.drag.ax - side : imp.drag.ax, sy = by < imp.drag.ay ? imp.drag.ay - side : imp.drag.ay;
      imp.rect = { x: sx, y: sy, w: side, h: side };
      const lat = px2lat(sy + side / 2, imp.z), lon = px2lon(sx + side / 2, imp.z);
      imp.sizeM = Math.round(side * mpp(lat, imp.z));
      $('impinfo').textContent = `${imp.sizeM} m × ${imp.sizeM} m — ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      $('impdo').disabled = imp.sizeM < 40 || imp.sizeM > 1200;
      if (imp.sizeM > 1200) $('impinfo').textContent = `${imp.sizeM} m is too large (max 1200 m) — zoom in`;
    }
  });
  c.addEventListener('pointerup', () => { imp.pan = null; imp.drag = null; });
  c.addEventListener('wheel', e => {
    e.preventDefault();
    const nz = clamp(imp.z + (e.deltaY < 0 ? 1 : -1), 3, 19);
    if (nz === imp.z) return;
    // keep cursor geo point stable
    const [ox, oy] = [lon2px(imp.center.lon, imp.z) - c.width / 2, lat2px(imp.center.lat, imp.z) - c.height / 2];
    const wx = e.offsetX + ox, wy = e.offsetY + oy;
    const latAt = px2lat(wy, imp.z), lonAt = px2lon(wx, imp.z);
    imp.z = nz;
    const px = lon2px(lonAt, nz), py = lat2px(latAt, nz);
    imp.center = { lon: px2lon(px - (e.offsetX - c.width / 2), nz), lat: px2lat(py - (e.offsetY - c.height / 2), nz) };
  }, { passive: false });
  c.addEventListener('contextmenu', e => e.preventDefault());

  $('impfit').onclick = () => { imp.rect = null; imp.z = 15; };
  $('impdo').onclick = doImport;
  $('impfile').onchange = async e => {
    const f = e.target.files?.[0]; if (!f) return;
    $('impinfo').textContent = 'Reading file…';
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.elements)) throw new Error('not an Overpass JSON export (missing "elements")');
      const name = $('impname').value.trim() || f.name.replace(/\.json$/i, '');
      const m = await api('/api/osm-raw', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ elements: data.elements, name }) });
      const rot = importRotation();
      const rmsg = rot ? `, rotated ${rot}°` : '';
      if (!confirm(`Import file: ${(m.blocks || []).length} blocks (${m.stats?.buildings || 0} buildings, ${m.stats?.streets || 0} streets${rmsg}).\n\nBlocks replace the current ones and spawn points are cleared. Continue?`)) { $('impinfo').textContent = 'Cancelled'; return; }
      applyImported(rotateImported(m, rot), name);
    } catch (err) {
      $('impinfo').textContent = 'File import failed: ' + err.message;
      toast('File import failed: ' + err.message, 5000);
    }
  };

  $('impgo').onclick = async () => {
    const q = $('impq').value.trim(); if (!q) return;
    $('impinfo').textContent = 'Searching…';
    try {
      const res = await api('/api/geocode?q=' + encodeURIComponent(q));
      const geo = $('geo');
      geo.style.display = 'block';
      geo.innerHTML = res.map((r, i) => `<div data-i="${i}">${r.display_name}</div>`).join('') || '<div>No results</div>';
      geo.onclick = ev => {
        const i = ev.target.dataset.i; if (i === undefined) return;
        imp.center = { lat: +res[i].lat, lon: +res[i].lon };
        imp.z = 16; imp.rect = null; geo.style.display = 'none';
      };
      $('impinfo').textContent = `${res.length} result(s)`;
    } catch (e) { $('impinfo').textContent = 'Search failed: ' + e.message; }
  };

  if (imp.raf) cancelAnimationFrame(imp.raf);
  impDraw();
}

function impDraw() {
  const c = imp.canvas, g = imp.ctx;
  if (!c || !c.isConnected) { imp.raf = 0; return; }
  imp.raf = requestAnimationFrame(impDraw);
  const z = imp.z, n = Math.pow(2, z);
  const cx = lon2px(imp.center.lon, z), cy = lat2px(imp.center.lat, z);
  const ox = cx - c.width / 2, oy = cy - c.height / 2;
  g.fillStyle = '#0d1219'; g.fillRect(0, 0, c.width, c.height);
  const x0 = Math.floor(ox / TILE), x1 = Math.floor((ox + c.width) / TILE);
  const y0 = Math.floor(oy / TILE), y1 = Math.floor((oy + c.height) / TILE);
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
    if (ty < 0 || ty >= n) continue;
    const wx2 = ((tx % n) + n) % n;
    const key = `${z}/${wx2}/${ty}`;
    let t = imp.tiles.get(key);
    if (!t) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      t = { img, ok: false };
      img.onload = () => { t.ok = true; };
      img.src = `https://tile.openstreetmap.org/${key}.png`;
      imp.tiles.set(key, t);
    }
    const sx = tx * TILE - ox, sy = ty * TILE - oy;
    if (t.ok) g.drawImage(t.img, sx, sy, TILE, TILE);
    else { g.fillStyle = '#141b24'; g.fillRect(sx, sy, TILE, TILE); }
  }
  // shade outside selection
  if (imp.rect) {
    const r = imp.rect;
    g.fillStyle = 'rgba(8,12,18,.55)';
    g.fillRect(0, 0, c.width, r.y);
    g.fillRect(0, r.y + r.h, c.width, c.height - r.y - r.h);
    g.fillRect(0, r.y, r.x, r.h);
    g.fillRect(r.x + r.w, r.y, c.width - r.x - r.w, r.h);
    g.strokeStyle = '#7fd0ff'; g.lineWidth = 2;
    g.strokeRect(r.x + .5, r.y + .5, r.w - 1, r.h - 1);
    g.fillStyle = '#7fd0ff';
    for (const [hx, hy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) g.fillRect(hx - 4, hy - 4, 8, 8);
  }
}

function importRotation() {
  const deg = ((+$('improt').value || 0) % 360 + 360) % 360;
  localStorage.setItem('bz-import-rot', deg);
  return deg;
}

function rotateImported(m, deg) {
  if (!deg) return m;
  for (const b of m.blocks || []) {
    const [x, z] = rot2(b.x, b.z, deg);
    b.x = r2(x); b.z = r2(z);
    b.rot = r2(((b.rot || 0) + deg) % 360);
  }
  for (const k of ['playerSpawns', 'zombieSpawns', 'itemSpawns'])
    for (const s of m[k] || []) { const [x, z] = rot2(s.x, s.z, deg); s.x = r2(x); s.z = r2(z); }

  let half = 0;
  for (const b of m.blocks || []) {
    const [x0, x1, z0, z1] = blockExtents(b);
    half = Math.max(half, Math.abs(x0), Math.abs(x1), Math.abs(z0), Math.abs(z1));
  }
  for (const k of ['playerSpawns', 'zombieSpawns', 'itemSpawns'])
    for (const s of m[k] || []) half = Math.max(half, Math.abs(s.x), Math.abs(s.z));
  m.size = Math.min(2000, Math.max(m.size, Math.ceil(half * 2)));
  return m;
}

function applyImported(m, name) {
  snapshot();
  S.id = null;
  S.map.name = name;
  S.map.blocks = m.blocks;
  S.map.size = m.size;
  S.map.origin = m.origin;
  S.map.playerSpawns = [{ x: 0, z: 0 }];
  S.map.zombieSpawns = [];
  S.map.itemSpawns = [];
  $('mname').value = name;
  $('msize').value = S.map.size;
  S.sel = null; S.selKind = null;
  markDirty();
  say(`Imported ${m.blocks.length} blocks — save as a new map`);
  closeModal();
  fitView(); renderInsp();
  toast(`Imported ${m.blocks.length} blocks (${m.stats?.buildings || 0} buildings). Add spawns, then Save.`, 4500);
}

async function doImport() {
  const r = imp.rect;
  if (!r) return;
  const lat = px2lat(r.y + r.h / 2, imp.z), lon = px2lon(r.x + r.w / 2, imp.z);
  const size = Math.round(r.w * mpp(lat, imp.z));
  if (size < 40) return toast('Square too small (min 40 m)');
  $('impinfo').textContent = 'Downloading OSM data…';
  $('impdo').disabled = true;
  try {
    const name = $('impname').value.trim() || `Imported ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const m = await api(`/api/osm?lat=${lat}&lon=${lon}&size=${size}&name=${encodeURIComponent(name)}`);
    localStorage.setItem('bz-import-center', JSON.stringify({ lat, lon }));
    const rot = importRotation();
    const rmsg = rot ? `, rotated ${rot}°` : '';
    if (!confirm(`Import ${size}×${size} m: ${(m.blocks || []).length} blocks (${m.stats?.buildings || 0} buildings, ${m.stats?.streets || 0} streets${rmsg}).\n\nBlocks replace the current ones and spawn points are cleared. Continue?`)) {
      $('impinfo').textContent = 'Cancelled';
      $('impdo').disabled = false;
      return;
    }
    applyImported(rotateImported(m, rot), name);
  } catch (e) {
    $('impinfo').textContent = 'Import failed: ' + e.message;
    toast('OSM import failed: ' + e.message, 5000);
    $('impdo').disabled = false;
  }
}

/* ---------- boot ---------- */
resize();
(async function init() {
  fitView();
  try {
    const list = await api('/api/maps');
    S.active = list.active;
    if (list.maps?.length) await loadMapId(list.active || list.maps[0].id);
    else { fitView(); }
  } catch (e) { say('Server API unavailable: ' + e.message); }
  try { S.items = await api('/api/items'); } catch {}
  renderInsp();
  requestAnimationFrame(function loop() { requestAnimationFrame(loop); draw(); });
})();

/* debug hook (opt-in via ?debug) */
if (location.search.includes('debug')) window.__ed = {
  S, draw, w2s, s2w, rotHandle, blockCorners, blockExtents, hitTest, rot2, unrot2, save, renderInsp
};

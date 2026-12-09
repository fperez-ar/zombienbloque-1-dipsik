import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BUILDING_MODELS } from './buildings.js';
import { generateCity, CITY_DEFAULTS } from './citygen.js';

const $ = id => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
let W = 0, H = 0;
const DPR = Math.min(devicePixelRatio || 1, 2);

const S = {
  id: null, active: null,
  map: { name: 'Untitled', size: 150, blocks: [], playerSpawns: [], zombieSpawns: [], itemSpawns: [], origin: null },
  tool: 'select', sel: null, selKind: null,
  view: { x: 0, y: 0, k: 4, yaw: 0, pitch: 90, mode: '2d' },
  drag: null, hover: null, space: false, dirty: false,
  undo: [], redo: [], items: null
};

window.__S = S;
const KIND_FILL = { building: null, wall: '#59616d', road: '#3d434d', water: '#26506b' };
const OBST = ['#8d6e63', '#78909c', '#a1887f', '#607d8b', '#7e8f6a'];
const PALETTE = [...OBST, '#6b7280', '#3d434d', '#26506b', '#c2a83e', '#8e44ad', '#e0e6ef', '#20242c'];
const colorOf = b => b.color || (b.kind === 'building' ? OBST[(b.c || 0) % OBST.length] : (KIND_FILL[b.kind] || '#444'));
const SNAP = 1;

/* ---------- hint tooltips (250 ms delay) ---------- */
const HINT_DELAY = 250;
const hintBox = document.createElement('div');
hintBox.id = 'hinttip';
hintBox.hidden = true;
document.body.appendChild(hintBox);
let hintTimer = 0, hintAnchor = null;
function hideHint() { clearTimeout(hintTimer); hintTimer = 0; hintBox.hidden = true; }
function showHint(el) {
  hintBox.textContent = el.dataset.hint;
  hintBox.hidden = false;
  const r = el.getBoundingClientRect(), bw = hintBox.offsetWidth, bh = hintBox.offsetHeight;
  let top = r.bottom + 6, left = Math.min(r.left, innerWidth - bw - 8);
  if (top + bh > innerHeight - 8) top = r.top - bh - 6;
  hintBox.style.left = Math.max(8, left) + 'px';
  hintBox.style.top = Math.max(8, top) + 'px';
}
document.addEventListener('mouseover', e => {
  const el = e.target.closest('[data-hint]');
  if (el === hintAnchor) return;
  hideHint();
  hintAnchor = el;
  if (el) hintTimer = setTimeout(() => { if (hintAnchor === el && el.isConnected) showHint(el); }, HINT_DELAY);
});
document.addEventListener('mouseout', e => {
  const el = e.target.closest('[data-hint]');
  if (!el || (e.relatedTarget && el.contains(e.relatedTarget))) return;
  hintAnchor = null; hideHint();
});
document.addEventListener('mousedown', () => { hintAnchor = null; hideHint(); }, true);
addEventListener('scroll', hideHint, true);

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

/* ---------- 3D view ---------- */
function resize() {
  W = innerWidth; H = innerHeight;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  renderer.setSize(W, H);
}

const DEG = Math.PI / 180;
const rot2 = (x, z, deg) => { const a = (deg || 0) * DEG, c = Math.cos(a), s = Math.sin(a); return [x * c - z * s, x * s + z * c]; };
const unrot2 = (x, z, deg) => { const a = (deg || 0) * DEG, c = Math.cos(a), s = Math.sin(a); return [x * c + z * s, -x * s + z * c]; };

const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: true });
renderer.setPixelRatio(DPR);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f131a);
scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x1d2a1d, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.7);
sun.position.set(-0.6, 1, 0.8);
scene.add(sun);
const world = new THREE.Group();
scene.add(world);
const TERRAIN_MAT = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: .88 });

const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20000);
camera.up.set(0, 0, -1);

const VIEW_PRESETS = { '2d': [0, 90], iso: [-45, 35.264], free: [-35, 55] };
function setView(mode) {
  const v = S.view, wasFree = v.mode === 'free';
  const p = VIEW_PRESETS[mode];
  if (p && !(mode === 'free' && wasFree)) { v.yaw = p[0]; v.pitch = p[1]; }
  v.mode = mode;
  syncViewBtns();
}
function syncViewBtns() {
  for (const b of document.querySelectorAll('#views button')) b.classList.toggle('on', b.dataset.view === S.view.mode);
}
for (const b of document.querySelectorAll('#views button')) b.addEventListener('click', () => setView(b.dataset.view));

function syncCamera() {
  const v = S.view, size = Math.max(S.map.size, 50), dist = size * 2 + 200;
  const yaw = v.yaw * DEG, pitch = clamp(v.pitch, 2, 90) * DEG, cp = Math.cos(pitch);
  camera.position.set(v.x + Math.sin(yaw) * cp * dist, Math.sin(pitch) * dist, v.y + Math.cos(yaw) * cp * dist);
  if (v.pitch > 89.5) camera.up.set(0, 0, -1); else camera.up.set(0, 1, 0);
  camera.lookAt(v.x, 0, v.y);
  camera.zoom = v.k;
  camera.left = -W / 2; camera.right = W / 2; camera.top = H / 2; camera.bottom = -H / 2;
  camera.near = 0.1; camera.far = dist * 2 + size * 4;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

const _v3 = new THREE.Vector3(), _ndc = new THREE.Vector2(), _ray = new THREE.Raycaster();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), _hit = new THREE.Vector3();

function w2s(wx, wz, y = 0) {
  _v3.set(wx, y, wz).project(camera);
  return [(_v3.x * .5 + .5) * W, (-_v3.y * .5 + .5) * H];
}
function s2w(sx, sy) {
  _ndc.set((sx / W) * 2 - 1, -(sy / H) * 2 + 1);
  _ray.setFromCamera(_ndc, camera);
  if (!_ray.ray.intersectPlane(_plane, _hit)) return [S.view.x, S.view.y];
  return [_hit.x, _hit.z];
}

const colorCache = new Map();
function colorNum(c) {
  if (typeof c === 'number') return c;
  let n = colorCache.get(c);
  if (n === undefined) { n = new THREE.Color(c).getHex(); colorCache.set(c, n); }
  return n;
}
const gridStep = () => S.view.k > 26 ? 1 : S.view.k > 9 ? 5 : 10;
const topY = b => blockBase(b) + (b.solid === false ? .15 : Math.max(b.h ?? 8, .1));

function terrainHeightAt(x, z) {
  const t = S.map.terrain;
  if (!t || !Array.isArray(t.heights) || t.cols < 2) return 0;
  const size = t.size || S.map.size;
  if (t.rot) [x, z] = unrot2(x, z, t.rot);
  const u = clamp((x + size / 2) / size, 0, 1) * (t.cols - 1);
  const v = clamp((z + size / 2) / size, 0, 1) * (t.rows - 1);
  const i0 = Math.floor(u), j0 = Math.floor(v);
  const i1 = Math.min(t.cols - 1, i0 + 1), j1 = Math.min(t.rows - 1, j0 + 1);
  const fu = u - i0, fv = v - j0;
  const h = (j, i) => Number.isFinite(t.heights[j * t.cols + i]) ? t.heights[j * t.cols + i] : 0;
  return (h(j0, i0) * (1 - fu) + h(j0, i1) * fu) * (1 - fv) + (h(j1, i0) * (1 - fu) + h(j1, i1) * fu) * fv;
}

// Lowest terrain height under a block footprint; the base every model, box and
// hit-test uses, so nothing floats above sloping ground.
function footprintMin(x, z, w, d, rot) {
  const t = S.map.terrain;
  if (!t || !Array.isArray(t.heights) || t.cols < 2) return 0;
  const a = (rot || 0) * DEG, ca = Math.cos(a), sa = Math.sin(a);
  let mn = Infinity;
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const lx = (i / 4 - .5) * w, lz = (j / 4 - .5) * d;
    const h = terrainHeightAt(x + lx * ca - lz * sa, z + lx * sa + lz * ca);
    if (h < mn) mn = h;
  }
  return Number.isFinite(mn) ? mn : 0;
}
const baseCache = new WeakMap();
function blockBase(b) {
  const y = b.y || 0;
  if (!S.map.terrain) return y;
  const c = baseCache.get(b);
  if (c && c.t === S.map.terrain && c.y === y && c.x === b.x && c.z === b.z &&
      c.w === b.w && c.d === b.d && c.r === (b.rot || 0)) return c.v;
  const v = Math.min(y, footprintMin(b.x, b.z, b.w, b.d, b.rot));
  baseCache.set(b, { t: S.map.terrain, y, x: b.x, z: b.z, w: b.w, d: b.d, r: b.rot || 0, v });
  return v;
}

function resampleTerrain() {
  if (!S.map.terrain) return;
  for (const b of S.map.blocks) b.y = r2(footprintMin(b.x, b.z, b.w, b.d, b.rot));
}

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
  S.view.x = 0; S.view.y = 0;
  S.view.k = Math.min(W, H) / (S.map.size * 1.15);
}

/* ---------- scene build ---------- */
let sceneGroup = null, staticSig = '', sceneTerrain = null;
let blockMesh = null, blockSig = '';
const BOX_GEO = new THREE.BoxGeometry(1, 1, 1);
const INST_MAT = new THREE.MeshLambertMaterial();

function blocksHash() {
  let h = 2166136261 >>> 0;
  const mix = v => { h = Math.imul(h ^ ((Math.round(v * 100) | 0)), 16777619) >>> 0; };
  for (const b of S.map.blocks) {
    mix(b.x); mix(b.z); mix(b.w); mix(b.d); mix(b.h ?? 8); mix(b.y || 0); mix(b.rot || 0);
    mix(b.solid === false ? 1 : 0); mix(colorNum(colorOf(b)));
    mix(strHash(b.model || '') + (b.kind === 'building' ? 1 : 0));
  }
  return h + ':' + S.map.blocks.length;
}
function strHash(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

function buildStatic() {
  blockSig = '';                                        // terrain/base may have moved every block
  if (sceneGroup) {
    world.remove(sceneGroup);
    sceneGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  }
  sceneGroup = new THREE.Group();
  world.add(sceneGroup);
  const size = S.map.size, half = size / 2;

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: 0x101a15 }));
  ground.position.y = 0.005;
  sceneGroup.add(ground);

  // grid, draped over the terrain
  const step = gridStep(), pts = [];
  const seg = Math.max(step, size / 96);
  const draped = (x, z) => terrainHeightAt(x, z) + 0.05;
  const line = (x0, z0, x1, z1) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / seg));
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const ax = x0 + (x1 - x0) * t0, az = z0 + (z1 - z0) * t0;
      const bx = x0 + (x1 - x0) * t1, bz = z0 + (z1 - z0) * t1;
      pts.push(ax, draped(ax, az), az, bx, draped(bx, bz), bz);
    }
  };
  for (let x = Math.ceil(-half / step) * step; x <= half; x += step) line(x, -half, x, half);
  for (let z = Math.ceil(-half / step) * step; z <= half; z += step) line(-half, z, half, z);
  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  sceneGroup.add(new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: 0x22303f })));

  // map bounds
  const boundsGeo = new THREE.BufferGeometry();
  boundsGeo.setAttribute('position', new THREE.Float32BufferAttribute([
    -half, draped(-half, -half), -half, half, draped(half, -half), -half, half, draped(half, half), half, -half, draped(-half, half), half
  ], 3));
  sceneGroup.add(new THREE.LineLoop(boundsGeo, new THREE.LineBasicMaterial({ color: 0x3c5a45 })));

  // terrain heightfield
  const t = S.map.terrain;
  if (t && t.cols > 1 && t.rows > 1 && Array.isArray(t.heights)) {
    const tsize = t.size || size, rot = t.rot || 0;
    let min = Infinity, max = -Infinity;
    for (const h of t.heights) if (Number.isFinite(h)) { if (h < min) min = h; if (h > max) max = h; }
    const pos = [], col = [], base = new THREE.Color(0x2f5636), tc = new THREE.Color();
    const vert = (i, j) => {
      const x = -tsize / 2 + i / (t.cols - 1) * tsize, z = -tsize / 2 + j / (t.rows - 1) * tsize;
      const h = Number.isFinite(t.heights[j * t.cols + i]) ? t.heights[j * t.cols + i] : (Number.isFinite(min) ? min : 0);
      const [rx, rz] = rot2(x, z, rot);
      return { x: rx, y: h, z: rz, h };
    };
    const push = p => {
      pos.push(p.x, p.y + 0.01, p.z);
      const rel = max > min ? clamp((p.h - min) / (max - min), 0, 1) : .5;
      tc.copy(base).multiplyScalar(.55 + rel * .9);
      col.push(tc.r, tc.g, tc.b);
    };
    for (let j = 0; j < t.rows - 1; j++) for (let i = 0; i < t.cols - 1; i++) {
      const a = vert(i, j), b = vert(i + 1, j), c = vert(i + 1, j + 1), d = vert(i, j + 1);
      push(a); push(b); push(c); push(a); push(c); push(d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    sceneGroup.add(new THREE.Mesh(geo, TERRAIN_MAT));
  }

}

const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3();
const _sc = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _col = new THREE.Color();
const _bm = new THREE.Matrix4();

/* Building GLBs (same assets the game uses). Normalized by make_buildings.py:
   footprint 1x1, base y=0, height 1; scaled by the block's (w, h, d). */
const buildingAssets = {};
const modelGroup = new THREE.Group();
world.add(modelGroup);
let modelsLoaded = false, modelMeshes = [];
const matCache = new Map();
function gameMat(src) {
  const glow = src.emissive && src.emissive.getHex() !== 0;
  const key = src.color.getHex() + (glow ? 'e' + src.emissive.getHex() : '');
  let m = matCache.get(key);
  if (!m) {
    m = glow
      ? new THREE.MeshLambertMaterial({ color: src.color, emissive: src.emissive, emissiveIntensity: 1.6 })
      : new THREE.MeshLambertMaterial({ color: src.color });
    matCache.set(key, m);
  }
  return m;
}
function prepModel(root) {
  root.traverse(o => { if (o.isMesh) o.material = gameMat(o.material); });
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse(o => { if (o.isMesh) parts.push({ geometry: o.geometry, matrix: o.matrixWorld.clone(), material: o.material }); });
  return parts;
}
Promise.all(BUILDING_MODELS.map(({ id }) => new GLTFLoader().loadAsync(`/models/buildings/${id}.glb`)
  .then(g => { buildingAssets[id] = prepModel(g.scene); })
  .catch(() => {}))).then(() => { modelsLoaded = true; blockSig = ''; });

function clearModels() {
  for (const m of modelMeshes) { modelGroup.remove(m); m.dispose(); }
  modelMeshes = [];
}

function buildModelInstances(id, blocks) {
  const parts = buildingAssets[id];
  if (!parts) return false;
  for (const part of parts) {
    const im = new THREE.InstancedMesh(part.geometry, part.material, blocks.length);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.frustumCulled = false;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      _p.set(b.x, blockBase(b), b.z);
      _q.setFromAxisAngle(_up, -(b.rot || 0) * DEG);
      _sc.set(Math.max(b.w, .02), Math.max(b.h ?? 8, .02), Math.max(b.d, .02));
      _bm.compose(_p, _q, _sc);
      _m4.multiplyMatrices(_bm, part.matrix);
      im.setMatrixAt(i, _m4);
    }
    im.instanceMatrix.needsUpdate = true;
    modelGroup.add(im);
    modelMeshes.push(im);
  }
  return true;
}

function syncBlocks() {
  const blocks = S.map.blocks;
  const showModels = S.view.mode !== '2d' && modelsLoaded;
  const sig = blocksHash() + ':' + (showModels ? 'm' : 'b');
  if (sig === blockSig) return;
  blockSig = sig;

  clearModels();
  const boxBlocks = [], byModel = new Map();
  for (const b of blocks) {
    const id = b.kind === 'building' && b.model;
    if (showModels && id && buildingAssets[id]) {
      let arr = byModel.get(id);
      if (!arr) byModel.set(id, arr = []);
      arr.push(b);
    } else boxBlocks.push(b);
  }

  const n = boxBlocks.length;
  if (!blockMesh) {
    blockMesh = new THREE.InstancedMesh(BOX_GEO, INST_MAT, Math.max(n, 1));
    blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    blockMesh.frustumCulled = false;
    world.add(blockMesh);
  } else if (blockMesh.instanceMatrix.count < n) {
    world.remove(blockMesh); blockMesh.dispose();
    blockMesh = new THREE.InstancedMesh(BOX_GEO, INST_MAT, Math.max(n, 1));
    blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    blockMesh.frustumCulled = false;
    world.add(blockMesh);
  }
  for (let i = 0; i < n; i++) {
    const b = boxBlocks[i], y0 = blockBase(b), h = Math.max(topY(b) - y0, .02);
    _p.set(b.x, y0 + h / 2, b.z);
    _q.setFromAxisAngle(_up, -(b.rot || 0) * DEG);
    _sc.set(Math.max(b.w, .02), h, Math.max(b.d, .02));
    _m4.compose(_p, _q, _sc);
    blockMesh.setMatrixAt(i, _m4);
    blockMesh.setColorAt(i, _col.setHex(colorNum(colorOf(b))));
  }
  blockMesh.count = n;
  blockMesh.instanceMatrix.needsUpdate = true;
  if (blockMesh.instanceColor) blockMesh.instanceColor.needsUpdate = true;

  for (const [id, arr] of byModel) buildModelInstances(id, arr);
}

function updateScene() {
  const t = S.map.terrain || null;
  const sig = S.map.size + ':' + gridStep() + ':' + (t ? t.cols + 'x' + t.rows + 'x' + (t.size || 0) + 'x' + (t.rot || 0) : '-');
  if (sig !== staticSig || t !== sceneTerrain) { staticSig = sig; sceneTerrain = t; buildStatic(); }
  syncBlocks();
  if (city.dirty) { city.dirty = false; syncPreview(); }
}

/* ---------- picking ---------- */
function blockAtRay(sx, sy) {
  _ndc.set((sx / W) * 2 - 1, -(sy / H) * 2 + 1);
  _ray.setFromCamera(_ndc, camera);
  const o = _ray.ray.origin, d = _ray.ray.direction;
  let best = null, bestT = Infinity;
  for (const b of S.map.blocks) {
    const [ox, oz] = unrot2(o.x - b.x, o.z - b.z, b.rot || 0);
    const [dx, dz] = unrot2(d.x, d.z, b.rot || 0);
    const y0 = blockBase(b), y1 = topY(b);
    let t0 = -Infinity, t1 = Infinity, ok = true;
    const slab = (oo, dd, lo, hi) => {
      if (Math.abs(dd) < 1e-9) return oo >= lo && oo <= hi;
      let a = (lo - oo) / dd, c = (hi - oo) / dd;
      if (a > c) [a, c] = [c, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      return t0 <= t1;
    };
    if (!slab(o.y, d.y, y0, y1)) ok = false;
    if (ok && !slab(ox, dx, -b.w / 2, b.w / 2)) ok = false;
    if (ok && !slab(oz, dz, -b.d / 2, b.d / 2)) ok = false;
    if (!ok) continue;
    const tHit = t0 > 0 ? t0 : t1;
    if (tHit > 0 && tHit < bestT) { bestT = tHit; best = b; }
  }
  return best ? { kind: 'block', obj: best, index: S.map.blocks.indexOf(best) } : null;
}

/* ---------- drawing ---------- */
function terrainExtent(t) {
  let min = Infinity, max = -Infinity;
  for (const h of t.heights || []) { if (h < min) min = h; if (h > max) max = h; }
  if (!Number.isFinite(min)) return [0, 0];
  return [min, max];
}

function draw() {
  syncCamera();
  updateScene();
  renderer.render(scene, camera);

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const blocks = S.map.blocks;

  // spawns
  const r = clamp(S.view.k * .55, 5, 11);
  const spawns = [
    [S.map.itemSpawns, 'item'], [S.map.zombieSpawns, 'zombie'], [S.map.playerSpawns, 'player']
  ];
  const colors = { item: '#ffd166', zombie: '#e5384f', player: '#3ddc84' };
  for (const [arr, kind] of spawns) {
    for (const s of arr) {
      const [sx, sy] = w2s(s.x, s.z, terrainHeightAt(s.x, s.z) + .1);
      if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
      ctx.beginPath();
      if (kind === 'zombie') { ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r, sy); ctx.lineTo(sx, sy + r); ctx.lineTo(sx - r, sy); ctx.closePath(); }
      else ctx.arc(sx, sy, r, 0, 6.2832);
      ctx.fillStyle = kind === 'item' && s.item && S.items?.pickups?.[s.item] ? S.items.pickups[s.item].color : colors[kind];
      ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.stroke();
      if (S.view.k > 6) {
        ctx.fillStyle = '#000'; ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(kind === 'player' ? 'P' : kind === 'zombie' ? 'Z' : 'I', sx, sy + .5);
      }
      if (S.sel === s) { ctx.beginPath(); ctx.arc(sx, sy, r + 4, 0, 6.2832); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
    }
  }

  // selection
  if (S.sel && S.selKind === 'block' && blocks.includes(S.sel)) {
    const b = S.sel, y = topY(b), y0 = blockBase(b);
    const corners = blockCorners(b);
    ctx.strokeStyle = '#7fd0ff'; ctx.lineWidth = 2;
    ctx.beginPath();
    corners.forEach(([hx, hz], i) => { const [x, yy] = w2s(hx, hz, y); i ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy); });
    ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = 'rgba(127,208,255,.35)'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const [hx, hz] of corners) {
      const [x1, yy1] = w2s(hx, hz, y), [x2, yy2] = w2s(hx, hz, y0);
      ctx.moveTo(x1, yy1); ctx.lineTo(x2, yy2);
    }
    ctx.stroke();
    if (S.tool === 'select') {
      ctx.fillStyle = '#7fd0ff';
      for (const [hx, hz] of corners) { const [x, yy] = w2s(hx, hz, y); ctx.fillRect(x - 4, yy - 4, 8, 8); }
      const [rx, rz] = rotHandle(b), [x, yy] = w2s(rx, rz, y);
      const [tx, tz] = rot2(0, -b.d / 2, b.rot || 0), [mx, my] = w2s(b.x + tx, b.z + tz, y);
      ctx.strokeStyle = 'rgba(127,208,255,.6)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(x, yy); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, yy, 5.5, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#0f131a'; ctx.beginPath(); ctx.arc(x, yy, 2, 0, 6.2832); ctx.fill();
    }
  }

  // create preview
  if (S.drag && S.drag.mode === 'create') {
    const d = S.drag, x = Math.min(d.x0, d.x1), z = Math.min(d.z0, d.z1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.z1 - d.z0);
    const pts = [[x, z], [x + w, z], [x + w, z + h], [x, z + h]].map(([px, pz]) => w2s(px, pz, .05));
    ctx.beginPath();
    pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    ctx.closePath();
    ctx.fillStyle = 'rgba(127,208,255,.28)'; ctx.fill();
    ctx.strokeStyle = '#7fd0ff'; ctx.stroke();
  }
  if (S.tool === 'block' && !S.drag && S.hover) {
    const x = snap(S.hover[0]) - 5, z = snap(S.hover[1]) - 5;
    const pts = [[x, z], [x + 10, z], [x + 10, z + 10], [x, z + 10]].map(([px, pz]) => w2s(px, pz, .05));
    ctx.beginPath();
    pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    ctx.closePath();
    ctx.strokeStyle = 'rgba(127,208,255,.5)'; ctx.stroke();
  }

  // axis / status label
  const t = S.map.terrain;
  const elev = t ? `   elevation ${terrainExtent(t)[0].toFixed(0)}–${terrainExtent(t)[1].toFixed(0)} m` : '';
  ctx.fillStyle = '#4d5c72'; ctx.font = '11px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(`N ↑   ${S.map.size} m   zoom ${S.view.k.toFixed(1)} px/m${elev}`, 110, 56);
}

function handles(b) { return blockCorners(b); }
function handleAt(sx, sy, b) {
  const y = topY(b);
  const [rx, rz] = rotHandle(b), [x, yy] = w2s(rx, rz, y);
  if (Math.hypot(sx - x, sy - yy) < 9) return { rot: true };
  for (const [hx, hz] of handles(b)) {
    const [px, py] = w2s(hx, hz, y);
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
let pan = null, orbit = null;
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('pointerdown', e => {
  try { cv.setPointerCapture(e.pointerId); } catch {}
  syncCamera();
  const [wx, wz] = s2w(e.offsetX, e.offsetY);
  if (e.button === 1 || e.button === 2 || S.space) {
    if (S.view.mode === 'free' && e.button === 2 && !e.shiftKey) {
      orbit = { sx: e.offsetX, sy: e.offsetY, yaw: S.view.yaw, pitch: S.view.pitch };
    } else {
      pan = { sx: e.offsetX, sy: e.offsetY, tx: S.view.x, ty: S.view.y };
    }
    return;
  }
  if (e.button !== 0) return;
  const h2 = hitTest(wx, wz, e.offsetX, e.offsetY);
  // in 3D prefer the block actually under the cursor; handles & spawns still win
  const hit = S.view.mode === '2d' ? h2
    : (h2 && h2.kind !== 'block') ? h2
    : (blockAtRay(e.offsetX, e.offsetY) || null);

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
  syncCamera();
  const [wx, wz] = s2w(e.offsetX, e.offsetY);
  S.hover = [wx, wz];
  if (orbit) {
    S.view.yaw = orbit.yaw - (e.offsetX - orbit.sx) * .3;
    S.view.pitch = clamp(orbit.pitch + (e.offsetY - orbit.sy) * .3, 4, 90);
    return;
  }
  if (pan) {
    const dx = e.offsetX - pan.sx, dy = e.offsetY - pan.sy;
    const yaw = S.view.yaw * DEG, pitch = clamp(S.view.pitch, 4, 90) * DEG;
    const a = dx / S.view.k, b = dy / (S.view.k * Math.max(Math.sin(pitch), .05));
    S.view.x = pan.tx - (a * Math.cos(yaw) + b * Math.sin(yaw));
    S.view.y = pan.ty - (-a * Math.sin(yaw) + b * Math.cos(yaw));
    return;
  }
  const d = S.drag;
  if (!d) {
    const over = hitTest(wx, wz, e.offsetX, e.offsetY) || (S.view.mode === '2d' ? null : blockAtRay(e.offsetX, e.offsetY));
    cv.style.cursor = S.tool === 'select' ? (over ? 'move' : 'default') : S.tool === 'erase' ? 'not-allowed' : 'crosshair';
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
  if (pan || orbit) { pan = null; orbit = null; return; }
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
  syncCamera();
  const [wx, wz] = s2w(e.offsetX, e.offsetY);
  S.view.k = clamp(S.view.k * (e.deltaY < 0 ? 1.14 : 1 / 1.14), .4, 300);
  syncCamera();
  const [nx, nz] = s2w(e.offsetX, e.offsetY);
  S.view.x += wx - nx; S.view.y += wz - nz;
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
  if (k === '1') { setView('2d'); return; }
  if (k === '2') { setView('iso'); return; }
  if (k === '3') { setView('free'); return; }
  if (k === 'escape') {
    if (city.open) { cityClose(); return; }
    S.sel = null; S.selKind = null; renderInsp();
  }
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
const DEFAULT_BLOCK_DIMS = [10, 10, 8];
function defaultDims(b) {
  const m = BUILDING_MODELS.find(m => m.id === b.model);
  return m?.dims || DEFAULT_BLOCK_DIMS;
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
  if (a === 'dims' && S.selKind === 'block') {
    snapshot();
    const [w, d, h] = defaultDims(S.sel);
    Object.assign(S.sel, { w, d, h });
    clampInsideMap(S.sel);
    markDirty(); renderInsp();
    toast(`Default dimensions ${w} × ${d} × ${h} m`);
  }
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
      ${o.kind === 'building' ? `<div class="row"><button data-act="dims" style="flex:1" title="Reset width, depth and height to this model's intended size (floors stay walkable)">Default dimensions</button></div>` : ''}
      ${row('rotation °', 'rot', r2(o.rot || 0), 'number', 5)}
      <div class="row"><label>solid</label><input data-k="solid" type="checkbox" ${o.solid !== false ? 'checked' : ''} style="flex:0"></div>
      <div class="row"><label>color</label><input data-k="color" type="color" value="${colorOf(o)}" style="flex:1;padding:2px;height:26px"><button data-act="color-auto" title="Reset to automatic color">auto</button></div>
      <div class="swatches">${PALETTE.map(c => `<button data-act="color" data-c="${c}" style="background:${c}" class="${(o.color || '').toLowerCase() === c ? 'on' : ''}" title="${c}"></button>`).join('')}</div>
      <div class="row" style="gap:8px;margin-top:10px"><button data-act="dup" style="flex:1">Duplicate</button><button data-act="del" class="danger" style="flex:1">Delete</button></div>
      <div class="hintline">kind → height auto-set. Buildings can render a 3D model (scaled to w × h × d); stairs models are walkable. Road/water are non-solid. Drag the circle handle or press R to rotate (Alt = free angle, Shift+R = 90°).</div>`;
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
let impAbort = null; /* in-flight OSM import fetch, aborted on Cancel / modal close */
function openModal(title, body, foot) {
  $('pbody').onclick = null;
  $('ptitle').textContent = title;
  $('pbody').innerHTML = body || '';
  $('pfoot').innerHTML = foot || '';
  modal.classList.add('open');
}
function closeModal() { if (impAbort) { impAbort.abort(); impAbort = null; } modal.classList.remove('open', 'multi'); if (imp.raf) { cancelAnimationFrame(imp.raf); imp.raf = 0; } }
$('pclose').onclick = closeModal;
modal.addEventListener('click', e => { if (e.target.dataset.close !== undefined || e.target === modal) closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && modal.classList.contains('open')) closeModal(); });

/* ---------- city generator ---------- */
const city = { open: false, params: null, preview: [], stats: null, dirty: false, raf: 0 };
const CITY_LS = 'bz-city-params';
const CITY_FIELDS = [
  ['seed', 'seed', 'number', 1, 1e6], ['cells', 'cells (0=fit)', 'number', 1, 40],
  ['lot', 'lot m', 'number', 1, 120], ['street', 'street m', 'number', 1, 60],
  ['alley', 'alley m', 'number', .5, 12], ['perLot', 'per lot', 'number', 1, 4],
  ['inset', 'inset m', 'number', .5, 8], ['density', 'density', 'range', .05, 1],
  ['heightScale', 'height ×', 'range', .1, 2.5]
];
const CITY_CHECKS = [
  ['autoModel', 'auto models', 'Pick a building model for each block from the catalogue, by distance from the center.'],
  ['defaultSize', 'default size', 'Size every building with its model\'s intended width, depth and height (scaled down to fit its lot).'],
  ['keepExisting', 'keep blocks', 'Keep the blocks already on the map and place new buildings around them. Off = the city replaces every block.']
];

function cityParam1(k) {
  const out = { ...CITY_DEFAULTS, keepExisting: true };
  try { Object.assign(out, JSON.parse(localStorage.getItem(CITY_LS) || '{}')); } catch {}
  return out;
}

function cityMount() {
  const el = document.createElement('div');
  el.id = 'city';
  el.innerHTML = `<header><h2>City generator</h2><button id="cityx" title="Close">✕</button></header><div class="body">
      ${CITY_FIELDS.map(([k, label, type, step, max]) => `<div class="row"><label>${label}</label><input data-cp="${k}" type="${type}" step="${step}" min="0" max="${max}"><span class="val" data-cpv="${k}"></span></div>`).join('')}
      ${CITY_CHECKS.map(([k, label, hint]) => `<div class="row"><label data-hint="${hint}">${label}</label><input data-cp="${k}" type="checkbox" style="flex:0" data-hint="${hint}"></div>`).join('')}
      <div class="row"><button id="citydice" style="flex:1" title="New random seed">🎲 New seed</button></div>
      <div class="hintline">Live preview (ghost blocks). Streets are generated as road blocks; buildings fill the lots and never overlap. <b>Apply</b> writes the result (undo-able).</div>
    </div><div class="foot"><span id="citystat"></span><button id="cityapply" class="primary">Apply</button></div>`;
  document.body.appendChild(el);
  el.querySelectorAll('[data-cp]').forEach(inp => inp.addEventListener('input', () => {
    const k = inp.dataset.cp;
    const v = inp.type === 'checkbox' ? inp.checked : inp.type === 'range' ? +inp.value : clamp(+inp.value || 0, 0, 1e4);
    city.params[k] = v;
    citySyncLabels();
    try { localStorage.setItem(CITY_LS, JSON.stringify(city.params)); } catch {}
    cityQueue();
  }));
  $('cityx').onclick = cityClose;
  $('cityapply').onclick = cityApply;
  $('citydice').onclick = () => { city.params.seed = Math.floor(Math.random() * 1e6); $('city').querySelector('[data-cp="seed"]').value = city.params.seed; cityQueue(); };
  return el;
}

function citySyncLabels() {
  const el = $('city');
  if (!el) return;
  for (const [k] of CITY_FIELDS) el.querySelector(`[data-cpv="${k}"]`).textContent = String(city.params[k]);
}

function cityFill() {
  const el = $('city');
  for (const [k] of CITY_FIELDS) el.querySelector(`[data-cp="${k}"]`).value = city.params[k];
  for (const [k] of CITY_CHECKS) el.querySelector(`[data-cp="${k}"]`).checked = !!city.params[k];
  citySyncLabels();
}

function cityQueue() {
  if (city.raf) return;
  city.raf = requestAnimationFrame(() => { city.raf = 0; if (city.open) cityRegen(); });
}

function cityRegen() {
  const p = city.params;
  const avoid = p.keepExisting ? S.map.blocks.map(b => {
    const [x0, x1, z0, z1] = blockExtents(b);
    return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 };
  }) : [];
  const out = generateCity({ ...p, size: S.map.size, avoid, cells: Math.max(0, Math.round(p.cells) || 0) }, BUILDING_MODELS);
  city.preview = out.blocks;
  city.stats = out.stats;
  city.dirty = true;
  const st = out.stats;
  $('citystat').textContent = `${st.buildings} buildings · ${st.roads} roads · ${st.cells}×${st.cells} grid`;
}

function cityOpen() {
  if (!city.params) city.params = cityParam1();
  if (!city.el) city.el = cityMount();
  city.el.classList.add('open');
  city.open = true;
  cityFill();
  cityRegen();
}

function cityClose() {
  city.open = false;
  city.preview = [];
  city.dirty = true;
  if (city.el) city.el.classList.remove('open');
}

function cityApply() {
  if (!city.preview.length) return;
  snapshot();
  const blocks = city.preview.map(b => ({ ...b }));
  S.map.blocks = city.params.keepExisting ? S.map.blocks.concat(blocks) : blocks;
  resampleTerrain();
  markDirty();
  toast(`City applied: ${blocks.filter(b => b.kind === 'building').length} buildings, ${blocks.length} blocks`);
  cityClose();
}

let previewMesh = null;
const PREV_MAT = new THREE.MeshLambertMaterial({ transparent: true, opacity: .55, depthWrite: false });
function syncPreview() {
  if (previewMesh) { world.remove(previewMesh); previewMesh.dispose(); previewMesh = null; }
  const list = city.preview;
  if (!list.length) return;
  previewMesh = new THREE.InstancedMesh(BOX_GEO, PREV_MAT, list.length);
  previewMesh.frustumCulled = false;
  for (let i = 0; i < list.length; i++) {
    const b = list[i], y0 = blockBase(b), h = Math.max((b.h ?? .06), .02);
    _p.set(b.x, y0 + h / 2, b.z);
    _q.setFromAxisAngle(_up, -(b.rot || 0) * DEG);
    _sc.set(Math.max(b.w, .02), h, Math.max(b.d, .02));
    _m4.compose(_p, _q, _sc);
    previewMesh.setMatrixAt(i, _m4);
    previewMesh.setColorAt(i, _col.setHex(b.kind === 'building' ? 0xc8d8ea : b.kind === 'water' ? 0x4f8fb8 : 0x6d7887));
  }
  previewMesh.instanceMatrix.needsUpdate = true;
  if (previewMesh.instanceColor) previewMesh.instanceColor.needsUpdate = true;
  world.add(previewMesh);
}

/* ---------- save / load ---------- */
$('mname').addEventListener('input', e => { S.map.name = e.target.value; markDirty(); });
$('msize').addEventListener('change', e => { S.map.size = clamp(+e.target.value || 150, 20, 2000); markDirty(); fitView(); cityQueue(); });
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
$('btn-play').onclick = () => location.href = '/';
$('btn-city').onclick = cityOpen;
$('btn-save').onclick = () => save();
$('btn-playmap').onclick = playThisMap;

async function save() {
  const id = S.id || slug(S.map.name);
  try {
    say('Saving…');
    const res = await api('/api/maps/' + encodeURIComponent(id), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data())
    });
    S.id = id; S.dirty = false; document.title = 'Block Zombies map editor';
    say(`Saved "${res.map.name}" → maps/${id}.json`);
    return true;
  } catch (e) { say('Save failed: ' + e.message); toast('Save failed: ' + e.message); return false; }
}

/* save the current map, make it the active map the game loads, then open the game */
async function playThisMap() {
  if (!S.id || S.dirty) { if (!await save()) return; }
  const id = S.id;
  try {
    say('Setting active map…');
    await api('/api/active', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    S.active = id;
    location.href = '/';
  } catch (e) {
    say('Play failed: ' + e.message);
    toast('Play failed: ' + e.message);
  }
}

async function loadMapId(id) {
  const m = await api('/api/maps/' + encodeURIComponent(id));
  S.id = id;
  Object.assign(S.map, {
    name: m.name, size: m.size, origin: m.origin || null,
    blocks: m.blocks || [], playerSpawns: m.playerSpawns || [], zombieSpawns: m.zombieSpawns || [], itemSpawns: m.itemSpawns || [], terrain: m.terrain || null
  });
  S.sel = null; S.selKind = null; S.dirty = false; S.undo = []; S.redo = [];
  $('mname').value = S.map.name; $('msize').value = S.map.size;
  document.title = 'Block Zombies map editor';
  fitView(); renderInsp();
  if (city.open) cityRegen();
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
const FIELD_HINTS = {
  weapons: {
    name: 'Display name shown in the HUD.',
    damage: 'Damage per bullet (or per pellet).',
    rate: 'Shots per second.',
    pellets: 'Bullets fired per shot (1 = single bullet).',
    spread: 'Aim cone in radians (0 = perfect accuracy).',
    range: 'Maximum hit distance in meters.',
    auto: 'Hold fire to keep shooting.',
    infinite: 'Never consumes or requires ammo.',
    startAmmo: 'Ammo in the magazine when the weapon is first picked up.',
    maxAmmo: 'Maximum reserve ammo.',
    adsTime: 'Seconds to aim down sights.',
    color: 'Weapon body color.',
    len: 'Barrel length in meters.',
    pitch: 'Muzzle kick / recoil in degrees.',
    model: 'Optional 3D model id.',
    projectile: 'Fire a projectile instead of a hitscan ray.',
    projectileSpeed: 'Projectile speed in m/s.',
    projectileGravity: 'Projectile gravity drop.',
    radius: 'Explosion radius in meters.',
    homing: 'Projectile homing strength.',
    place: 'Firing this weapon places a barricade in the world instead of shooting.',
    placeRange: 'Maximum placement distance in meters.',
    hp: 'Barricade health.',
    thorns: 'Damage a zombie takes each time it melees this barricade.',
    w: 'Barricade width in meters.',
    d: 'Barricade thickness in meters.',
    h: 'Barricade height in meters.',
    melee: 'Swing at everything in a cone in front of the player instead of shooting.',
    arc: 'Melee cone width in degrees (110 = 55 degrees each side of the crosshair).',
    knockback: 'Meters of knockback per melee hit.',
    stun: 'Seconds a melee hit stuns a zombie (it cannot move or attack).'
  },
  zombies: {
    hp: 'Health multiplier relative to the base zombie.',
    speed: 'Movement speed multiplier.',
    damage: 'Damage per hit to the player.',
    scale: 'Model scale.',
    score: 'Points awarded on kill.',
    dropMult: 'Drop chance multiplier.',
    color: 'Body color.',
    minWave: 'First wave this type can spawn.',
    weight: 'Base spawn weight (relative to other types).',
    weightPerWave: 'Spawn weight added per wave.',
    maxWeight: 'Cap for the spawn weight.',
    model: '3D model id.',
    fly: 'Flying zombie.',
    altMin: 'Minimum cruise altitude in meters.',
    altMax: 'Maximum cruise altitude in meters.',
    diveAlt: 'Altitude while diving at the player.',
    climbMin: 'Minimum seconds to climb to cruise altitude.',
    climbMax: 'Maximum seconds to climb to cruise altitude.',
    wing: 'Wing color.',
    beak: 'Beak color.',
    mane: 'Mane color.',
    behavior: 'AI behavior id (e.g. charge).',
    chargeDelay: 'Seconds of wind-up before a charge.',
    chargeDuration: 'Seconds a charge lasts.',
    chargeRange: 'Distance in meters that triggers a charge.',
    chargeSpeed: 'Movement speed during a charge.',
    cooldown: 'Seconds between attacks.',
    fleeDistance: 'Distance in meters at which it starts fleeing.',
    fleeJitter: 'Random offset added to flee direction.',
    fleeSpeed: 'Movement speed while fleeing.',
    headHeight: 'Head height offset in meters.',
    hitWidth: 'Hitbox width in meters.',
    hitHeight: 'Hitbox height in meters.',
    hitDepth: 'Hitbox depth in meters.',
    hitRange: 'Melee reach in meters.'
  },
  pickups: {
    type: 'Pickup kind: health, ammo, powerup, upgrade or weapon.',
    label: 'Text shown in the HUD and on the pickup.',
    color: 'Pickup color.',
    amount: 'Health or ammo restored.',
    ammo: 'Flat ammo granted.',
    fraction: 'Fraction of the ammo reserve refilled (0.5 = 50%).',
    duration: 'Effect duration in seconds.',
    effect: 'Effect id applied on pickup.',
    mult: 'Damage multiplier while active.',
    slow: 'Time scale while slowed (0.35 = 35% speed).',
    gravity: 'Gravity applied during the effect.',
    jump: 'Jump strength applied during the effect.',
    pct: 'Stat increase as a fraction (0.05 = +5%).',
    stat: 'Stat modified by the upgrade (health, drop, speed...).',
    target: 'Zombie type targeted by the effect.',
    weapon: 'Weapon granted or refilled by the pickup.'
  },
  drops: {
    baseChance: 'Chance per killed zombie to drop anything.',
    lifetime: 'Seconds a dropped pickup stays on the ground.',
    item: 'Pickup id from the Pickups panel.',
    weight: 'Relative drop weight.',
    minWave: 'First wave this drop can appear.'
  }
};
$('btn-items').onclick = openItems;
async function openItems() {
  try { S.items = await api('/api/items'); } catch (e) { return toast('Cannot load items: ' + e.message); }
  const IT = JSON.parse(JSON.stringify(S.items));
  modal.classList.add('open', 'multi');
  $('pbody').onclick = null;
  $('multi-title').textContent = 'Items & drops (items/)';
  $('multi-foot').innerHTML = `<span id="itstatus" style="margin-right:10px;opacity:.7;font-size:12px"></span>
    <button id="multi-close">Close</button><button id="multi-save" class="primary">Save items</button>`;
  const root = $('multi-panels');
  $('multi-close').onclick = closeModal;

  const collapsedCards = new Set();
  const collapsedPanels = new Set();

  function addPanel(title, width) {
    const p = document.createElement('div');
    p.className = 'panel';
    p.style.width = width + 'px';
    p.innerHTML = `<header><button class="tog" title="Collapse / expand panel">▾</button><h2>${title}</h2></header><div class="body"></div>`;
    root.appendChild(p);
    const tog = p.querySelector('.tog');
    const sync = () => {
      const c = collapsedPanels.has(title);
      p.classList.toggle('collapsed', c);
      tog.textContent = c ? '▸' : '▾';
    };
    const flip = () => { collapsedPanels.has(title) ? collapsedPanels.delete(title) : collapsedPanels.add(title); sync(); };
    tog.onclick = flip;
    p.querySelector('header').onclick = e => { if (e.target.tagName !== 'BUTTON') flip(); };
    sync();
    return p.querySelector('.body');
  }

  function card(items, key, delFn, hints = {}, pid = '') {
    const d = document.createElement('div');
    d.className = 'card';
    const cid = pid + '/' + key;
    const head = document.createElement('div');
    head.className = 'chead';
    const tog = document.createElement('button');
    tog.className = 'tog';
    tog.title = 'Collapse / expand';
    const syncTog = () => {
      const c = collapsedCards.has(cid);
      d.classList.toggle('collapsed', c);
      tog.textContent = c ? '▸' : '▾';
    };
    tog.onclick = () => { collapsedCards.has(cid) ? collapsedCards.delete(cid) : collapsedCards.add(cid); syncTog(); };
    head.onclick = e => { if (e.target === head) tog.onclick(); };
    const nameInp = document.createElement('input');
    nameInp.value = key;
    nameInp.dataset.hint = 'Unique id used by drops, spawns and code. Letters, digits and _ only.';
    nameInp.onchange = () => {
      const nk = nameInp.value.trim().replace(/[^a-zA-Z0-9_]/g, '_');
      if (!nk || nk === key) { nameInp.value = key; return; }
      if (items[nk]) { nameInp.value = key; toast('key "' + nk + '" already exists'); return; }
      items[nk] = items[key];
      delete items[key];
      IT.drops.table.forEach(r => { if (r.item === key) r.item = nk; });
      if (collapsedCards.delete(cid)) collapsedCards.add(pid + '/' + nk);
      renderAll();
    };
    const del = document.createElement('button');
    del.className = 'danger'; del.textContent = '✕';
    del.onclick = () => { delFn(key); renderAll(); };
    head.append(tog, nameInp, del);
    d.appendChild(head);
    const obj = items[key];
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const k of Object.keys(obj)) {
      const lab = document.createElement('label');
      const hint = hints[k];
      const txt = document.createElement('span');
      txt.textContent = k;
      if (hint) { txt.dataset.hint = hint; lab.dataset.hint = hint; txt.className = 'hinttip'; }
      lab.appendChild(txt);
      let inp;
      if (typeof obj[k] === 'boolean') { inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = obj[k]; }
      else if (typeof obj[k] === 'number') { inp = document.createElement('input'); inp.type = 'number'; inp.step = 'any'; inp.value = obj[k]; }
      else if (k === 'target') {
        inp = document.createElement('select');
        for (const zk of Object.keys(IT.zombies)) {
          const o = document.createElement('option');
          o.value = zk; o.textContent = zk; o.selected = obj[k] === zk;
          inp.appendChild(o);
        }
      }
      else if (k === 'weapon') {
        inp = document.createElement('select');
        for (const wk of Object.keys(IT.weapons)) {
          const o = document.createElement('option');
          o.value = wk; o.textContent = wk; o.selected = obj[k] === wk;
          inp.appendChild(o);
        }
        inp.onchange = () => obj[k] = inp.value;
      }
      else if (k === 'color' || /colou?r$/i.test(k) || k === 'mane' || k === 'wing' || k === 'beak') { inp = document.createElement('input'); inp.type = 'color'; inp.value = obj[k]; }
      else { inp = document.createElement('input'); inp.value = obj[k]; }
      if (hint) inp.dataset.hint = hint;
      inp.oninput = () => {
        if (inp.type === 'checkbox') obj[k] = inp.checked;
        else if (inp.type === 'number') obj[k] = +inp.value;
        else obj[k] = inp.value;
      };
      lab.appendChild(inp); grid.appendChild(lab);
    }
    d.appendChild(grid);
    syncTog();
    return d;
  }

  function renderDrops(body, pid = 'drops') {
    body.innerHTML = `<div class="grid"><label data-hint="${FIELD_HINTS.drops.baseChance}"><span class="hinttip" data-hint="${FIELD_HINTS.drops.baseChance}">baseChance</span><input id="dc" type="number" step=".01" value="${IT.drops.baseChance}"></label>
      <label data-hint="${FIELD_HINTS.drops.lifetime}"><span class="hinttip" data-hint="${FIELD_HINTS.drops.lifetime}">lifetime (s)</span><input id="dl" type="number" value="${IT.drops.lifetime}"></label></div>
      <div id="drows" style="margin-top:10px"></div>`;
    const drows = body.querySelector('#drows');
    IT.drops.table.forEach((row, i) => {
      const r = document.createElement('div');
      r.className = 'droprow';
      r.innerHTML = `<select data-hint="${FIELD_HINTS.drops.item}">${Object.keys(IT.pickups).map(k => `<option ${row.item === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
        <input type="number" value="${row.weight ?? 1}" data-hint="${FIELD_HINTS.drops.weight}">
        <input type="number" value="${row.minWave ?? 0}" data-hint="${FIELD_HINTS.drops.minWave}">
        <button class="danger">✕</button>`;
      const [sel, w, mw, del] = r.querySelectorAll('select,input,button');
      sel.onchange = () => row.item = sel.value;
      w.oninput = () => row.weight = +w.value;
      mw.oninput = () => row.minWave = +mw.value;
      del.onclick = () => { IT.drops.table.splice(i, 1); renderAll(); };
      drows.appendChild(r);
    });
    const add = document.createElement('button');
    add.textContent = '+ drop row';
    add.onclick = () => { IT.drops.table.push({ item: Object.keys(IT.pickups)[0], weight: 5 }); renderAll(); };
    drows.appendChild(add);
    body.querySelector('#dc').oninput = e => IT.drops.baseChance = +e.target.value;
    body.querySelector('#dl').oninput = e => IT.drops.lifetime = +e.target.value;
  }

  function renderList(body, items, addFn, hints = {}, pid = '') {
    for (const key of Object.keys(items)) body.appendChild(card(items, key, k => delete items[k], hints, pid));
    const add = document.createElement('button');
    add.textContent = '+ new';
    add.onclick = () => { addFn(); renderAll(); };
    body.appendChild(add);
  }

  function renderAll() {
    root.innerHTML = '';
    renderDrops(addPanel('Drops', 300), 'drops');
    renderList(addPanel('Pickups', 360), IT.pickups, () => {
      let n = 1; while (IT.pickups['new_item' + n]) n++;
      IT.pickups['new_item' + n] = { type: 'health', amount: 25, color: '#ffaa33', label: 'New item' };
    }, FIELD_HINTS.pickups, 'pickups');
    renderList(addPanel('Zombies', 400), IT.zombies, () => {
      let n = 1; while (IT.zombies['new_zombie' + n]) n++;
      IT.zombies['new_zombie' + n] = { hp: 1, speed: 1, damage: 8, scale: 1, score: 60, dropMult: 1, color: '#7aa35c', minWave: 1, weight: 0.05, weightPerWave: 0.02, maxWeight: 0.2 };
    }, FIELD_HINTS.zombies, 'zombies');
    renderList(addPanel('Weapons', 460), IT.weapons, () => {
      let n = 1; while (IT.weapons['new_weapon' + n]) n++;
      IT.weapons['new_weapon' + n] = { name: 'New weapon', damage: 20, rate: 5, pellets: 1, spread: .02, range: 50, auto: false, infinite: false, startAmmo: 60, maxAmmo: 180, adsTime: .2, color: '#cccccc', len: .6, pitch: 250 };
    }, FIELD_HINTS.weapons, 'weapons');
  }
  renderAll();

  $('multi-save').onclick = async () => {
    try {
      await api('/api/items', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(IT) });
      S.items = IT;
      $('itstatus').textContent = 'Saved';
      toast('items/ saved');
      renderInsp();
    } catch (e) { $('itstatus').textContent = 'Error: ' + e.message; }
  };
}

/* ---------- OSM import ---------- */
const imp = { z: 15, rot: 0, center: null, rect: null, mode: 'new', drag: null, pan: null, canvas: null, ctx: null, raf: 0, tiles: new Map(), sizeM: 0 };
const IMP_MAX_M = 1200, IMP_MIN_M = 40;
const TILE = 256;
const lon2px = (lon, z) => (lon + 180) / 360 * Math.pow(2, z) * TILE;
const lat2px = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * Math.pow(2, z) * TILE; };
const px2lon = (px, z) => px / (Math.pow(2, z) * TILE) * 360 - 180;
const px2lat = (py, z) => { const n = Math.PI - 2 * Math.PI * py / (Math.pow(2, z) * TILE); return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); };
const mpp = (lat, z) => 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z);

/* selection = geo {lat, lon, size(m)} + imp.rot (deg); drawn as a rotated square on the tile map */
function impOrigin() {
  const c = imp.canvas;
  return [lon2px(imp.center.lon, imp.z) - c.width / 2, lat2px(imp.center.lat, imp.z) - c.height / 2];
}
const IMP_CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
function impCellPx() {
  const r = imp.rect; if (!r) return null;
  const [ox, oy] = impOrigin();
  const half = r.size / mpp(r.lat, imp.z) / 2;
  return { cx: lon2px(r.lon, imp.z) - ox, cy: lat2px(r.lat, imp.z) - oy, half, rot: imp.rot || 0 };
}
function impCornerPx(p, sx, sy) {
  const [dx, dz] = rot2(sx * p.half, sy * p.half, p.rot);
  return [p.cx + dx, p.cy + dz];
}
function impRotHandlePx(p) {
  const [dx, dz] = rot2(0, -p.half - 22, p.rot);
  return [p.cx + dx, p.cy + dz];
}
function impToLocal(p, sx, sy) { return unrot2(sx - p.cx, sy - p.cy, p.rot); }
function impMaxSidePx(lat = imp.center.lat) { return IMP_MAX_M / mpp(lat, imp.z); }
function impRectFromPx(sx, sy, side) {
  side = Math.min(side, impMaxSidePx(px2lat(sy, imp.z)));
  const lat = px2lat(sy + side / 2, imp.z), lon = px2lon(sx + side / 2, imp.z);
  return { lat, lon, size: side * mpp(lat, imp.z) };
}
function impHandleAt(sx, sy) {
  const p = impCellPx();
  if (!p || imp.mode !== 'select') return null;
  const [rx, ry] = impRotHandlePx(p);
  if (Math.hypot(sx - rx, sy - ry) < 9) return { rot: true };
  for (const [csx, csy] of IMP_CORNERS) {
    const [hx, hy] = impCornerPx(p, csx, csy);
    if (Math.abs(sx - hx) < 9 && Math.abs(sy - hy) < 9) return { corner: true, csx, csy };
  }
  const [lx, lz] = impToLocal(p, sx, sy);
  if (Math.abs(lx) <= p.half && Math.abs(lz) <= p.half) return { inside: true };
  return null;
}
function impSetRot(deg) {
  imp.rot = ((Math.round(deg) % 360) + 360) % 360;
  const r = $('improt'), val = $('improtv');
  if (r) r.value = imp.rot;
  if (val) val.value = imp.rot;
}
function impUpdateInfo() {
  const r = imp.rect;
  if (!r) { imp.sizeM = 0; $('impinfo').textContent = 'Select an area'; $('impdo').disabled = true; return; }
  imp.sizeM = Math.round(r.size);
  const tooBig = imp.sizeM > IMP_MAX_M, tooSmall = imp.sizeM < IMP_MIN_M;
  $('impinfo').textContent = tooBig ? `${imp.sizeM} m is too large (max ${IMP_MAX_M} m) — zoom in`
    : tooSmall ? `${imp.sizeM} m is too small (min ${IMP_MIN_M} m) — zoom out`
    : `${imp.sizeM} m × ${imp.sizeM} m · ${imp.rot}° — ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}`;
  $('impdo').disabled = tooBig || tooSmall;
}
function syncImpTools() { for (const b of document.querySelectorAll('.imptool')) b.classList.toggle('on', b.dataset.imptool === imp.mode); }
function syncImpZoom() { const s = $('impzoom'); if (!s) return; s.value = imp.z; $('impzoomval').textContent = imp.z; }
function impSetZoom(nz, pivotX, pivotY) {
  nz = clamp(Math.round(nz), 3, 19);
  if (nz === imp.z) { syncImpZoom(); return; }
  const c = imp.canvas;
  const px = pivotX == null ? c.width / 2 : pivotX;
  const py = pivotY == null ? c.height / 2 : pivotY;
  const [ox, oy] = impOrigin();
  const latAt = px2lat(py + oy, imp.z), lonAt = px2lon(px + ox, imp.z);
  imp.z = nz;
  imp.center = {
    lon: px2lon(lon2px(lonAt, nz) - px + c.width / 2, nz),
    lat: px2lat(lat2px(latAt, nz) - py + c.height / 2, nz)
  };
  syncImpZoom();
  impUpdateInfo();
}

$('btn-osm').onclick = () => openImport();
function openImport() {
  const o = S.map.origin;
  imp.center = o ? { lat: o.lat, lon: o.lon } : (JSON.parse(localStorage.getItem('bz-import-center') || 'null') || { lat: 48.8566, lon: 2.3522 });
  imp.rect = null; imp.drag = null; imp.tiles.clear();
  openModal('Import square from OpenStreetMap',
    `<div id="imp-search"><input id="impq" placeholder="Search place, address, city…"><button id="impgo">Search</button>
      <button id="impfit">Reset zoom</button></div>
     <div id="imp-wrap"><canvas id="imp" width="760" height="480"></canvas>
       <div id="imp-tools"><button class="imptool" data-imptool="select">✥ Select / move</button><button class="imptool on" data-imptool="new">▭ New square</button></div>
       <div id="imp-zoombar"><button id="impzoomout" title="Zoom out">−</button><input id="impzoom" type="range" min="3" max="19" step="1" value="15"><button id="impzoomin" title="Zoom in">+</button><span id="impzoomval">15</span></div>
       <div id="geo" style="display:none"></div></div>
     <div class="row" style="margin-top:8px"><label>New map name</label><input id="impname" placeholder="Imported square"></div>
     <div class="row"><label>Rotation</label><input id="improt" type="range" min="0" max="359" step="1" value="0" style="flex:1;padding:0;background:transparent;border:0"><input id="improtv" type="number" min="0" max="359" step="5" style="width:64px"><span style="opacity:.6">°</span></div>
     <div class="row"><label>Allow large rotated area</label><input id="impbig" type="checkbox"><span style="opacity:.6">map data up to 2000 m</span></div>
     <div class="row"><label>Accurate buildings</label><input id="impblosm" type="checkbox"><span style="opacity:.6">Blender + Blosm (slower, roof shapes & real heights)</span></div>
     <div class="row"><label>From file</label><input id="impfile" type="file" accept=".json,application/json"></div>
     <div class="hintline">New square: drag on the map. Select: drag the square to move, drag a corner to resize, drag the circle to rotate. Wheel / slider zooms, right-drag pans. Brown = buildings, gray = streets.</div>
     <div class="hintline">The tilted square is the territory that gets imported — it becomes upright in the new map (streets aligned with the arena axes).</div>
     <div class="hintline" style="opacity:.5">Imports become a new map — nothing is overwritten until you Save. File input accepts Overpass/Overpass Turbo JSON exports. Map data © OpenStreetMap contributors</div>`,
    `<span class="spacer" id="impinfo">Select an area</span><button data-close>Cancel</button>
     <button id="impdo" class="primary" disabled>Import this square</button>`);

  imp.canvas = $('imp'); imp.ctx = imp.canvas.getContext('2d');
  const c = imp.canvas;
  c.width = clamp(Math.round(innerWidth * .74), 480, 1120);
  c.height = clamp(Math.round(innerHeight * .62), 320, 700);
  imp.z = 15; imp.mode = 'new';
  impSetRot(+localStorage.getItem('bz-import-rot') || 0);
  $('impbig').checked = localStorage.getItem('bz-import-big') === '1';
  $('impblosm').checked = localStorage.getItem('bz-import-blosm') === '1';
  localStorage.setItem('bz-import-center', JSON.stringify(imp.center));
  syncImpTools(); syncImpZoom(); impUpdateInfo();

  $('impzoomin').onclick = () => impSetZoom(imp.z + 1);
  $('impzoomout').onclick = () => impSetZoom(imp.z - 1);
  $('impzoom').oninput = e => impSetZoom(+e.target.value);
  $('improt').oninput = e => { impSetRot(+e.target.value); impUpdateInfo(); };
  $('improtv').oninput = e => { impSetRot(+e.target.value); impUpdateInfo(); };
  $('impbig').onchange = e => { localStorage.setItem('bz-import-big', e.target.checked ? '1' : '0'); impUpdateInfo(); };
  $('impblosm').onchange = e => { localStorage.setItem('bz-import-blosm', e.target.checked ? '1' : '0'); impUpdateInfo(); };
  for (const b of document.querySelectorAll('.imptool')) b.onclick = () => { imp.mode = b.dataset.imptool; syncImpTools(); };

  c.addEventListener('pointerdown', e => {
    try { c.setPointerCapture(e.pointerId); } catch {}
    if (e.button === 2 || e.button === 1) { imp.pan = { x: e.offsetX, y: e.offsetY, c: { ...imp.center } }; return; }
    if (e.button !== 0) return;
    const hit = impHandleAt(e.offsetX, e.offsetY);
    if (imp.mode === 'select' && hit) {
      if (hit.rot) { imp.drag = { type: 'rotate' }; return; }
      if (hit.corner) { imp.drag = { type: 'resize', csx: hit.csx, csy: hit.csy, orig: { ...imp.rect } }; return; }
      const [ox, oy] = impOrigin();
      imp.drag = {
        type: 'move', orig: { ...imp.rect },
        lat0: px2lat(e.offsetY + oy, imp.z), lon0: px2lon(e.offsetX + ox, imp.z)
      };
      return;
    }
    const [ox, oy] = impOrigin();
    imp.drag = { type: 'create', ax: e.offsetX + ox, ay: e.offsetY + oy };
    imp.rect = null;
    impUpdateInfo();
  });

  c.addEventListener('pointermove', e => {
    if (imp.pan) {
      const dx = e.offsetX - imp.pan.x, dy = e.offsetY - imp.pan.y;
      const px = lon2px(imp.pan.c.lon, imp.z) - dx, py = lat2px(imp.pan.c.lat, imp.z) - dy;
      imp.center = { lon: px2lon(px, imp.z), lat: px2lat(py, imp.z) };
      return;
    }
    const d = imp.drag;
    if (!d) {
      const hit = impHandleAt(e.offsetX, e.offsetY);
      c.style.cursor = imp.mode !== 'select' ? 'crosshair'
        : !hit ? 'default' : hit.inside ? 'move' : hit.rot ? 'grab' : 'nwse-resize';
      return;
    }
    const [ox, oy] = impOrigin();
    if (d.type === 'create') {
      const bx = e.offsetX + ox, by = e.offsetY + oy;
      const side = Math.max(Math.abs(bx - d.ax), Math.abs(by - d.ay), 4);
      const sx = bx < d.ax ? d.ax - side : d.ax, sy = by < d.ay ? d.ay - side : d.ay;
      imp.rect = impRectFromPx(sx, sy, side);
      impUpdateInfo();
    } else if (d.type === 'resize') {
      const half0 = d.orig.size / mpp(d.orig.lat, imp.z) / 2;
      const cx0 = lon2px(d.orig.lon, imp.z) - ox, cy0 = lat2px(d.orig.lat, imp.z) - oy;
      const [lx, lz] = unrot2(e.offsetX - cx0, e.offsetY - cy0, imp.rot);
      const ax = -d.csx * half0, az = -d.csy * half0;
      const dx = lx - ax, dz = lz - az;
      const half = Math.min(Math.max(Math.abs(dx), Math.abs(dz), 2) / 2, impMaxSidePx(d.orig.lat) / 2);
      const ncx = ax + (dx < 0 ? -1 : 1) * half, ncz = az + (dz < 0 ? -1 : 1) * half;
      const [gx, gz] = rot2(ncx, ncz, imp.rot);
      const lat = px2lat(cy0 + gz, imp.z), lon = px2lon(cx0 + gx, imp.z);
      imp.rect = { lat, lon, size: half * 2 * mpp(lat, imp.z) };
      impUpdateInfo();
    } else if (d.type === 'move') {
      imp.rect = {
        lat: d.orig.lat + (px2lat(e.offsetY + oy, imp.z) - d.lat0),
        lon: d.orig.lon + (px2lon(e.offsetX + ox, imp.z) - d.lon0),
        size: d.orig.size
      };
      impUpdateInfo();
    } else if (d.type === 'rotate') {
      const p = impCellPx();
      if (!p) return;
      let deg = Math.atan2(e.offsetY - p.cy, e.offsetX - p.cx) / DEG + 90;
      if (!e.altKey) deg = Math.round(deg / 5) * 5;
      impSetRot(deg);
      impUpdateInfo();
    }
  });

  c.addEventListener('pointerup', () => {
    imp.pan = null;
    const d = imp.drag; imp.drag = null;
    if (d && d.type === 'create') { imp.mode = 'select'; syncImpTools(); impUpdateInfo(); }
  });

  c.addEventListener('wheel', e => {
    e.preventDefault();
    impSetZoom(imp.z + (e.deltaY < 0 ? 1 : -1), e.offsetX, e.offsetY);
  }, { passive: false });
  c.addEventListener('contextmenu', e => e.preventDefault());

  $('impfit').onclick = () => impSetZoom(15);
  $('impdo').onclick = doImport;  $('impfile').onchange = async e => {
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
        imp.rect = null;
        impSetZoom(16);
        impUpdateInfo();
        geo.style.display = 'none';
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
  const tileRange = () => [[Math.floor(ox / TILE), Math.floor((ox + c.width) / TILE)], [Math.floor(oy / TILE), Math.floor((oy + c.height) / TILE)]];
  const drawTiles = () => {
    const [[x0, x1], [y0, y1]] = tileRange();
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
  };
  drawTiles();

  const p = impCellPx();
  if (p) {
    const squarePath = () => {
      g.beginPath();
      IMP_CORNERS.forEach(([sx, sy], i) => {
        const [hx, hy] = impCornerPx(p, sx, sy);
        i ? g.lineTo(hx, hy) : g.moveTo(hx, hy);
      });
      g.closePath();
    };
    // dim everywhere, then redraw tiles inside the (rotated) selection
    g.fillStyle = 'rgba(8,12,18,.55)';
    g.fillRect(0, 0, c.width, c.height);
    g.save(); squarePath(); g.clip(); drawTiles(); g.restore();

    g.strokeStyle = '#7fd0ff'; g.lineWidth = 2; squarePath(); g.stroke();
    g.fillStyle = '#7fd0ff';
    for (const [sx, sy] of IMP_CORNERS) { const [hx, hy] = impCornerPx(p, sx, sy); g.fillRect(hx - 4, hy - 4, 8, 8); }
    if (imp.mode === 'select') {
      const [tx, ty] = impCornerPx(p, 0, -1);
      const [rx, ry] = impRotHandlePx(p);
      g.strokeStyle = 'rgba(127,208,255,.6)'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(tx, ty); g.lineTo(rx, ry); g.stroke();
      g.fillStyle = '#7fd0ff'; g.beginPath(); g.arc(rx, ry, 5.5, 0, 6.2832); g.fill();
      g.fillStyle = '#0f131a'; g.beginPath(); g.arc(rx, ry, 2, 0, 6.2832); g.fill();
    }
    const label = `${Math.round(imp.rect.size)} m · ${imp.rot}°`;
    g.font = 'bold 11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const tw = g.measureText(label).width + 12;
    g.fillStyle = 'rgba(8,12,18,.8)';
    g.fillRect(p.cx - tw / 2, p.cy - 9, tw, 18);
    g.fillStyle = '#cfe8ff'; g.fillText(label, p.cx, p.cy + 1);
  }
}

function importRotation() {
  const deg = imp.rot || 0;
  localStorage.setItem('bz-import-rot', deg);
  return deg;
}

function importAllowBig() {
  return localStorage.getItem('bz-import-big') === '1';
}

function rotateImported(m, deg) {
  if (m.terrain) m.terrain.rot = r2((((m.terrain.rot || 0) + deg) % 360 + 360) % 360);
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

function clipImported(m, half) {
  const overlaps = b => { const [x0, x1, z0, z1] = blockExtents(b); return x0 < half && x1 > -half && z0 < half && z1 > -half; };
  m.blocks = (m.blocks || []).filter(overlaps);
  for (const k of ['playerSpawns', 'zombieSpawns', 'itemSpawns'])
    m[k] = (m[k] || []).filter(s => Math.abs(s.x) <= half && Math.abs(s.z) <= half);
  m.size = Math.round(half * 2);
  return m;
}

function applyImported(m, name) {
  snapshot();
  S.id = null;
  S.map.name = name;
  S.map.blocks = m.blocks;
  S.map.size = m.size;
  S.map.origin = m.origin;
  S.map.terrain = m.terrain || null;
  resampleTerrain();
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
  const lat = r.lat, lon = r.lon;
  const size = Math.min(Math.round(r.size), IMP_MAX_M);
  if (size < IMP_MIN_M) return toast(`Square too small (min ${IMP_MIN_M} m)`);
  const rot = importRotation();
  const a = rot * DEG;
  const bboxSize = Math.round(size * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a))));
  const big = importAllowBig();
  const maxData = big ? 2000 : 1200;
  if (bboxSize > maxData) return toast(`Rotated square needs ${bboxSize} m of map data (max ${maxData} m) — reduce size or rotation${big ? '' : ', or tick "Allow large rotated area"'}`, 5000);
  const blosm = localStorage.getItem('bz-import-blosm') === '1';
  const status = msg => { $('impinfo').textContent = msg; };
  const ctrl = new AbortController();
  impAbort = ctrl;
  const cancel = () => { if (!ctrl.signal.aborted) ctrl.abort(); };
  const progress = (msg, ms = 0) => toast(msg, ms, { onCancel: cancel, cancelLabel: 'Cancel' });
  status(blosm ? 'Downloading OSM + Blosm 3D buildings (may take a minute)…' : 'Downloading OSM data…');
  progress(blosm ? 'Downloading OSM + Blosm data…' : 'Downloading OSM data…');
  $('impdo').disabled = true;
  try {
    const name = $('impname').value.trim() || `Imported ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const url = blosm ? '/api/osm-blosm' : '/api/osm';
    const m = await apiWithBackoff(`${url}?lat=${lat}&lon=${lon}&size=${bboxSize}&name=${encodeURIComponent(name)}${big ? '&big=1' : ''}`, {}, {
      signal: ctrl.signal,
      onRetry: (n, tries, wait) => {
        const s = (wait / 1000).toFixed(1);
        const msg = (blosm ? 'OSM/Blosm' : 'OSM') + ` request failed — retry ${n}/${tries - 1} in ${s} s`;
        status(`Retrying (${n}/${tries - 1}) in ${s} s…`);
        progress(msg);
      }
    });
    hideToast();
    localStorage.setItem('bz-import-center', JSON.stringify({ lat, lon }));
    const rmsg = rot ? `, rotated ${rot}°` : '';
    const elev = m.stats?.elevation ? `\nTerrain elevation ${m.stats.elevation[0]}–${m.stats.elevation[1]} m.` : '';
    if (!confirm(`Import ${size}×${size} m${rmsg}: ${(m.blocks || []).length} blocks (${m.stats?.buildings || 0} buildings, ${m.stats?.streets || 0} streets).${elev}\n\nBlocks replace the current ones and spawn points are cleared. Continue?`)) {
      $('impinfo').textContent = 'Cancelled';
      $('impdo').disabled = false;
      return;
    }
    const clipped = clipImported(rotateImported(m, rot), size / 2);
    applyImported(clipped, name);
  } catch (e) {
    hideToast();
    if (e.name === 'AbortError') { status('Import cancelled'); $('impdo').disabled = false; return; }
    status('Import failed: ' + e.message);
    toast('Import failed: ' + e.message, 5000);
    $('impdo').disabled = false;
  } finally {
    if (impAbort === ctrl) impAbort = null;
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
  S, city, draw, cityOpen, cityClose, cityApply, cityRegen, w2s, s2w, rotHandle, blockCorners, blockExtents, hitTest, rot2, unrot2, save, renderInsp
};

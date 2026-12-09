import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BUILDING_MODELS } from './buildings.js';

const $ = id => document.getElementById(id);
let ws, myId = null, items = null, arena = 30, joined = false, mapName = '', spawnPos = { x: 0, z: 0 };
const me = { hp: 100, maxHp: 100, up: { speed: 1, health: 1, drop: 1 }, alive: true, weapons: ['pistol'], ammo: {}, cur: 'pistol' };
const wave = { n: 0, state: 'intermission', timer: 0, left: 0 };
const gfx = { d: 0, i: 0, b: 0, m: 0, mg: 8, mj: 8, nw: null, wm: null };
const waveModText = m => {
  if (!m) return '';
  const t = typeof m === 'string' ? m : m.target;
  return `increased ${t === 'bird' ? 'birds' : t === 'normal' ? 'normal zombies' : `${t} zombies`}`;
};
const players = new Map(), zombies = new Map(), pickups = new Map(), rockets = new Map(), barricades = new Map();
let roster = [];

const PERKS = [
  { id: 'tank', name: 'Tank', desc: '-20% speed, +20% health' },
  { id: 'glass', name: 'Speedy Gonzalez', desc: '-20% health, +20% speed' },
  { id: 'cannon', name: 'Glass cannon', desc: '-40% health, +20% damage' },
  { id: 'sniper', name: 'Scope lock', desc: 'FOV fixed at 60, +25% damage' },
  { id: 'hopper', name: 'Hopper', desc: 'Cannot sprint, +50% jump' },
  { id: 'rapid', name: 'Trigger happy', desc: '+50% fire rate, only pistol + last picked weapon' },
  { id: 'backfire', name: 'Backfire', desc: 'Cannot move back; back button fires backwards' }
];
const PERK_IDS = new Set(PERKS.map(p => p.id));
let perk = localStorage.getItem('bz-perk') || '';
if (!PERK_IDS.has(perk)) perk = '';
const perkName = () => PERKS.find(p => p.id === perk)?.name || '';
const perkFov = () => perk === 'sniper' ? 60 : settings.fov;
function renderPerks() {
  const box = $('perks-list'); if (!box) return;
  box.innerHTML = '';
  for (const p of PERKS) {
    const b = document.createElement('button');
    b.className = 'perk' + (perk === p.id ? ' on' : '');
    const t = document.createElement('b'); t.textContent = p.name;
    b.append(t, document.createTextNode(p.desc));
    b.onclick = () => {
      perk = perk === p.id ? '' : p.id;
      localStorage.setItem('bz-perk', perk);
      renderPerks(); applySettings();
    };
    box.append(b);
  }
}

// ---------- three.js setup ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a2233);
scene.fog = new THREE.Fog(0x1a2233, 15, 70);
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 200);
camera.rotation.order = 'YXZ';
scene.add(camera);
scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x223322, 1.4));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(20, 40, 10);
scene.add(sun);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
});

const lambert = c => new THREE.MeshLambertMaterial({ color: c });

// ---------- low-poly models ----------
const ASSETS = ['pistol', 'smg', 'shotgun', 'rifle', 'sniper', 'hammer', 'rocket', 'rocket_proj', 'medkit', 'ammo_box', 'double_damage', 'invulnerability', 'bullet_time', 'moon_gravity', 'wave_modifier', 'speed_upgrade', 'health_upgrade', 'drop_upgrade', 'nuke', 'barricade_wood', 'barricade_wire'];
const assets = {};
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
function prep(root) {
  root.traverse(o => { if (o.isMesh) o.material = gameMat(o.material); });
  return root;
}
function weaponProp(name, scale = 1) {
  let m;
  const def = items?.weapons?.[name] || {};
  const src = def.model || name;
  if (assets[src]) {
    m = assets[src].clone(true);
    if (def.place) { // barricade GLBs are world-sized: shrink uniformly for the hand/pickup
      const b = new THREE.Box3().setFromObject(m), s = b.getSize(new THREE.Vector3());
      m.scale.multiplyScalar(.7 / Math.max(s.x, s.y, s.z, 1e-6));
    }
  } else if (def.place) {
    m = new THREE.Group();
    const panel = new THREE.Mesh(new THREE.BoxGeometry(.34, .26, .07), lambert(def.color || '#b07a3f'));
    panel.position.y = .13; m.add(panel);
    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(.05, .34, .1), lambert('#5d4023'));
      post.position.set(sx * .16, .17, 0); m.add(post);
    }
  } else {
    const w = items?.weapons?.[name] || items?.pickups?.[name];
    m = new THREE.Mesh(new THREE.BoxGeometry(.1, .12, .5), lambert(w?.color || '#888'));
  }
  m.scale.multiplyScalar(scale);
  return m;
}
// Scale an object so its bounding box exactly matches (sx, sy, sz); center X/Z, base at Y=0.
function fitBox(obj, sx, sy, sz) {
  obj.position.set(0, 0, 0); obj.scale.set(1, 1, 1);
  const b = new THREE.Box3().setFromObject(obj), s = b.getSize(new THREE.Vector3());
  obj.scale.set(sx / Math.max(s.x, 1e-6), sy / Math.max(s.y, 1e-6), sz / Math.max(s.z, 1e-6));
  b.setFromObject(obj);
  obj.position.set(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
  return obj;
}
function pickupProp(item) {
  const src = items?.weapons?.[item] ? item : (assets[item] ? item : null);
  if (!src) return new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5), new THREE.MeshBasicMaterial({ color: items?.pickups?.[item]?.color || '#fff' }));
  const m = weaponProp(src);
  const size = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3());
  m.scale.multiplyScalar(0.62 / Math.max(size.x, size.y, size.z, .001));
  if (items.weapons?.[item]) m.rotation.y = Math.PI / 2;
  return m;
}
const assetsReady = Promise.all(ASSETS.map(n => new GLTFLoader().loadAsync(`/models/${n}.glb`)
  .then(g => { assets[n] = prep(g.scene); })
  .catch(() => {}))).then(refreshModels);
const buildingAssets = {};
Promise.all(BUILDING_MODELS.map(({ id }) => new GLTFLoader().loadAsync(`/models/buildings/${id}.glb`)
  .then(g => { buildingAssets[id] = prep(g.scene); })
  .catch(() => {}))).then(() => { if (obstacles.length) buildWorld(obstacles); });
const worldGroup = new THREE.Group();
scene.add(worldGroup);
const OBST_COLORS = ['#8d6e63', '#78909c', '#a1887f', '#607d8b', '#7e8f6a'];
const KIND_COLORS = { road: '#3c4149', water: '#2b5c7a', wall: '#59616d' };
const blockColor = b => b.color || (b.kind === 'building' ? OBST_COLORS[(b.c || 0) % OBST_COLORS.length] : (KIND_COLORS[b.kind] || '#6b7280'));
let terrain = null;

function terrainHeight(x, z) {
  const t = terrain;
  if (!t || !Array.isArray(t.heights) || t.cols < 2 || t.rows < 2) return 0;
  const size = t.size || arena * 2;
  if (t.rot) {
    const a = t.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const qx = x * c + z * s, qz = -x * s + z * c;
    x = qx; z = qz;
  }
  const u = Math.min(1, Math.max(0, (x + size / 2) / size)) * (t.cols - 1);
  const v = Math.min(1, Math.max(0, (z + size / 2) / size)) * (t.rows - 1);
  const i0 = Math.floor(u), j0 = Math.floor(v);
  const i1 = Math.min(t.cols - 1, i0 + 1), j1 = Math.min(t.rows - 1, j0 + 1);
  const fu = u - i0, fv = v - j0;
  const h = (j, i) => Number.isFinite(t.heights[j * t.cols + i]) ? t.heights[j * t.cols + i] : 0;
  return (h(j0, i0) * (1 - fu) + h(j0, i1) * fu) * (1 - fv) +
    (h(j1, i0) * (1 - fu) + h(j1, i1) * fu) * fv;
}

// Lowest terrain height under a rotated block footprint (5x5 samples). Blocks sit
// on the low point so no downhill edge floats above the ground.
function footprintMin(x, z, w, d, rotDeg) {
  if (!terrain) return 0;
  const a = (rotDeg || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  let mn = Infinity;
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const lx = (i / 4 - .5) * w, lz = (j / 4 - .5) * d;
    const h = terrainHeight(x + lx * ca - lz * sa, z + lx * sa + lz * ca);
    if (h < mn) mn = h;
  }
  return Number.isFinite(mn) ? mn : 0;
}

// Base y of a placed block: terrain low point under the footprint, but never
// raised above an authored `y` (blocks deliberately sunk stay sunk).
const baseCache = new WeakMap();
function blockBase(b) {
  const y = b.y || 0;
  if (!terrain) return y;
  const c = baseCache.get(b);
  if (c && c.t === terrain && c.y === y && c.x === b.x && c.z === b.z &&
      c.w === b.w && c.d === b.d && c.r === (b.rot || 0)) return c.v;
  const v = Math.min(y, footprintMin(b.x, b.z, b.w, b.d, b.rot));
  baseCache.set(b, { t: terrain, y, x: b.x, z: b.z, w: b.w, d: b.d, r: b.rot || 0, v });
  return v;
}

function terrainGround(arena, tex) {
  const seg = 64, pos = [], uv = [], idx = [];
  for (let j = 0; j <= seg; j++) {
    const z = -arena + (j / seg) * arena * 2;
    for (let i = 0; i <= seg; i++) {
      const x = -arena + (i / seg) * arena * 2;
      pos.push(x, terrainHeight(x, z), z);
      uv.push(i / seg, j / seg);
    }
  }
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + seg + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
}

function buildWorld(obstacles) {
  worldGroup.clear();
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = '#3b5a3a'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#35523a'; g.fillRect(0, 0, 32, 32); g.fillRect(32, 32, 32, 32);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.magFilter = THREE.NearestFilter;
  tex.repeat.set(arena, arena);
  tex.colorSpace = THREE.SRGBColorSpace;
  let ground;
  if (terrain) ground = terrainGround(arena, tex);
  else {
    ground = new THREE.Mesh(new THREE.PlaneGeometry(arena * 2, arena * 2), new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2;
  }
  worldGroup.add(ground);
  const wallMat = lambert('#2a2f3a'), t = 1, h = 4;
  const wallBase = terrain ? Math.min(...terrain.heights) : 0;
  for (const [x, z, w, d] of [[0, -arena - t / 2, arena * 2 + 2, t], [0, arena + t / 2, arena * 2 + 2, t], [-arena - t / 2, 0, t, arena * 2], [arena + t / 2, 0, t, arena * 2]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat); m.position.set(x, wallBase + h / 2, z); worldGroup.add(m);
  }
  for (const b of obstacles) {
    if (b.bid) continue;
    const flat = b.kind === 'road' || b.kind === 'water';
    const base = blockBase(b);
    const rot = -(b.rot || 0) * Math.PI / 180;
    const model = b.kind === 'building' && b.model && buildingAssets[b.model];
    if (model) {
      const m = model.clone(true);
      m.scale.set(b.w, b.h, b.d);
      m.position.set(b.x, base, b.z);
      m.rotation.y = rot;
      worldGroup.add(m);
      const e = ENTER.get(b.model);
      const inner = e && interiorMesh(b, e);
      if (inner) { inner.position.set(b.x, base, b.z); inner.rotation.y = rot; worldGroup.add(inner); }
      continue;
    }
    const m = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), lambert(blockColor(b)));
    m.position.set(b.x, base + (flat ? b.h / 2 + 0.005 : b.h / 2), b.z);
    m.rotation.y = rot;
    worldGroup.add(m);
  }
}
let obstacles = [];

// ---------- blocky characters ----------
function makeBlocky({ skin, shirt, pants }) {
  const g = new THREE.Group();
  const part = (w, h, d, color, x, y, z) => {
    const geo = new THREE.BoxGeometry(w, h, d); geo.translate(0, -h / 2, 0);
    const m = new THREE.Mesh(geo, lambert(color)); m.position.set(x, y, z); g.add(m); return m;
  };
  g.legL = part(.3, .7, .3, pants, -.17, .7, 0);
  g.legR = part(.3, .7, .3, pants, .17, .7, 0);
  part(.7, .7, .35, shirt, 0, 1.4, 0);
  g.armL = part(.25, .7, .25, skin, -.48, 1.4, 0);
  g.armR = part(.25, .7, .25, skin, .48, 1.4, 0);
  g.armL.rotation.x = g.armR.rotation.x = Math.PI / 2;
  part(.5, .5, .5, skin, 0, 1.9, 0);
  return g;
}
function makeBird({ body, wing, beak }) {
  const g = new THREE.Group();
  const part = (w, h, d, color, x, y, z, parent) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), lambert(color));
    m.position.set(x, y, z); (parent || g).add(m); return m;
  };
  part(.34, .30, .60, body, 0, 0, 0);
  part(.26, .24, .24, body, 0, .10, -.38);
  part(.13, .08, .16, beak, 0, .06, -.57);
  part(.05, .05, .04, '#f4f1dd', .085, .18, -.47);
  part(.05, .05, .04, '#f4f1dd', -.085, .18, -.47);
  part(.20, .07, .26, wing, 0, .04, .37);
  g.wings = [-1, 1].map(side => {
    const piv = new THREE.Group();
    piv.position.set(side * .17, .05, -.02); g.add(piv);
    part(.62, .05, .32, wing, side * .31, 0, 0, piv);
    return piv;
  });
  return g;
}
function makeHorse({ body, mane }) {
  const g = new THREE.Group();
  const rig = new THREE.Group();
  g.add(rig);
  const part = (w, h, d, color, x, y, z, rx = 0) => {
    const geo = new THREE.BoxGeometry(w, h, d); geo.translate(0, -h / 2, 0);
    const m = new THREE.Mesh(geo, lambert(color));
    m.position.set(x, y, z); m.rotation.x = rx; rig.add(m); return m;
  };
  g.legBL = part(.2, .95, .2, body, -.23, .95, .5);
  g.legBR = part(.2, .95, .2, body, .23, .95, .5);
  g.legL = part(.2, .95, .2, body, -.23, .95, -.55);
  g.legR = part(.2, .95, .2, body, .23, .95, -.55);
  part(.62, .66, 1.5, body, 0, 1.6, 0);
  part(.14, .42, .42, mane, 0, 1.6, -.72);
  part(.36, .9, .36, body, 0, 2.5, -1.05, -.6);
  part(.14, .8, .14, mane, 0, 2.58, -.9, -.6);
  part(.34, .42, .72, body, 0, 2.6, -1.35);
  part(.26, .26, .3, mane, 0, 2.36, -1.75);
  part(.08, .22, .08, mane, -.11, 2.78, -1.15);
  part(.08, .22, .08, mane, .11, 2.78, -1.15);
  part(.16, .75, .16, mane, 0, 1.85, .82, -.5);
  const eyeGeo = new THREE.BoxGeometry(.07, .07, .05);
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, new THREE.MeshBasicMaterial({ color: 0xff2a1a }));
    eye.position.set(sx * .17, 2.52, -1.56); rig.add(eye);
  }
  g.rig = rig;
  return g;
}
function label(text) {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const g = cv.getContext('2d'); g.font = 'bold 36px sans-serif'; g.textAlign = 'center';
  g.lineWidth = 6; g.strokeStyle = '#000'; g.strokeText(text, 128, 44); g.fillStyle = '#fff'; g.fillText(text, 128, 44);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthTest: false }));
  s.scale.set(2, .5, 1); return s;
}
function wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }

function animateWalk(e, dt) {
  const moved = Math.hypot(e.mesh.position.x - e.lx, e.mesh.position.z - e.lz);
  e.lx = e.mesh.position.x; e.lz = e.mesh.position.z;
  if (moved > 0.002) e.phase += dt * 10;
  const amp = moved > 0.002 ? 0.8 : 0;
  e.mesh.legL.rotation.x = Math.sin(e.phase) * amp;
  e.mesh.legR.rotation.x = -Math.sin(e.phase) * amp;
}
function animateBird(e, dt, vy) {
  const pitch = Math.max(-.7, Math.min(.7, vy * .10));
  e.mesh.rotation.x += (pitch - e.mesh.rotation.x) * Math.min(1, 8 * dt);
  e.phase += dt * (6 + Math.abs(vy) * 1.6);
  const flap = Math.sin(e.phase) * .55;
  e.mesh.wings[0].rotation.z = -flap;
  e.mesh.wings[1].rotation.z = flap;
}

function animateHorse(e, dt) {
  const moved = Math.hypot(e.mesh.position.x - e.lx, e.mesh.position.z - e.lz);
  e.lx = e.mesh.position.x; e.lz = e.mesh.position.z;
  const charging = e.mode === 'charge', rearing = e.mode === 'windup';
  const gallop = charging ? 1 : moved > .002 ? .45 : 0;
  if (moved > .002) e.phase += dt * (5 + gallop * 15);
  else if (rearing) e.phase += dt * 5;
  const amp = rearing ? 0 : moved > .002 ? .3 + .6 * gallop : 0;
  const s = Math.sin(e.phase);
  e.mesh.legL.rotation.x = s * amp;
  e.mesh.legBR.rotation.x = s * amp * .85;
  e.mesh.legR.rotation.x = -s * amp;
  e.mesh.legBL.rotation.x = -s * amp * .85;
  const pitch = rearing ? .55 + s * .06 : charging ? -.08 : 0;
  e.tilt = (e.tilt || 0) + (pitch - (e.tilt || 0)) * Math.min(1, dt * 8);
  e.mesh.rig.rotation.x = e.tilt;
  e.bar.position.y = e.barY + (rearing ? .35 : 0);
}

// ---------- snapshot handling ----------
function onSnap(m) {
  Object.assign(wave, m.w);
  if (m.g) Object.assign(gfx, m.g);
  const seen = new Set();
  roster = [];
  for (const [id, name, x, y, z, yaw, pitch, alive, cur, score, kills] of m.p) {
    seen.add(id); roster.push({ id, name, score, kills, alive });
    if (id === myId) continue;
    let e = players.get(id);
    if (!e) {
      const hue = (id * 67) % 360;
      const mesh = makeBlocky({ skin: '#f1c27d', shirt: `hsl(${hue},70%,50%)`, pants: '#33415c' });
      const gun = heldGun(cur || 'pistol'); mesh.add(gun);
      const lab = label(name); lab.position.y = 2.5; lab.visible = settings.labels; mesh.add(lab);
      mesh.position.set(x, y, z); scene.add(mesh);
      e = { mesh, gun, lab, phase: 0, lx: x, lz: z, cur: cur || 'pistol' }; players.set(id, e);
    }
    e.tx = x; e.ty = y; e.tz = z; e.tyaw = yaw; e.alive = alive;
    if (e.cur !== cur) { e.cur = cur; e.mesh.remove(e.gun); e.gun = heldGun(cur || 'pistol'); e.mesh.add(e.gun); }
  }
  for (const [id, e] of players) if (!seen.has(id)) { scene.remove(e.mesh); players.delete(id); }

  const zseen = new Set();
  for (const [id, type, x, z, r, hp, maxHp, y, mode, stun] of m.z) {
    zseen.add(id);
    let e = zombies.get(id);
    if (!e) {
      const cfg = items.zombies[type] || items.zombies.normal;
      const fly = !!cfg.fly, horse = cfg.model === 'horse';
      const mesh = horse
        ? makeHorse({ body: cfg.color || '#5b4636', mane: cfg.mane || '#241d16' })
        : fly
          ? makeBird({ body: cfg.color || '#4b4f5a', wing: cfg.wing || '#333640', beak: cfg.beak || '#e0a233' })
          : makeBlocky({ skin: cfg.color, shirt: '#2b4a7a', pants: '#3b3350' });
      mesh.scale.setScalar(cfg.scale);
      const barY = horse ? 2.95 : fly ? 1.0 : 2.3;
      const bar = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xff3b3b, depthTest: true, depthWrite: false }));
      bar.center.set(0, .5); bar.position.set(-.5, barY, 0); bar.scale.set(1, .1, 1); mesh.add(bar);
      mesh.position.set(x, Number.isFinite(y) ? y : terrainHeight(x, z), z); scene.add(mesh);
      e = { mesh, bar, barY, fly, horse, mode, phase: Math.random() * 6, lx: x, lz: z, color: cfg.color }; zombies.set(id, e);
    }
    e.mode = mode;
    e.stun = stun || 0;
    e.tx = x; e.tz = z; e.tr = r; e.ty = y; e.bar.scale.x = Math.max(0.02, hp / maxHp);
  }
  for (const [id, e] of zombies) if (!zseen.has(id)) { burst(e.mesh.position, e.color); scene.remove(e.mesh); zombies.delete(id); }

  const kseen = new Set();
  for (const [id, item, x, z] of m.k) {
    kseen.add(id);
    if (!pickups.has(id)) {
      const def = items.pickups[item] || { color: '#fff' };
      const g = new THREE.Group(), holder = new THREE.Group();
      holder.add(pickupProp(item)); g.add(holder);
      const beam = new THREE.Mesh(new THREE.BoxGeometry(.08, 6, .08), new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: .35 }));
      beam.position.y = 3; g.add(beam);
      g.position.set(x, .9, z); scene.add(g); pickups.set(id, { mesh: g, holder, item });
    }
  }
  for (const [id, e] of pickups) if (!kseen.has(id)) { scene.remove(e.mesh); pickups.delete(id); }
  if (Array.isArray(m.r)) {
    const rseen = new Set();
    for (const [id, x, y, z, vx, vy, vz] of m.r) {
      rseen.add(id);
      let e = rockets.get(id);
      if (!e) {
        const mesh = makeRocketMesh();
        mesh.position.set(x, y, z); scene.add(mesh);
        e = { mesh, tx: x, ty: y, tz: z, dir: null }; rockets.set(id, e);
      }
      e.tx = x; e.ty = y; e.tz = z;
      if (vx || vy || vz) e.dir = new THREE.Vector3(vx, vy, vz).normalize();
    }
    for (const [id, e] of rockets) if (!rseen.has(id)) { scene.remove(e.mesh); rockets.delete(id); }
  }
  if (Array.isArray(m.b)) syncBarricades(m.b);
  updateScoreboard();
}

// ---------- effects ----------
const bursts = [], tracers = [], booms = [];
function burst(pos, color) {
  for (let i = 0; i < 8; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(.18, .18, .18), lambert(color));
    m.position.copy(pos).add(new THREE.Vector3(0, 1, 0));
    scene.add(m);
    bursts.push({ m, v: new THREE.Vector3((Math.random() - .5) * 5, Math.random() * 5, (Math.random() - .5) * 5), life: .8 });
  }
}
function addTracer(from, to) {
  const geo = new THREE.BufferGeometry().setFromPoints([from, to]);
  const mat = new THREE.LineBasicMaterial({ color: 0xfff3a0, transparent: true });
  const line = new THREE.Line(geo, mat); scene.add(line); tracers.push({ line, life: .08 });
}
const NEG_Z = new THREE.Vector3(0, 0, -1);
function makeBarricade(key) {
  const def = items?.weapons?.[key] || {};
  const bw = +def.w || 3.4, bd = +def.d || 0.55, bh = +def.h || 2.2;
  const g = new THREE.Group();
  const model = def.model || key;
  if (assets[model]) {
    const m = assets[model].clone(true);
    fitBox(m, bw, bh, bd);
    g.add(m);
  } else {
    const wood = lambert(def.color || '#b07a3f'), dark = lambert('#5d4023');
    const panel = new THREE.Mesh(new THREE.BoxGeometry(bw, bh * .82, bd), wood);
    panel.position.y = bh * .41; g.add(panel);
    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(.22, bh, .22), dark);
      post.position.set(sx * (bw / 2 - .11), bh / 2, 0); g.add(post);
    }
    const cap = new THREE.Mesh(new THREE.BoxGeometry(bw, .16, bd + .14), dark);
    cap.position.y = bh + .08; g.add(cap);
  }
  const bar = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x7dff9e, depthTest: true, depthWrite: false }));
  bar.center.set(0, .5); bar.position.set(-bw * .3, bh + .5, 0); bar.scale.set(bw * .6, .12, 1); g.add(bar);
  return { mesh: g, bar, block: null };
}
function syncBarricades(list) {
  const seen = new Set();
  for (const [id, key, x, z, rot, pct] of list) {
    seen.add(id);
    let e = barricades.get(id);
    if (!e) {
      e = makeBarricade(key);
      e.block = { x, z, rot, w: +items?.weapons?.[key]?.w || 3.4, d: +items?.weapons?.[key]?.d || .55, h: +items?.weapons?.[key]?.h || 2.2, kind: 'barricade', solid: true, bid: id, y: terrainHeight(x, z) };
      e.mesh.position.set(x, blockBase(e.block), z);
      e.mesh.rotation.y = -(rot || 0) * Math.PI / 180;
      worldGroup.add(e.mesh);
      if (!obstacles.some(o => o.bid === id)) obstacles.push(e.block);
      barricades.set(id, e);
    }
    const hp = Math.max(0, Math.min(100, pct ?? 100));
    e.bar.scale.x = Math.max(.02, e.block.w * .6 * hp / 100);
    e.bar.material.color.set(hp > 50 ? 0x7dff9e : hp > 25 ? 0xffd166 : 0xff3b3b);
  }
  for (const [id, e] of barricades) if (!seen.has(id)) {
    worldGroup.remove(e.mesh);
    obstacles = obstacles.filter(o => o.bid !== id);
    barricades.delete(id);
  }
}
function makeRocketMesh() {
  return assets.rocket_proj ? assets.rocket_proj.clone(true)
    : new THREE.Mesh(new THREE.BoxGeometry(.14, .14, .7), lambert('#ff7a3d'));
}
function explodeFx(x, y, z, radius, color) {
  burst(new THREE.Vector3(x, y, z), color);
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .55, depthWrite: false }));
  m.position.set(x, y, z); m.scale.setScalar(radius * .2); scene.add(m);
  booms.push({ m, radius, life: .35, max: .35 });
}
let actx;
function beep(freq, dur, type = 'square', vol = .06) {
  if (!actx) return;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * .4), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
  o.connect(g).connect(actx.destination); o.start(); o.stop(t + dur);
}
function rumble(strong, weak, ms) {
  const gp = getPad();
  try { gp?.vibrationActuator?.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak }); } catch {}
}
function toast(text) {
  const d = document.createElement('div'); d.textContent = text; $('toasts').appendChild(d);
  setTimeout(() => d.remove(), 4000);
  while ($('toasts').children.length > 5) $('toasts').firstChild.remove();
}
function updateScoreboard() {
  roster.sort((a, b) => b.score - a.score);
  $('score').innerHTML = roster.map(r => `<div style="${r.alive ? '' : 'opacity:.5'}">${r.id === myId ? '&gt; ' : ''}${r.name.replace(/</g, '&lt;')} - ${r.score} (${r.kills})</div>`).join('');
}

// ---------- viewmodel ----------
const gunMesh = new THREE.Group();
camera.add(gunMesh);
let shownWeapon = '', recoil = 0;
let swingT = 0, swingDur = .3;
// Melee swing progress t=0..1: raise the head, swing it down, recover.
// rotation.x > 0 tips the tip up, < 0 tips it down.
function swingAngle(t) {
  if (t < .3) return .7 * (t / .3);
  if (t < .6) return .7 - 1.25 * ((t - .3) / .3);
  return -.55 * (1 - (t - .6) / .4);
}
// Barrel tip in the model's own space: average of the forward-most (min z) vertices, since gun GLBs point the barrel at -Z.
function modelMuzzle(m) {
  m.updateMatrixWorld(true);
  const v = new THREE.Vector3(), pts = [];
  let bz = Infinity;
  m.traverse(o => {
    const a = o.isMesh && o.geometry?.attributes?.position;
    if (!a) return;
    for (let i = 0; i < a.count; i++) {
      v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld);
      if (v.z < bz - 1e-3) { bz = v.z; pts.length = 0; pts.push(v.clone()); }
      else if (v.z <= bz + 1e-3) pts.push(v.clone());
    }
  });
  if (!Number.isFinite(bz)) return new THREE.Vector3(0, 0, -.3);
  const out = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
  out.z = bz;
  return out;
}
// Live world-space muzzle (follows ADS shift, left-hand mirror, recoil animation).
function muzzleWorld() {
  gunMesh.updateWorldMatrix(true, false);
  return gunMesh.localToWorld((gunMesh.userData.muzzle || new THREE.Vector3(0, -.15, -.6)).clone());
}
function updateViewmodel() {
  if (shownWeapon === me.cur || !items) return;
  shownWeapon = me.cur;
  const w = items.weapons[me.cur]; if (!w) return;
  gunMesh.clear();
  const m = weaponProp(me.cur, .8);
  const muzzle = modelMuzzle(m);
  const b = new THREE.Box3().setFromObject(m);
  m.position.x = .26 - (b.min.x + b.max.x) / 2;
  m.position.y = -.18 - (b.min.y + b.max.y) / 2;
  m.position.z = -.40 - b.max.z;
  gunMesh.add(m);
  gunMesh.userData.muzzle = muzzle.add(m.position);
}
function heldGun(name) {
  const g = new THREE.Group();
  const m = weaponProp(name, .62);
  const muzzle = modelMuzzle(m);
  const b = new THREE.Box3().setFromObject(m);
  m.position.x = -.2 - (b.min.x + b.max.x) / 2;
  m.position.z = .20 - b.max.z;
  g.position.set(.2, 1.05, -.45);
  g.add(m);
  g.userData.muzzle = muzzle.add(m.position);
  return g;
}
function refreshModels() {
  shownWeapon = '';
  for (const e of players.values()) {
    e.mesh.remove(e.gun); e.gun = heldGun(e.cur || 'pistol'); e.mesh.add(e.gun);
  }
  for (const e of pickups.values()) { e.holder.clear(); e.holder.add(pickupProp(e.item)); }
  for (const e of rockets.values()) {
    const mesh = makeRocketMesh();
    mesh.position.copy(e.mesh.position); mesh.quaternion.copy(e.mesh.quaternion);
    scene.remove(e.mesh); scene.add(mesh); e.mesh = mesh;
  }
}

// ---------- input ----------
const DEFAULT_KEYS = { fwd: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD', jump: 'Space', sprint: 'ShiftLeft', prev: 'KeyQ', next: 'KeyE', pause: 'KeyP', scores: 'Tab' };
const KEY_LABELS = { fwd: 'Move forward', back: 'Move back', left: 'Move left', right: 'Move right', jump: 'Jump', sprint: 'Sprint', prev: 'Previous weapon', next: 'Next weapon', pause: 'Pause menu', scores: 'Scoreboard' };
const DEFAULT_PAD = { fire: 7, ads: 6, jump: 0, sprint: 10, prev: 4, next: 5, pause: 9 };
const PAD_LABELS = { fire: 'Fire', ads: 'Aim down sights', jump: 'Jump', sprint: 'Sprint', prev: 'Previous weapon', next: 'Next weapon', pause: 'Pause menu' };
const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'D-Up', 'D-Down', 'D-Left', 'D-Right', 'Guide'];
const loadSaved = key => { try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; } };
const savedSettings = loadSaved('bz-settings'), savedKeys = loadSaved('bz-keymap'), savedPad = loadSaved('bz-padmap');
const CROSSHAIRS = ['dot', 'circle', 'crosshair', 'cross'];
const settings = {
  fov: Math.max(60, Math.min(110, +savedSettings.fov || 75)),
  fog: Math.max(30, Math.min(200, +savedSettings.fog || 70)),
  labels: savedSettings.labels !== false,
  leftHand: savedSettings.leftHand === true,
  crosshair: CROSSHAIRS.includes(savedSettings.crosshair) ? savedSettings.crosshair : 'circle',
  touch: savedSettings.touch === undefined ? !!(window.matchMedia && matchMedia('(pointer: coarse)').matches) : savedSettings.touch === true,
  sensitivity: Math.max(.2, Math.min(3, +savedSettings.sensitivity || 1)),
  adsSensitivity: Math.max(.2, Math.min(2, +savedSettings.adsSensitivity || .8)),
  padSensitivity: Math.max(.2, Math.min(3, +savedSettings.padSensitivity || 1)),
  autoAim: savedSettings.autoAim === true,
  autoAimStrength: Math.max(.2, Math.min(2, +(savedSettings.autoAimStrength ?? 1)))
};
const keymap = {};
for (const a in DEFAULT_KEYS) keymap[a] = typeof savedKeys[a] === 'string' ? savedKeys[a] : DEFAULT_KEYS[a];
const padmap = {};
for (const a in DEFAULT_PAD) padmap[a] = Number.isInteger(savedPad[a]) ? savedPad[a] : DEFAULT_PAD[a];
const saveSettings = () => localStorage.setItem('bz-settings', JSON.stringify(settings));
const saveKeymap = () => localStorage.setItem('bz-keymap', JSON.stringify(keymap));
const savePadmap = () => localStorage.setItem('bz-padmap', JSON.stringify(padmap));
function applySettings() {
  camera.fov = perkFov(); camera.updateProjectionMatrix();
  scene.fog.far = settings.fog; scene.fog.near = Math.max(2, settings.fog * 0.2);
  for (const e of players.values()) if (e.lab) e.lab.visible = settings.labels;
  $('cross').className = 'x-' + settings.crosshair;
  gunMesh.scale.x = settings.leftHand ? -1 : 1;
  const fovSlider = $('s-fov');
  if (fovSlider) { fovSlider.disabled = perk === 'sniper'; $('s-fovv').textContent = perk === 'sniper' ? 'locked 60' : settings.fov; }
  applyTouchUi();
}
applySettings();
function actionFor(code) {
  for (const a in keymap) if (keymap[a] === code) return a;
  if (code === 'ShiftRight' && (keymap.sprint === 'ShiftLeft' || keymap.sprint === 'ShiftRight')) return 'sprint';
  return null;
}

const keys = {};
let paused = false, rebinding = null, padRebinding = null, padDownPrev = [], leaving = false, padStartPrev = false;
function padButtonName(i) { return Number.isInteger(i) && i >= 0 ? (PAD_NAMES[i] || `Button ${i}`) : 'unbound'; }
function pollPadRebind(gp) {
  if (!padRebinding || !gp) return;
  const down = [];
  let hit = -1;
  for (let i = 0; i < gp.buttons.length; i++) {
    const isDown = gp.buttons[i].pressed || (gp.buttons[i].value ?? 0) > .5;
    down[i] = isDown;
    if (isDown && !padDownPrev[i] && hit < 0) hit = i;
  }
  padDownPrev = down;
  if (hit < 0) return;
  padmap[padRebinding] = hit; savePadmap();
  padRebinding = null; renderPadmap();
}
let selectedAt = 0, yaw = 0, pitch = 0, fireHeld = false, fireEdge = false, lastShot = 0, padPrev = {}, adsHeld = false, adsBlend = 0;
addEventListener('keydown', e => {
  if (padRebinding) {
    e.preventDefault();
    if (e.code === 'Escape') { padRebinding = null; renderPadmap(); }
    return;
  }
  if (rebinding) {
    e.preventDefault();
    if (e.code !== 'Escape') {
      for (const a in keymap) if (a !== rebinding && keymap[a] === e.code) keymap[a] = '';
      keymap[rebinding] = e.code;
      saveKeymap();
    }
    rebinding = null;
    renderKeymap();
    return;
  }
  const action = actionFor(e.code);
  if (!joined) {
    if (e.code === 'Escape' && $('settings').classList.contains('show')) { rebinding = null; padRebinding = null; renderKeymap(); renderPadmap(); $('settings').classList.remove('show'); }
    return;
  }
  if (paused) {
    if (action === 'pause' && !e.repeat) { e.preventDefault(); togglePause(); }
    else if (e.code === 'Escape') {
      if ($('confirm').classList.contains('show')) $('confirm').classList.remove('show');
      else if ($('settings').classList.contains('show')) { rebinding = null; padRebinding = null; renderKeymap(); renderPadmap(); $('settings').classList.remove('show'); }
      else closePause();
    }
    return;
  }
  if (action === 'pause' && !e.repeat) { e.preventDefault(); togglePause(); return; }
  if (action) keys[action] = true;
  if (/^Digit[1-9]$/.test(e.code)) { const w = me.weapons[+e.code.slice(5) - 1]; if (w) selectWeapon(w); }
  if (action === 'prev') cycleWeapon(-1);
  if (action === 'next') cycleWeapon(1);
  if (action === 'scores') e.preventDefault();
});
addEventListener('keyup', e => { const a = actionFor(e.code); if (a) keys[a] = false; });
addEventListener('mousedown', e => {
  if (!joined || paused) return;
  if (!document.pointerLockElement) { renderer.domElement.requestPointerLock?.(); return; }
  if (e.button === 0) { fireHeld = true; fireEdge = true; }
  if (e.button === 2) adsHeld = true;
});
addEventListener('mouseup', e => {
  if (e.button === 0) fireHeld = false;
  if (e.button === 2) adsHeld = false;
});
addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousemove', e => {
  if (!document.pointerLockElement) return;
  const sens = 0.0022 * settings.sensitivity * (adsHeld ? settings.adsSensitivity : 1);
  yaw -= e.movementX * sens;
  pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * sens));
});
addEventListener('wheel', e => { if (joined && !paused) cycleWeapon(Math.sign(e.deltaY)); });
document.addEventListener('pointerlockchange', () => {
  $('hint').style.display = joined && !paused && !settings.touch && !document.pointerLockElement ? 'block' : 'none';
  if (!document.pointerLockElement) { fireHeld = false; adsHeld = false; }
});
function selectWeapon(id) {
  if (id === me.cur) return;
  me.cur = id; selectedAt = performance.now(); adsBlend = 0; swingT = 0; ws.send(JSON.stringify({ t: 'weapon', id }));
}
function cycleWeapon(dir) {
  const i = me.weapons.indexOf(me.cur);
  const n = me.weapons.length;
  selectWeapon(me.weapons[(i + dir + n) % n]);
}
function getPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}
const dz = v => Math.abs(v) < .18 ? 0 : (v - Math.sign(v) * .18) / (1 - .18);

function aimAssist(dt) {
  const ox = pos.x, oy = pos.y + 1.6, oz = pos.z;
  let dyaw = 0, dpitch = 0, bestD = 1e9;
  for (const e of zombies.values()) {
    const dx = e.mesh.position.x - ox, dy = e.mesh.position.y + 1 - oy, dz2 = e.mesh.position.z - oz;
    const flat = Math.hypot(dx, dz2), dist = Math.hypot(flat, dy);
    if (dist < 1 || dist > 45) continue;
    const ty = Math.atan2(-dx, -dz2), tp = Math.atan2(dy, flat);
    const a = wrapAngle(ty - yaw), b = tp - pitch, d = Math.hypot(a, b);
    if (d < bestD) { bestD = d; dyaw = a; dpitch = b; }
  }
  const strength = settings.autoAimStrength;
  const cone = .3 * strength;
  if (bestD > cone) return;
  const k = Math.min(1, (1 - bestD / cone) * 9 * strength * dt);
  yaw += dyaw * k;
  pitch = Math.max(-1.5, Math.min(1.5, pitch + dpitch * k));
}

// ---------- touch controls ----------
const touchMove = { x: 0, z: 0 };
let tStickId = null, tLookId = null, tLookX = 0, tLookY = 0;
function applyTouchUi() {
  const el = $('touch');
  if (el) el.classList.toggle('show', settings.touch && joined && !paused);
  const box = $('s-touch');
  if (box) box.checked = settings.touch;
}
const tStick = $('t-stick'), tLook = $('t-look');
function tStickMove(e) {
  const r = tStick.getBoundingClientRect(), rad = r.width / 2;
  let dx = (e.clientX - (r.left + rad)) / rad, dy = (e.clientY - (r.top + rad)) / rad;
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  tStick.firstElementChild.style.transform = `translate(${dx * rad * .55}px, ${dy * rad * .55}px)`;
  touchMove.x = dx; touchMove.z = -dy;
}
function tStickEnd() {
  tStickId = null; touchMove.x = 0; touchMove.z = 0;
  tStick.firstElementChild.style.transform = '';
}
tStick.addEventListener('pointerdown', e => {
  if (tStickId !== null) return;
  e.preventDefault();
  tStickId = e.pointerId; tStick.setPointerCapture(e.pointerId); tStickMove(e);
});
tStick.addEventListener('pointermove', e => { if (e.pointerId === tStickId) tStickMove(e); });
tStick.addEventListener('pointerup', e => { if (e.pointerId === tStickId) tStickEnd(); });
tStick.addEventListener('pointercancel', e => { if (e.pointerId === tStickId) tStickEnd(); });
tLook.addEventListener('pointerdown', e => {
  if (tLookId !== null) return;
  e.preventDefault();
  tLookId = e.pointerId; tLookX = e.clientX; tLookY = e.clientY;
  tLook.setPointerCapture(e.pointerId);
});
tLook.addEventListener('pointermove', e => {
  if (e.pointerId !== tLookId) return;
  const sens = 0.0042 * settings.sensitivity * (adsHeld ? settings.adsSensitivity : 1);
  yaw -= (e.clientX - tLookX) * sens;
  pitch = Math.max(-1.5, Math.min(1.5, pitch - (e.clientY - tLookY) * sens));
  tLookX = e.clientX; tLookY = e.clientY;
});
const tLookEnd = e => { if (e.pointerId === tLookId) tLookId = null; };
tLook.addEventListener('pointerup', tLookEnd);
tLook.addEventListener('pointercancel', tLookEnd);
function tButton(id, press, release) {
  const el = $(id);
  el.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation();
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add('on'); press();
  });
  const end = () => { el.classList.remove('on'); release?.(); };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}
tButton('t-fire', () => { fireHeld = true; fireEdge = true; }, () => { fireHeld = false; });
tButton('t-ads', () => { adsHeld = true; }, () => { adsHeld = false; });
tButton('t-jump', () => { keys.jump = true; }, () => { keys.jump = false; });
tButton('t-sprint', () => { keys.sprint = true; }, () => { keys.sprint = false; });
tButton('t-prev', () => cycleWeapon(-1));
tButton('t-next', () => cycleWeapon(1));
tButton('t-pause', () => togglePause());

// ---------- homing missile lock ----------
const LOCK_TIME = .3, LOCK_CONE = .055;
const missileLock = { id: null, t: 0, on: false };
const lockProbe = new THREE.Vector3();
function lockCandidate() {
  let best = null, bd = LOCK_CONE;
  for (const [id, e] of zombies) {
    lockProbe.copy(e.mesh.position);
    lockProbe.y += e.fly ? .1 : .9 * e.mesh.scale.y;
    lockProbe.project(camera);
    if (lockProbe.z < -1 || lockProbe.z > 1) continue;
    const d = Math.hypot(lockProbe.x, lockProbe.y);
    if (d < bd) { bd = d; best = id; }
  }
  return best;
}
function paintLock(locking, locked) {
  const c = $('cross');
  c.classList.toggle('locking', locking);
  c.classList.toggle('locked', locked);
}
function releaseLock() {
  missileLock.id = null; missileLock.t = 0; missileLock.on = false;
  paintLock(false, false);
}
function updateLock(dt, aiming) {
  const w = items?.weapons?.[me.cur];
  if (!aiming || !w?.homing) { releaseLock(); return; }
  if (missileLock.on) {
    // lock is kept while ADS is held; it only drops when the target is gone
    if (zombies.has(missileLock.id)) paintLock(false, true); else releaseLock();
    return;
  }
  const cand = lockCandidate();
  if (cand == null || cand !== missileLock.id) { missileLock.id = cand; missileLock.t = 0; }
  if (missileLock.id != null) {
    missileLock.t += dt;
    if (missileLock.t >= LOCK_TIME) missileLock.on = true;
  }
  paintLock(missileLock.id != null && !missileLock.on, missileLock.on);
}

// ---------- player physics ----------
const pos = { x: 0, y: 0, z: 0 };
let vy = 0;
const STEP_UP = .55;   // max step / ramp rise the player climbs without jumping
function stairTop(b, x, z) {
  const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const wx = x - b.x, wz = z - b.z;
  const lx = wx * ca + wz * sa, lz = -wx * sa + wz * ca;
  if (Math.abs(lx) > b.w / 2 || Math.abs(lz) > b.d / 2) return -Infinity;
  // model rises toward local -Z (low edge at +Z)
  return blockBase(b) + b.h * (0.5 - lz / b.d);
}
function walkHeight(x, z, y) {
  let g = terrainHeight(x, z);
  for (const b of obstacles) {
    if (b.model === 'stairs') {
      const h = stairTop(b, x, z);
      if (h <= y + STEP_UP && h > g) g = h;
      continue;
    }
    const e = b.model && ENTER.get(b.model);
    if (!e) continue;
    const g2 = enterGeom(b, e);
    if (!g2.slabs.length && !g2.ramps.length) continue;
    const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    const wx = x - b.x, wz = z - b.z;
    const lx = wx * ca + wz * sa, lz = -wx * sa + wz * ca;
    const h = interiorTop(b, g2, lx, lz, y);
    if (h > g) g = h;
  }
  return g;
}
// Enterable models. Specs come from /buildings.enter.json (tools/make_buildings.py):
// fractions of the block, front = local +Z, plus the interior storey count.
const ENTER = new Map();
fetch('/buildings.enter.json')
  .then(r => r.json())
  .then(j => { for (const id in j) ENTER.set(id, j[id]); if (obstacles.length) buildWorld(obstacles); })
  .catch(() => {});
const MIN_STOREY = 2.3;      // shortest interior storey that still fits the player
const WALK_IN = 1.7;         // an opening must be this tall (world units) to walk through
const egCache = new WeakMap();
// Per block: wall boxes [x0,x1,z0,z1,y0,y1] split around the doors, plus the
// generated interior - floor slabs [x0,x1,z0,z1,y] and stair ramps, local units.
function enterGeom(b, e) {
  const key = b.model + ':' + b.w + ',' + b.h + ',' + b.d;
  const c = egCache.get(b);
  if (c && c.key === key) return c;
  const hw = e.halfW * b.w, hd = e.halfD * b.d;
  const ox = (e.ox || 0) * b.w, oy = (e.oy || 0) * b.d;   // walled envelope centre
  const tx = e.wall * b.w, tz = e.wall * b.d;
  const top = e.top * b.h, roof = (e.roof ?? 1) * b.h;
  // openings carry model-local x; shift them into envelope-local for face()
  const open = list => (list || []).map(([x, w, t]) => [x * b.w - ox, w * b.w, t * b.h]);
  const doors = open(e.doors), back = open(e.back);
  const tallest = Math.max(0, ...doors.map(d => d[2]), ...back.map(d => d[2]));
  // one wall face: split around its openings, lintel over each one
  const face = (z0, z1, ops) => {
    const out = [];
    let cur = -hw;
    for (const [cx, dw, dt] of ops.slice().sort((p, q) => p[0] - q[0])) {
      const a = Math.max(-hw, cx - dw), b2 = Math.min(hw, cx + dw);
      if (a > cur) out.push([cur, a, z0, z1, 0, top]);
      if (b2 > a && dt < top) out.push([a, b2, z0, z1, dt, top]);
      cur = Math.max(cur, b2);
    }
    if (cur < hw) out.push([cur, hw, z0, z1, 0, top]);
    return out;
  };
  const parts = [
    ...face(-hd, -hd + tz, back),
    [-hw, -hw + tx, -hd, hd, 0, top],
    [hw - tx, hw, -hd, hd, 0, top],
    ...face(hd - tz, hd, doors),
    [-hw, hw, -hd, hd, top, roof]                    // roof slab
  ].map(([x0, x1, z0, z1, y0, y1]) => [x0 + ox, x1 + ox, z0 + oy, z1 + oy, y0, y1]);
  // interior: floor slabs + a switchback stair (one straight ramp per storey,
  // alternating side walls); each slab is open over the ramp that arrives there
  const iw = Math.max(.15, hw - tx), id = Math.max(.15, hd - tz);
  const fit = Math.max(1, Math.floor(top / MIN_STOREY));
  const lv = Math.max(1, Math.min(e.levels || 1, fit));
  const sh = top / lv, sw = iw * .5;
  const ramps = [], slabs = [];
  for (let j = 0; j < lv - 1; j++) {
    const left = j % 2 === 0;
    ramps.push({ left, x0: left ? ox - iw : ox + iw - sw, x1: left ? ox - iw + sw : ox + iw, y0: j * sh, y1: (j + 1) * sh });
  }
  for (let k = 1; k < lv; k++) {
    const r = ramps[k - 1];
    if (r.left) slabs.push([ox - iw + sw, ox + iw, oy - id, oy + id, k * sh]);
    else slabs.push([ox - iw, ox + iw - sw, oy - id, oy + id, k * sh]);
  }
  const g = { key, parts, slabs, ramps, id, ox, oy, sw, walkIn: tallest >= WALK_IN, top, roof };
  egCache.set(b, g);
  return g;
}
// Highest walkable interior surface at local (lx, lz) the player can step onto.
function interiorTop(b, g, lx, lz, y) {
  const base = blockBase(b);
  let best = -Infinity;
  for (const [x0, x1, z0, z1, hy] of g.slabs) {
    if (lx < x0 || lx > x1 || lz < z0 || lz > z1) continue;
    const h = base + hy;
    if (h <= y + STEP_UP && h > best) best = h;
  }
  for (const r of g.ramps) {
    if (lx < r.x0 || lx > r.x1 || Math.abs(lz - g.oy) > g.id) continue;
    const t = Math.max(0, Math.min(1, (lz - g.oy + g.id) / (2 * g.id)));
    const h = base + r.y0 + (r.y1 - r.y0) * t;
    if (h <= y + STEP_UP && h > best) best = h;
  }
  return best;
}
// Interior shells/stairs as plain boxes, added next to the model in buildWorld.
function interiorMesh(b, e) {
  const g = enterGeom(b, e);
  if (!g.slabs.length && !g.ramps.length) return null;
  const grp = new THREE.Group();
  const slabMat = lambert('#c6bfae'), rampMat = lambert('#9a9385');
  for (const [x0, x1, z0, z1, y] of g.slabs) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, .12, z1 - z0), slabMat);
    m.position.set((x0 + x1) / 2, y - .06, (z0 + z1) / 2);
    grp.add(m);
  }
  for (const r of g.ramps) {
    const rise = r.y1 - r.y0, run = 2 * g.id;
    const m = new THREE.Mesh(new THREE.BoxGeometry(r.x1 - r.x0, .12, Math.hypot(run, rise)), rampMat);
    m.position.set((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2 - .06, g.oy);
    m.rotation.x = -Math.atan2(rise, run);
    grp.add(m);
  }
  return grp;
}
function collide(r) {
  for (const b of obstacles) {
    if (b.solid === false) continue;
    const a = (b.rot || 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    const wx = pos.x - b.x, wz = pos.z - b.z;
    let lx = wx * ca + wz * sa, lz = -wx * sa + wz * ca;
    const hx = b.w / 2, hz = b.d / 2, base = blockBase(b);
    if (b.model === 'stairs') {
      // climbable ramp: only block when the surface is too high to step onto
      const cz = Math.max(-hz, Math.min(lz, hz));
      if (base + b.h * (0.5 - cz / b.d) <= pos.y + STEP_UP) continue;
    }
    const e = b.model && ENTER.get(b.model);
    const shell = e && enterGeom(b, e);
    if (shell && shell.walkIn) {
      // hollow shell: push out of each wall/lintel/roof part, walk through the doors
      for (const [x0, x1, z0, z1, y0, y1] of shell.parts) {
        if (pos.y >= base + y1 - 0.05) continue;
        if (base + y0 > pos.y + WALK_IN) continue;
        const px = Math.max(x0, Math.min(lx, x1)), pz = Math.max(z0, Math.min(lz, z1));
        const dx = lx - px, dz2 = lz - pz, d2 = dx * dx + dz2 * dz2;
        if (d2 >= r * r) continue;
        if (d2 > 1e-8) { const d = Math.sqrt(d2); lx = px + dx / d * r; lz = pz + dz2 / d * r; }
        else {
          const ex = Math.min(lx - x0, x1 - lx), ez = Math.min(lz - z0, z1 - lz);
          if (ex < ez) lx = (lx - x0 < x1 - lx ? x0 : x1) + (lx - x0 < x1 - lx ? -r : r);
          else lz = (lz - z0 < z1 - lz ? z0 : z1) + (lz - z0 < z1 - lz ? -r : r);
        }
      }
      pos.x = b.x + lx * ca - lz * sa;
      pos.z = b.z + lx * sa + lz * ca;
      continue;
    }
    if (pos.y >= base + b.h - 0.05) continue;
    if (base > pos.y + 1.7) continue;
    const cx = Math.max(-hx, Math.min(lx, hx)), cz = Math.max(-hz, Math.min(lz, hz));
    const dx = lx - cx, dz2 = lz - cz, d2 = dx * dx + dz2 * dz2;
    if (d2 < r * r) {
      if (d2 > 1e-8) { const d = Math.sqrt(d2); lx = cx + dx / d * r; lz = cz + dz2 / d * r; }
      else {
        const px = hx - Math.abs(lx), pz = hz - Math.abs(lz);
        if (px < pz) lx = (lx >= 0 ? 1 : -1) * (hx + r); else lz = (lz >= 0 ? 1 : -1) * (hz + r);
      }
      pos.x = b.x + lx * ca - lz * sa;
      pos.z = b.z + lx * sa + lz * ca;
    }
  }
  pos.x = Math.max(-arena + .4, Math.min(arena - .4, pos.x));
  pos.z = Math.max(-arena + .4, Math.min(arena - .4, pos.z));
}

function tryShoot(edge, yawOffset = 0) {
  const w = items.weapons[me.cur];
  if (!w || !me.alive) return;
  const now = performance.now();
  if (now - lastShot < 1000 / (w.rate * (perk === 'rapid' ? 1.5 : 1))) return;
  if (!w.infinite && (me.ammo[me.cur] || 0) <= 0) { if (edge) beep(90, .05, 'square', .04); return; }
  lastShot = now;
  if (!w.infinite) me.ammo[me.cur]--;
  const msg = { t: 'shoot', yaw: yaw + yawOffset, pitch };
  if (w.homing && missileLock.on && missileLock.id != null) msg.target = missileLock.id;
  ws.send(JSON.stringify(msg));
  if (w.melee) {
    swingT = 1;
    swingDur = Math.max(.22, .85 / Math.max(.2, w.rate || 1));
    rumble(.35, .25, 70);
    return;
  }
  recoil = Math.min(.15, .04 + w.damage * w.pellets * .0003);
  rumble(.3, .5, 60);
}

// ---------- main loop ----------
let last = performance.now(), acc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  const gp0 = getPad();
  if (padRebinding) pollPadRebind(gp0);
  if (!joined) {
    const gp = gp0;
    if (gp && gp.buttons[padmap.pause]?.pressed) { padStartPrev = true; join(); }
    renderer.render(scene, camera);
    return;
  }
  const gp = gp0;
  const startDown = !!gp?.buttons[padmap.pause]?.pressed;
  if (startDown && !padStartPrev) togglePause();
  padStartPrev = startDown;
  if (paused) { renderer.render(scene, camera); return; }

  let mx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  let mz = (keys.fwd ? 1 : 0) - (perk === 'backfire' ? 0 : (keys.back ? 1 : 0));
  if (settings.touch) { mx += touchMove.x; mz += touchMove.z; }
  let sprint = !!keys.sprint, jump = !!keys.jump;
  if (perk === 'hopper') sprint = false;
  let padFire = false;
  const padAim = !!gp && (gp.buttons[padmap.ads]?.value ?? 0) > .4;
  const ads = adsHeld || padAim;
  updateLock(dt, ads && me.alive);
  if (gp) {
    const b = i => !!gp.buttons[i]?.pressed;
    mx += dz(gp.axes[0]); mz -= dz(gp.axes[1]);
    const rx = dz(gp.axes[2]), ry = dz(gp.axes[3]);
    const look = settings.sensitivity * settings.padSensitivity * (ads ? settings.adsSensitivity : 1);
    yaw -= rx * Math.abs(rx) * 3.2 * look * dt;
    pitch = Math.max(-1.5, Math.min(1.5, pitch - ry * Math.abs(ry) * 2.4 * look * dt));
    padFire = (gp.buttons[padmap.fire]?.value ?? 0) > .4;
    if (padFire && !padPrev.fire) fireEdge = true;
    if (b(padmap.jump)) jump = true;
    if (b(padmap.sprint)) sprint = true;
    if (b(padmap.prev) && !padPrev.prev) cycleWeapon(-1);
    if (b(padmap.next) && !padPrev.next) cycleWeapon(1);
    padPrev = { fire: padFire, prev: b(padmap.prev), next: b(padmap.next) };
  }
  const len = Math.hypot(mx, mz);
  const backHeld = perk === 'backfire' && (keys.back || mz < -.01);
  if (perk === 'backfire' && mz < 0) mz = 0;
  if (len > 1) { mx /= len; mz /= len; }
  if (settings.autoAim && me.alive && (ads || fireHeld || padFire)) aimAssist(dt);

  if (me.alive) {
    const speed = (sprint ? 9 : 6) * (ads ? .55 : 1) * (me.up?.speed || 1) * (perk === 'tank' ? .8 : perk === 'glass' ? 1.2 : 1);
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rxv = Math.cos(yaw), rzv = -Math.sin(yaw);
    pos.x += (fx * mz + rxv * mx) * speed * dt;
    pos.z += (fz * mz + rzv * mx) * speed * dt;
    const gy = walkHeight(pos.x, pos.z, pos.y);
    const moon = gfx.m > 0;
    const grav = moon ? (gfx.mg > 0 ? gfx.mg : 8) : 22;
    if (jump && pos.y <= gy + .01) vy = moon ? (gfx.mj > 0 ? gfx.mj : 8) : (perk === 'hopper' ? 11.25 : 7.5);
    vy -= grav * dt; pos.y += vy * dt;
    const climb = gy > terrainHeight(pos.x, pos.z) + 1e-6;
    if (pos.y <= gy || (climb && vy <= 0 && pos.y - gy <= STEP_UP)) { pos.y = gy; vy = 0; }
    collide(.4);
    const w = items.weapons[me.cur];
    if (w && ((fireEdge) || ((fireHeld || padFire) && w.auto))) tryShoot(fireEdge);
    if (perk === 'backfire' && backHeld) tryShoot(false, Math.PI);
  }
  fireEdge = false;

  acc += dt;
  if (acc >= .05) { acc = 0; if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'state', p: [pos.x, pos.y, pos.z], yaw, pitch })); }

  recoil *= Math.pow(.001, dt);
  const adsTime = Math.max(.04, +items?.weapons?.[me.cur]?.adsTime || .15);
  adsBlend = Math.max(0, Math.min(1, adsBlend + (ads ? 1 / adsTime : -1 / (adsTime * .7)) * dt));
  const fovNow = perkFov() * (1 - .32 * adsBlend);
  if (Math.abs(camera.fov - fovNow) > .01) { camera.fov = fovNow; camera.updateProjectionMatrix(); }
  camera.position.set(pos.x, pos.y + (me.alive ? 1.6 : .4), pos.z);
  camera.rotation.set(pitch + recoil, yaw, me.alive ? 0 : .5);
  updateViewmodel();
  gunMesh.position.x = (settings.leftHand ? .26 : -.26) * adsBlend;
  gunMesh.position.z += (0 - gunMesh.position.z) * .3 + recoil * 0.5;
  const swAng = swingT > 0 ? swingAngle(1 - swingT) : 0;
  gunMesh.rotation.x = swAng;
  gunMesh.rotation.z = swAng * (settings.leftHand ? .3 : -.3);
  gunMesh.position.y = -Math.max(0, -swAng) * .04;
  gunMesh.position.z -= Math.max(0, -swAng) * .04;
  swingT = Math.max(0, swingT - dt / swingDur);

  const k = 1 - Math.exp(-15 * dt);
  for (const e of players.values()) {
    e.mesh.position.x += (e.tx - e.mesh.position.x) * k;
    e.mesh.position.y += (e.ty - e.mesh.position.y) * k;
    e.mesh.position.z += (e.tz - e.mesh.position.z) * k;
    e.mesh.rotation.y += wrapAngle(e.tyaw - e.mesh.rotation.y) * k;
    e.mesh.rotation.x = e.alive ? 0 : -Math.PI / 2;
    animateWalk(e, dt);
  }
  for (const e of zombies.values()) {
    e.mesh.position.x += (e.tx - e.mesh.position.x) * k;
    e.mesh.position.z += (e.tz - e.mesh.position.z) * k;
    const y0 = e.mesh.position.y;
    const targetY = Number.isFinite(e.ty) ? e.ty : terrainHeight(e.tx, e.tz);
    e.mesh.position.y += (targetY - y0) * k;
    e.mesh.rotation.y += wrapAngle(e.tr - e.mesh.rotation.y) * k;
    const stun = e.stun > 0 && !e.fly;
    e.mesh.rotation.x = stun ? -.3 : 0;
    e.mesh.rotation.z = stun ? Math.sin(now / 70) * .18 * Math.min(1, e.stun * 2) : 0;
    if (e.fly) animateBird(e, dt, (e.mesh.position.y - y0) / Math.max(dt, 1e-3));
    else if (e.horse) animateHorse(e, dt);
    else animateWalk(e, dt);
  }
  const t = now / 1000;
  for (const e of pickups.values()) {
    e.mesh.position.y = terrainHeight(e.mesh.position.x, e.mesh.position.z) + .9;
    e.mesh.rotation.y = t * 2; e.holder.position.y = Math.sin(t * 3) * .15;
  }
  for (const e of rockets.values()) {
    e.mesh.position.x += (e.tx - e.mesh.position.x) * k;
    e.mesh.position.y += (e.ty - e.mesh.position.y) * k;
    e.mesh.position.z += (e.tz - e.mesh.position.z) * k;
    if (e.dir) e.mesh.quaternion.setFromUnitVectors(NEG_Z, e.dir);
  }
  for (let i = booms.length - 1; i >= 0; i--) {
    const b = booms[i]; b.life -= dt;
    const f = 1 - Math.max(0, b.life) / b.max;
    b.m.scale.setScalar(b.radius * (.2 + .8 * f));
    b.m.material.opacity = .55 * (1 - f);
    if (b.life <= 0) { scene.remove(b.m); b.m.geometry.dispose(); b.m.material.dispose(); booms.splice(i, 1); }
  }
  for (let i = bursts.length - 1; i >= 0; i--) {
    const b = bursts[i]; b.life -= dt; b.v.y -= 15 * dt; b.m.position.addScaledVector(b.v, dt);
    if (b.life <= 0) { scene.remove(b.m); bursts.splice(i, 1); }
  }
  for (let i = tracers.length - 1; i >= 0; i--) {
    const tr = tracers[i]; tr.life -= dt; tr.line.material.opacity = Math.max(0, tr.life / .08);
    if (tr.life <= 0) { scene.remove(tr.line); tr.line.geometry.dispose(); tracers.splice(i, 1); }
  }
  updateHud();
  renderer.render(scene, camera);
}

function updateHud() {
  $('hp').style.width = Math.max(0, me.hp) + '%';
  const w = items.weapons[me.cur];
  $('weapon').textContent = w ? `${w.name}  ${w.infinite ? '∞' : (me.ammo[me.cur] || 0)}` : '';
  const buffs = [];
  if (gfx.d > 0) buffs.push(`Double damage ${gfx.d}s`);
  if (gfx.i > 0) buffs.push(`Invulnerable ${gfx.i}s`);
  if (gfx.b > 0) buffs.push(`Bullet time ${gfx.b}s`);
  if (gfx.m > 0) buffs.push(`Moon gravity ${gfx.m}s`);
  if (gfx.wm) buffs.push(`This wave: ${waveModText(gfx.wm)}`);
  else if (gfx.nw) buffs.push(`Next wave: ${waveModText(gfx.nw)}`);
  const ups = [];
  if (me.up) {
    const pct = v => Math.round((v - 1) * 100);
    if (pct(me.up.speed)) ups.push(`Speed +${pct(me.up.speed)}%`);
    if (pct(me.up.health)) ups.push(`Health +${pct(me.up.health)}%`);
    if (pct(me.up.drop)) ups.push(`Drop rate +${pct(me.up.drop)}%`);
  }
  if (perk) buffs.push(`Perk: ${perkName()}`);
  $('buff').textContent = buffs.join('  ');
  $('ups').textContent = ups.join('\n');
  $('down').style.display = me.alive ? 'none' : 'block';
  $('mapname').textContent = mapName;
  $('wave').textContent = wave.state === 'intermission' ? `Wave ${wave.n + 1} in ${wave.timer}s`
    : wave.state === 'over' ? `Game over - restarting in ${wave.timer}s` : `Wave ${wave.n} - zombies left: ${wave.left}`;
  $('score').style.outline = keys.scores ? '2px solid #fff' : 'none';
}

// ---------- networking ----------
function flash(el, cls, ms) { el.classList.add(cls); setTimeout(() => el.classList.remove(cls), ms); }
function onMessage(m) {
  switch (m.t) {
    case 'welcome':
      myId = m.id; items = m.items; arena = m.arena; obstacles = m.obstacles; terrain = m.map?.terrain || null; buildWorld(obstacles);
      mapName = m.map?.name || '';
      perk = PERK_IDS.has(m.perk) ? m.perk : '';
      localStorage.setItem('bz-perk', perk); renderPerks();
      if (m.spawn) { spawnPos = m.spawn; pos.x = m.spawn.x; pos.z = m.spawn.z; pos.y = terrainHeight(pos.x, pos.z); }
      joined = true; $('menu').style.display = 'none'; $('hud').style.display = 'block';
      applyTouchUi();
      if (!settings.touch) { try { const pl = renderer.domElement.requestPointerLock?.(); pl?.catch?.(() => {}); } catch {} }
      break;
    case 'items': items = m.items; shownWeapon = ''; break;
    case 'restart':
      if (m.spawn) { pos.x = m.spawn[0]; pos.z = m.spawn[2]; pos.y = terrainHeight(pos.x, pos.z); vy = 0; }
      closePause();
      break;
    case 'map':
      arena = m.arena; obstacles = m.obstacles; terrain = m.map?.terrain || null; buildWorld(obstacles);
      barricades.clear();
      mapName = m.map?.name || '';
      if (m.spawn) { spawnPos = m.spawn; pos.x = m.spawn.x; pos.z = m.spawn.z; pos.y = terrainHeight(pos.x, pos.z); vy = 0; }
      break;
    case 'snap': onSnap(m); break;
    case 'me': {
      const wasAlive = me.alive;
      Object.assign(me, { hp: m.hp, maxHp: m.maxHp, up: m.up, alive: m.alive, weapons: m.weapons, ammo: m.ammo });
      if (m.cur !== me.cur && performance.now() - selectedAt > 400) me.cur = m.cur;
      if (!wasAlive && m.alive) { pos.x = spawnPos.x; pos.z = spawnPos.z; pos.y = 0; }
      break;
    }
    case 'msg': toast(m.text); break;
    case 'hit': flash($('cross'), m.head ? 'head' : 'hit', 100); beep(m.kill ? 900 : 600, .06, 'sine', .05); break;
    case 'hurt':
      $('vig').style.boxShadow = 'inset 0 0 160px 40px rgba(255,0,30,.7)';
      setTimeout(() => { $('vig').style.boxShadow = 'inset 0 0 160px 40px rgba(255,0,30,0)'; }, 150);
      rumble(.8, .8, 150); beep(70, .15, 'sawtooth', .08); break;
    case 'boom': explodeFx(m.x, m.y, m.z, m.r, m.color); beep(80, .25, 'sawtooth', .09); break;
    case 'bdown': burst(new THREE.Vector3(m.x, m.y, m.z), m.color || '#b07a3f'); beep(120, .18, 'sawtooth', .06); break;
    case 'placed': beep(300, .06, 'sine', .05); break;
    case 'fx': {
      const w = items.weapons[m.w];
      const mine = m.id === myId;
      let from;
      if (mine) from = muzzleWorld();
      else {
        const e = players.get(m.id);
        if (e?.gun?.userData.muzzle) { e.gun.updateWorldMatrix(true, false); from = e.gun.localToWorld(e.gun.userData.muzzle.clone()); }
        else from = new THREE.Vector3(...m.from);
      }
      for (const to of m.to || []) addTracer(from, new THREE.Vector3(...to));
      beep(w?.pitch ?? 250, .09, 'square', mine ? .07 : .025);
      break;
    }
  }
}
function openPause() {
  if (!joined || paused) return;
  paused = true; fireHeld = false; fireEdge = false; adsHeld = false; adsBlend = 0;
  releaseLock();
  camera.fov = settings.fov; camera.updateProjectionMatrix();
  for (const k in keys) keys[k] = false;
  tStickEnd(); tLookId = null;
  $('pause').classList.add('show');
  $('hint').style.display = 'none';
  applyTouchUi();
  document.exitPointerLock?.();
}
function closePause() {
  if (!paused) return;
  paused = false; rebinding = null;
  for (const id of ['pause', 'settings', 'confirm']) $(id).classList.remove('show');
  applyTouchUi();
  if (!joined) return;
  $('hint').style.display = 'none';
  try { renderer.domElement.requestPointerLock?.()?.catch?.(() => {}); } catch {}
  setTimeout(() => { if (joined && !paused && !settings.touch && !document.pointerLockElement) $('hint').style.display = 'block'; }, 400);
}
function togglePause() { paused ? closePause() : openPause(); }
function exitGame() {
  paused = false;
  for (const id of ['pause', 'settings', 'confirm']) $(id).classList.remove('show');
  rebinding = null; padRebinding = null;
  leaving = true;
  try { ws?.close(); } catch {}
}
function codeName(c) {
  if (!c) return 'unbound';
  const names = { Space: 'Space', ShiftLeft: 'L Shift', ShiftRight: 'R Shift', ControlLeft: 'L Ctrl', ControlRight: 'R Ctrl', AltLeft: 'L Alt', AltRight: 'R Alt', Tab: 'Tab', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  return names[c] || c.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ');
}
function renderKeymap() {
  const box = $('s-keys'); if (!box) return;
  box.innerHTML = '';
  for (const a in DEFAULT_KEYS) {
    const row = document.createElement('div'); row.className = 'keyrow';
    const label = document.createElement('span'); label.textContent = KEY_LABELS[a] || a;
    const btn = document.createElement('button');
    btn.textContent = rebinding === a ? 'press a key…' : codeName(keymap[a]);
    if (rebinding === a) btn.classList.add('listening');
    btn.onclick = () => { rebinding = a; renderKeymap(); };
    row.append(label, btn); box.append(row);
  }
  $('s-labels').checked = settings.labels;
  $('s-lefthand').checked = settings.leftHand;
  $('s-touch').checked = settings.touch;
  $('s-cross').value = settings.crosshair;
}
function renderPadmap() {
  const box = $('s-pad'); if (!box) return;
  box.innerHTML = '';
  for (const a in DEFAULT_PAD) {
    const row = document.createElement('div'); row.className = 'keyrow';
    const label = document.createElement('span'); label.textContent = PAD_LABELS[a] || a;
    const btn = document.createElement('button');
    btn.textContent = padRebinding === a ? 'press a button…' : padButtonName(padmap[a]);
    if (padRebinding === a) btn.classList.add('listening');
    btn.onclick = () => { padRebinding = a; padDownPrev = []; renderPadmap(); };
    row.append(label, btn); box.append(row);
  }
}
function openSettings() {
  $('s-fov').value = settings.fov; $('s-fovv').textContent = settings.fov;
  $('s-fog').value = settings.fog; $('s-fogv').textContent = settings.fog;
  $('s-sens').value = settings.sensitivity; $('s-sensv').textContent = settings.sensitivity.toFixed(2);
  $('s-adsens').value = settings.adsSensitivity; $('s-adsensv').textContent = settings.adsSensitivity.toFixed(2);
  $('s-padsens').value = settings.padSensitivity; $('s-padsensv').textContent = settings.padSensitivity.toFixed(2);
  $('s-aimstrength').value = settings.autoAimStrength; $('s-aimstrengthv').textContent = settings.autoAimStrength.toFixed(2);
  $('s-autoaim').checked = settings.autoAim;
  $('s-touch').checked = settings.touch;
  renderKeymap();
  renderPadmap();
  $('settings').classList.add('show');
}
$('p-resume').onclick = closePause;
$('p-editor').onclick = () => window.open('/editor', '_blank');
$('p-restart').onclick = () => $('confirm').classList.add('show');
$('p-settings').onclick = openSettings;
$('menu-settings').onclick = openSettings;
$('p-exit').onclick = exitGame;
$('c-no').onclick = () => $('confirm').classList.remove('show');
$('c-yes').onclick = () => {
  $('confirm').classList.remove('show');
  if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'restart' }));
  closePause();
};
$('s-back').onclick = () => { rebinding = null; padRebinding = null; renderKeymap(); renderPadmap(); $('settings').classList.remove('show'); };
$('s-reset').onclick = () => { for (const a in DEFAULT_KEYS) keymap[a] = DEFAULT_KEYS[a]; saveKeymap(); renderKeymap(); };
$('s-padreset').onclick = () => { for (const a in DEFAULT_PAD) padmap[a] = DEFAULT_PAD[a]; savePadmap(); renderPadmap(); };
$('s-fov').oninput = e => { settings.fov = +e.target.value; $('s-fovv').textContent = settings.fov; applySettings(); saveSettings(); };
$('s-fog').oninput = e => { settings.fog = +e.target.value; $('s-fogv').textContent = settings.fog; applySettings(); saveSettings(); };
$('s-labels').onchange = e => { settings.labels = e.target.checked; applySettings(); saveSettings(); };
$('s-lefthand').onchange = e => { settings.leftHand = e.target.checked; applySettings(); saveSettings(); };
$('s-touch').onchange = e => { settings.touch = e.target.checked; applySettings(); saveSettings(); };
$('s-cross').onchange = e => { settings.crosshair = e.target.value; applySettings(); saveSettings(); };
$('s-sens').oninput = e => { settings.sensitivity = +e.target.value; $('s-sensv').textContent = settings.sensitivity.toFixed(2); saveSettings(); };
$('s-adsens').oninput = e => { settings.adsSensitivity = +e.target.value; $('s-adsensv').textContent = settings.adsSensitivity.toFixed(2); saveSettings(); };
$('s-padsens').oninput = e => { settings.padSensitivity = +e.target.value; $('s-padsensv').textContent = settings.padSensitivity.toFixed(2); saveSettings(); };
$('s-aimstrength').oninput = e => { settings.autoAimStrength = +e.target.value; $('s-aimstrengthv').textContent = settings.autoAimStrength.toFixed(2); saveSettings(); };
$('s-autoaim').onchange = e => { settings.autoAim = e.target.checked; saveSettings(); };
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', name: $('name').value.trim() || 'Player', perk }));
  ws.onmessage = e => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    joined = false; paused = false; rebinding = null; padRebinding = null; fireHeld = false;
    for (const id of ['pause', 'settings', 'confirm']) $(id).classList.remove('show');
    $('menu').style.display = 'flex'; $('hud').style.display = 'none';
    $('status').textContent = leaving ? 'Left the game.' : 'Disconnected from server. Reload to retry.';
    leaving = false;
    document.exitPointerLock?.();
  };
  ws.onerror = () => { $('status').textContent = 'Cannot reach the server.'; };
}
function join() {
  if (ws && ws.readyState <= 1) return;
  actx = actx || new (window.AudioContext || window.webkitAudioContext)();
  localStorage.setItem('bz-name', $('name').value);
  connect();
}
$('name').value = localStorage.getItem('bz-name') || '';
renderPerks();
$('play').addEventListener('click', join);
$('name').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
addEventListener('gamepadconnected', e => { $('status').textContent = `Gamepad detected: ${e.gamepad.id}`; });
requestAnimationFrame(frame);
/* debug hook (opt-in via ?debug) */
if (location.search.includes('debug')) window.__game = { get obstacles() { return obstacles; }, set obstacles(v) { obstacles = v; }, worldGroup, buildWorld, collide, pos, arena: () => arena, gunMesh, assets, pickupProp, heldGun, pickups, players, rockets, camera, scene, me, updateViewmodel, renderer, terrainHeight, get terrain() { return terrain; } };

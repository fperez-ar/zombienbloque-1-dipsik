// Simple city generator for the map editor.
// Pure (no DOM, no three.js): returns blocks in the map schema.
// Streets form a regular grid; every cell between streets holds perLot x perLot
// building slots. Buildings are placed inside their own slot, so they never
// overlap each other; overlaps with `avoid` rects are resolved by moving the
// candidate inside its slot or skipping it.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = v => Math.round(v * 100) / 100;
const overlap = (a, b, pad = 0) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pad && Math.abs(a.z - b.z) < (a.d + b.d) / 2 + pad;

export function makeRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const CITY_DEFAULTS = {
  size: 200, seed: 1, cells: 0, lot: 22, street: 8, alley: 2.5, perLot: 2,
  inset: 1.5, density: 0.85, heightScale: 1, autoModel: true, defaultSize: true, avoid: []
};

const ZONES = {
  // far from the center
  outer: ['house_a', 'house_a_timber', 'house_a_brick', 'house_b', 'house_b_porch', 'house_b_attic', 'store_auto', 'store_cafe', 'store'],
  // between center and edge
  mid: ['house_a', 'house_a_brick', 'house_b_attic', 'store', 'store_cafe', 'store_auto', 'office_brick', 'apartment'],
  // downtown
  core: ['apartment', 'apartment_slab', 'apartment_balcony', 'office', 'office_glass', 'office_brick', 'store', 'store_cafe']
};

function pool(zone, models) {
  const ids = zone < 0.3 ? ZONES.core : zone < 0.65 ? ZONES.mid : ZONES.outer;
  const byId = new Map(models.map(m => [m.id, m]));
  const out = ids.map(id => byId.get(id)).filter(Boolean);
  return out.length ? out : models.filter(m => m.id !== 'stairs');
}

function fit(dims, maxW, maxD) {
  const s = Math.min(1, maxW / dims[0], maxD / dims[1]);
  return { w: dims[0] * s, d: dims[1] * s, s };
}

function choose(rng, list) {
  return list[Math.floor(rng() * list.length) % list.length];
}

export function generateCity(opts = {}, models = []) {
  const o = { ...CITY_DEFAULTS, ...opts };
  const rng = makeRng(o.seed);
  const size = clamp(+o.size || 200, 20, 2000);
  const street = clamp(+o.street || 8, 1, 60);
  let lot = clamp(+o.lot || 22, 5, 120);
  const maxCells = Math.max(1, Math.floor((size - street) / (lot + street)));
  const cells = clamp(Math.round(+o.cells || maxCells), 1, maxCells);
  // shrink the lots when the requested grid does not fit the map
  const pitchMax = (size - street) / cells;
  if (lot + street > pitchMax) lot = Math.max(5, pitchMax - street);
  const pitch = lot + street;
  const half = (cells * pitch + street) / 2;

  const alley = clamp(+o.alley ?? 2.5, 0, 12);
  const slotsFit = n => { let p = clamp(Math.round(n), 1, 4); while (p > 1 && (lot - alley * (p - 1)) / p < 4) p--; return p; };
  const slotSize = p => (lot - alley * (p - 1)) / p;
  const insetOf = s => clamp(+o.inset ?? 1.5, 0, Math.max(0, s / 2 - 1));
  const perLot = slotsFit(+o.perLot ?? 2);
  const slot = slotSize(perLot);
  const inset = insetOf(slot);
  const density = clamp(+o.density ?? 0.85, 0, 1);
  const heightScale = clamp(+o.heightScale ?? 1, 0.2, 4);
  const avoid = Array.isArray(o.avoid) ? o.avoid : [];

  const blocks = [], placed = [];
  const road = (x, z, w, d) => blocks.push({ x: r2(x), z: r2(z), w: r2(w), d: r2(d), h: 0.06, kind: 'road', solid: false });

  for (let i = 0; i <= cells; i++) road(-half + street / 2 + i * pitch, 0, street, half * 2);
  for (let j = 0; j <= cells; j++) {
    const z = -half + street / 2 + j * pitch;
    for (let i = 0; i < cells; i++) road(-half + street + i * pitch + lot / 2, z, lot, street);
  }

  let buildings = 0, skipped = 0;
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const lotX = -half + street + i * pitch, lotZ = -half + street + j * pitch;
      // downtown lots are not subdivided: they hold one large building
      const lotZone = Math.max(Math.abs(lotX + lot / 2), Math.abs(lotZ + lot / 2)) / half;
      const pl = lotZone < 0.3 ? 1 : perLot;
      const cell = slotSize(pl), ins = insetOf(cell);
      for (let sy = 0; sy < pl; sy++) for (let sx = 0; sx < pl; sx++) {
        const cx = lotX + sx * (cell + alley) + cell / 2;
        const cz = lotZ + sy * (cell + alley) + cell / 2;
        if (rng() > density) { skipped++; continue; }
        const maxW = cell - ins * 2, maxD = cell - ins * 2;
        if (maxW < 2.5 || maxD < 2.5) { skipped++; continue; }

        const zone = Math.max(Math.abs(cx), Math.abs(cz)) / half;
        let model = null, dims = null;
        if (o.autoModel) {
          const list = pool(zone, models);
          if (!o.defaultSize) model = choose(rng, list);
          else {
            let best = null;
            for (let t = 0; t < 8 && !dims; t++) {
              const m = choose(rng, list);
              const f = fit(m.dims, maxW, maxD);
              if (f.s >= 0.55) { model = m; dims = { w: f.w, d: f.d, h: m.dims[2] }; }
              else if (!best || f.s > best.f.s) best = { m, f };
            }
            if (!dims && best && best.f.s >= 0.2) {
              model = best.m; dims = { w: best.f.w, d: best.f.d, h: best.m.dims[2] };
            } else if (!dims) model = (best && best.m) || choose(rng, list);
          }
        }
        if (!dims) dims = {
          w: maxW * (0.55 + rng() * 0.45),
          d: maxD * (0.55 + rng() * 0.45),
          h: model ? model.dims[2] : 4 + Math.round(rng() * 5) * 1.5
        };
        const w = dims.w, d = dims.d;
        if (w < 1.5 || d < 1.5) { skipped++; continue; }
        const h = Math.max(0.5, dims.h * heightScale);

        const slackX = Math.max(0, (maxW - w) / 2), slackZ = Math.max(0, (maxD - d) / 2);
        let ok = false, bx = cx, bz = cz;
        for (let t = 0; t < 8; t++) {
          if (t) { bx = cx + (rng() * 2 - 1) * slackX; bz = cz + (rng() * 2 - 1) * slackZ; }
          const cand = { x: bx, z: bz, w, d };
          if (placed.some(q => overlap(cand, q, 0.3)) || avoid.some(q => overlap(cand, q, 0.2))) continue;
          ok = true; break;
        }
        if (!ok) { skipped++; continue; }
        const b = {
          x: r2(bx), z: r2(bz), w: r2(w), d: r2(d), h: r2(h),
          rot: 0, kind: 'building', c: Math.floor(rng() * 5), solid: true
        };
        if (model) b.model = model.id;
        placed.push({ x: b.x, z: b.z, w: b.w, d: b.d });
        blocks.push(b);
        buildings++;
      }
    }
  }

  return {
    blocks,
    stats: {
      cells, lot: r2(lot), street, alley, perLot, slot: r2(slot), half: r2(half),
      size: r2(half * 2), buildings, roads: blocks.length - buildings, skipped,
      fits: half * 2 <= size + 0.01
    }
  };
}

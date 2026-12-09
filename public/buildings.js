// Building model catalog. Ids must match /models/buildings/<id>.glb and the
// whitelist in server.js (sanitizeBlock).
// dims: intended block [width, depth, height] in meters. The editor's
// "Default dimensions" button applies it. Heights are chosen so every interior
// storey (buildings.enter.json levels/top) stays above MIN_STOREY.
export const BUILDING_MODELS = [
  { id: 'house_a', label: 'Building A — house', dims: [10, 10, 7.5] },
  { id: 'house_b', label: 'Building B — cottage', dims: [9, 10, 8] },
  { id: 'apartment', label: 'Building C — apartments', dims: [14, 13, 27] },
  { id: 'office', label: 'Building D — office tower', dims: [13, 13, 19] },
  { id: 'store', label: 'Building E — store', dims: [12, 11, 6.5] },
  { id: 'house_a_brick', label: 'Building A2 — brick house', dims: [11, 9, 7.5] },
  { id: 'house_a_timber', label: 'Building A3 — timber cottage', dims: [9, 10, 7.5] },
  // Enterable shells, doors, interior storeys: /buildings.enter.json, written by
  // tools/make_buildings.py and read by client.js + server.js.
  { id: 'house_a_open', label: 'Building A4 — open house (enterable)', dims: [10, 9, 7.5] },
  { id: 'house_b_attic', label: 'Building B2 — mansard cottage', dims: [10, 10, 9] },
  { id: 'house_b_porch', label: 'Building B3 — porch cottage', dims: [9, 10, 7.5] },
  { id: 'apartment_slab', label: 'Building C2 — slab block', dims: [16, 15, 20] },
  { id: 'apartment_balcony', label: 'Building C3 — balcony block', dims: [13, 13, 18] },
  { id: 'office_glass', label: 'Building D2 — glass tower', dims: [14, 13, 26] },
  { id: 'office_brick', label: 'Building D3 — brick offices', dims: [12, 11, 19] },
  { id: 'store_cafe', label: 'Building E2 — cafe', dims: [8, 11, 6.5] },
  { id: 'store_auto', label: 'Building E3 — auto shop', dims: [12, 11, 6.5] },
  { id: 'stairs', label: 'Stairs — walkable flight', dims: [2, 6, 3.2] }
];

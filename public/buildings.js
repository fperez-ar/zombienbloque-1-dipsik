// Building model catalog. Ids must match /models/buildings/<id>.glb and the
// whitelist in server.js (sanitizeBlock).
export const BUILDING_MODELS = [
  { id: 'house_a', label: 'Building A — house' },
  { id: 'house_b', label: 'Building B — cottage' },
  { id: 'apartment', label: 'Building C — apartments' },
  { id: 'office', label: 'Building D — office tower' },
  { id: 'store', label: 'Building E — store' },
  { id: 'house_a_brick', label: 'Building A2 — brick house' },
  { id: 'house_a_timber', label: 'Building A3 — timber cottage' },
  { id: 'house_b_attic', label: 'Building B2 — mansard cottage' },
  { id: 'house_b_porch', label: 'Building B3 — porch cottage' },
  { id: 'apartment_slab', label: 'Building C2 — slab block' },
  { id: 'apartment_balcony', label: 'Building C3 — balcony block' },
  { id: 'office_glass', label: 'Building D2 — glass tower' },
  { id: 'office_brick', label: 'Building D3 — brick offices' },
  { id: 'store_cafe', label: 'Building E2 — cafe' },
  { id: 'store_auto', label: 'Building E3 — auto shop' },
  { id: 'stairs', label: 'Stairs — walkable flight' }
];

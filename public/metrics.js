/* Player / walker metrics shared by the browser client and the Node server.
   client.js imports it as an ES module; server.js requires it (Node >= 22.12
   supports require() of ESM). Single source of truth - do not re-declare. */
export const STEP_UP = 0.55;     // max step / ramp rise a walker climbs without jumping
export const MIN_STOREY = 2.3;   // shortest interior storey that still fits the player
export const STOREY_SCALE = 1.5; // generated storeys are this much taller than the model bands
export const WALK_IN = 1.7;      // an opening must be this tall (world units) to walk through

/* Interior storeys for a block of height `top` and a model band count `levels`.
   Bands are capped so a storey clears MIN_STOREY, then thinned by STOREY_SCALE:
   a storey 50% taller means the same building holds fewer of them. */
export function interiorLevels(levels, top) {
  const bands = Math.min(Math.max(1, levels || 1), Math.max(1, Math.floor(top / MIN_STOREY)));
  return Math.max(1, Math.round(bands / STOREY_SCALE));
}

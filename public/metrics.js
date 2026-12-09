/* Player / walker metrics shared by the browser client and the Node server.
   client.js imports it as an ES module; server.js requires it (Node >= 22.12
   supports require() of ESM). Single source of truth - do not re-declare. */
export const STEP_UP = 0.55;     // max step / ramp rise a walker climbs without jumping
export const MIN_STOREY = 2.3;   // shortest interior storey that still fits the player
export const WALK_IN = 1.7;      // an opening must be this tall (world units) to walk through

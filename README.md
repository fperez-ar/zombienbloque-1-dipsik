# Block Zombies — LAN zombie FPS with map editor

Voxel-style LAN shooter. Node server, browser client (three.js), plus a map
editor that builds playable levels from real OpenStreetMap data.

## Run

Requires Node >= 22.12 (`.nvmrc` pins 24; `nvm use`).

    npm install
    npm start

Server listens on port 3000 by default (`PORT=3111 npm start` to change).

Logging is controlled by `LOG_LEVEL` (`debug|info|warn|error|silent`, default `info`). Zombie attacks on players are logged at `info`, e.g. `LOG_LEVEL=debug npm start`.

- Game:    http://localhost:3000/
- Editor:  http://localhost:3000/editor

Share the LAN address printed at boot with other players.

## Editor quick tour

Toolbar: map name and size, Import OSM, City, Items & drops, Maps, Undo, Redo,
Save, Play.

Tools (left side, keys in brackets):

- Select [V] — click a block or spawn, drag to move, drag a corner handle to
  resize, drag the round handle above the block to rotate it. Rotation snaps to
  5°, `R` turns the selection 15° (`Shift+R` 90°), `Alt` frees the angle.
  Rotation applies to every kind, including road and water. `Alt` also disables
  position/size snapping.
- Block [B] — drag a rectangle to add a building. Set kind (building, wall,
  road, water), height and building model in the inspector. The model dropdown
  offers Block (plain box) and fifteen low-poly buildings (see **Models**).
- Player [P], Zombie [Z], Item [I] — click to place a spawn point. Item spawns
  get an item name and a respawn time.
- Erase [X] — click to delete.

The view is a true 3D viewport. Use the buttons in the bottom-right corner or
the number keys to switch: `1` top-down (2D), `2` isometric, `3` free.

- In every view, pan with the right mouse button, middle button or `Space` +
  drag, and zoom with the wheel (the point under the cursor stays put).
- In the free view, drag with the right mouse button to orbit the camera and
  `Shift` + right-drag to pan.

`Delete` removes the selection, `Ctrl+Z` / `Ctrl+Shift+Z` undo and redo,
`Ctrl+S` saves.

## City generator

`City…` opens a side panel that generates a city of streets and buildings. The
result is drawn as a translucent preview while you change the parameters, so
the map stays visible and you can still pan and zoom.

- `seed` — same seed and parameters give the same city. `New seed` shuffles.
- `cells` — city grid size in lots per side. `0` fills the map.
- `lot m` — lot side in meters. `street m` — street width. `alley m` and
  `per lot` split each lot into 1 to 4 building slots.
- `inset m` — gap between a building and the edge of its slot.
- `density` — share of slots that get a building.
- `height ×` — height multiplier for every building.
- `auto models` — pick a building model per block from the catalogue. Lots near
  the center get towers, the edge gets houses and stores.
- `default size` — size buildings with the model's intended width, depth and
  height, scaled down to fit the slot.
- `keep blocks` — keep the blocks already on the map and place new buildings
  around them. Without it, the city replaces every block.

`Apply` writes the blocks (one undo step). `Esc` or `✕` drops the preview.
Buildings never overlap each other: the generator moves a building inside its
slot, and skips it when no free spot is left.

## Elevation

Imports also fetch SRTM elevation (about 30 m resolution) and store a height
grid on the map. The editor shades it; the game builds walkable sloped ground,
places blocks on the terrain, and lets players and zombies climb hills.

Terrain tiles are cached in `.cache/terrain`; the first import of a new area
needs network access.

## Blender + Blosm (accurate buildings)

The importer can call Blender headless with the
[Blosm](https://github.com/vvoovv/blosm) add-on instead of approximating
footprints in JavaScript. Blosm reads the same imported OSM data and builds
real footprints and heights, including `building:part` pieces and `min_height`.
The exporter then fits an oriented box to every building object and returns
blocks (`w`, `d`, `h`, `rot`, elevation offset) to the server.

Requirements:

- Blender 4.5+ with the Blosm add-on installed (Blender 5.0 tested).
- `blender` on `PATH`, or set `BLENDER=/path/to/blender`.

The checkbox is per-browser (`localStorage`). The server route is
`GET /api/osm-blosm?lat=&lon=&size=&name=`. Timeout: `BLOSM_TIMEOUT` ms
(default 240000). Blender work files live in `~/.cache/zumbi-blosm`.

## Import a square from OpenStreetMap

1. Open **Import OSM…**.
2. Search a place (Nominatim), or pan and zoom the tile map yourself.
3. Drag a square over the territory. The footer shows the size in meters
   (40–1200 m allowed). A rotated square needs extra map data around it
   (`size × (|cos|+|sin|)`, up to 1697 m at 45°); tick **Allow large rotated
   area** to lift the 1200 m data cap to 2000 m.
4. Type a map name (the import becomes a new map, nothing is overwritten).
5. Optional: tick **Accurate buildings** to run Blosm inside Blender (see
   below). Slower, but uses real footprints and heights.
6. Optional: set **Rotate map** (degrees, clockwise). The imported blocks turn
   around the arena center; the arena grows if the turned blocks need more room.
7. **Import this square**, confirm, then place spawns and press **Save**.

The server queries Overpass for buildings (ways and multipolygon relations,
including courtyards and `building:part` pieces) and highways. Each footprint is
aligned to its own walls: rectangular buildings become one rotated block, other
shapes are split into a few rotated rectangles. Height comes from `height`, then
`building:levels` (+ `roof:levels`), then a typical value for the building type.
Roof canopies, underground and floating parts are skipped, and footprints are
clipped to the square. Roads become flat, non-solid tiles. Large areas are capped at 3000 building blocks and 4000 road
tiles; zoom in when the square is too dense. Elevation comes from SRTM and is
stored with the map (see **Elevation** above).

Public Overpass servers get busy. If a download fails, retry in a minute or use
the **From file** input with an Overpass/Overpass Turbo JSON export.

## Spawn points

- Player spawns are used round-robin for joining players and for revives.
- Zombie spawns are used for wave spawning. If a map has none, zombies spawn on
  a ring around the arena.
- Item spawns place map pickups that respawn after their timer.

## Enemies

All enemies are blocky box characters built in `public/client.js`
(`makeBlocky`, `makeBird`, `makeHorse`) and simulated by `src/server.js`.

- **Zombies** — walkers that follow the nearest live player, collide with
  blocks and hit at melee range.
- **Birds** — flying enemies, from wave 2. A bird dives at the nearest player,
  descends to attack height (player ground + `diveAlt`), hits once, then climbs
  back to cruise altitude for a random `climbMin`–`climbMax` seconds before the
  next dive. Birds ignore blocks, so shoot them in the air. They have a small
  hitbox around the body.
- **Horses** — chargers, from wave 4. A horse keeps its distance, runs away from
  the nearest player for a random `fleeDistance` + 0–`fleeJitter` meters, rears
  up for `chargeDelay` seconds, then charges in a straight line at
  `chargeSpeed` × `speed`. The charge ends at `hitRange` and deals `damage`
  once, or when `chargeDuration` runs out. After a `cooldown` pause the cycle
  repeats. Horses are large, have `hp: 7.5` and a hitbox that covers the whole
  body (`hitWidth`, `hitDepth`, `hitHeight`, `headHeight`).

Spawn chance: each type has `minWave`, `weight`, `weightPerWave` and
`maxWeight`. The chance is `weight + weightPerWave` × (wave − `minWave`),
clamped to `maxWeight`. `normal` takes the chance that is left over.

Enemy stats live in `items/zombies.json`. A bird type is any entry with
`"fly": true` plus these fields:

| field | meaning |
| --- | --- |
| `altMin`, `altMax` | cruise altitude above the ground, meters |
| `diveAlt` | attack altitude above the player, meters |
| `climbMin`, `climbMax` | seconds spent climbing between dives |
| `wing`, `beak` | bird colors |

A horse type is any entry with `"behavior": "charge"` plus these fields:

| field | meaning |
| --- | --- |
| `model` | `horse` selects the horse model |
| `fleeDistance`, `fleeJitter` | flee distance and random extra meters |
| `fleeSpeed` | multiplier for the flee speed |
| `chargeRange` | above this distance the horse walks closer instead of fleeing |
| `chargeSpeed`, `chargeDuration` | charge speed multiplier and charge time, seconds |
| `chargeDelay` | seconds spent rearing up before the charge |
| `cooldown` | pause after a charge, seconds |
| `hitRange` | distance at which the charge lands its hit |
| `mane` | mane and tail color |
| `hitWidth`, `hitDepth`, `hitHeight`, `headHeight` | hitbox size, meters before `scale` |

The server sends the altitude and behavior mode of enemies in the snapshot; the
client animates the wing flap, the horse gallop and the rear-up.

Enemy behaviour is a state machine in `src/zombies.js`. Walkers use `chase`,
`attack` and `siege` (melee a barricade). Birds use `climb` and `dive`. Chargers
use `approach`, `flee`, `windup`, `charge` and `pause`. `src/server.js` calls
`stepZombie(z, env)` for each enemy and injects map helpers, live players and
barricades through `env`. The current state is stored in `z.mode`.

## Items and drops

**Items & drops…** edits the `items/` files for every map: weapon stats (`weapons.json`), zombie
stats (`zombies.json`), pickup effects (`pickups.json`), the drop chance and the weighted drop
table (`drops.json`). Card names are the keys; rename a card and the drop table follows.
**Save items/** writes the files and pushes the new balance to connected players.

`adsTime` on a weapon sets the aim-down-sights time in seconds (default .15);
heavier weapons zoom and settle slower. Switching weapons restarts the blend.

A map can override parts of this config with optional `drops` and `waves`
objects in its JSON.

Powerups are global: a pickup starts one shared timer or queues one shared
modifier for every player. `effect` selects the behavior: `double_damage`,
`invulnerability`, `bullet_time` (slows zombies), `moon_gravity` (lower player
gravity) and `next_wave` (multiplies the spawn weight of the `target` zombie type
by `mult` for the next wave; edit `target` in the items editor dropdown).

### Projectile weapons

A weapon with `"projectile": true` fires a slow rocket instead of a hitscan
shot. The rocket explodes when it hits a block, the ground, the arena wall or
an enemy, and damages every zombie inside `radius` with linear falloff. Fields:

| field | meaning |
| --- | --- |
| `projectileSpeed` | rocket speed, meters/second |
| `damage` | damage at the center of the blast |
| `radius` | blast radius, meters |
| `rate` | shots per second (low firing cadence) |
| `projectileLife` | optional lifetime cap, seconds (default 8) |
| `homing` | optional; when `true`, the missile locks onto a target and arcs toward it |
| `projectileGravity` | vertical pull for a locked missile, m/s² (default 4.5) |
| `startAmmo`, `maxAmmo` | ammo carried and ammo cap |

Rockets damage enemies and barricades. `rocket` is the built-in example.

A homing weapon locks when the player holds aim down sights and keeps an enemy
inside the crosshair for .3 s. The crosshair trembles yellow while the lock
builds and turns green when the lock is complete. The lock drops when aim down
sights is released, or when the enemy leaves the crosshair before the lock
completes. A complete lock is kept while aim down sights stays held; the missile
then flies a parabolic arc toward the lock target. `homing` is the built-in
example: slow missile, small blast radius, low ammo.

### Placeable weapons

A weapon with `"place": true` builds a barricade where the player aims instead
of firing. One ammo is spent per barricade. The placement ray stops at the first
solid block; aiming at a wall drops the barricade on the ground in front of it.
A barricade is solid world geometry: it blocks players, zombies, bullets and
rockets, and zombies behind it melee it until it breaks. `hp` is the barricade
health; `w`, `d` and `h` are its size in meters; `placeRange` is the maximum
placement distance. `color` tints the barricade. Two types are built in:
`barricade_wood` (`hp` 400) and `barricade_wire` (`hp` 480, 20% more), which
also has `thorns`: a zombie that melees it takes that much damage per hit
(9, half of the pistol damage; the value is stored, not read from the pistol).
Both drop from the drop table like any weapon.

Barricades last until they are destroyed or the game restarts. The server sends
their positions and health percentage in the snapshot; the client draws a health
bar above each one.

### Melee weapons

A weapon with `"melee": true` swings at everything in a cone in front of the
player instead of firing. A hit deals `damage`, pushes the zombie `knockback`
meters back and stuns it for `stun` seconds (`0` disables the stun). During the
stun the zombie does not move, follow or attack; the client leans it back and
wobbles it. `arc` is the cone width in degrees, `range` the reach in meters,
`rate` the swings per second. Melee weapons normally set `"infinite": true`.
The first-person view plays a raise, strike, recover swing instead of recoil.
`hammer` is the built-in example: a sledgehammer with `damage` 55, `knockback`
3 and `stun` 1.6.

## Models

Each weapon and pickup is a low-poly GLB in `public/models/`: pistol, smg,
shotgun, rifle, sniper, hammer, rocket, medkit, ammo_box, double_damage, nuke,
invulnerability (shield), bullet_time (stopwatch), moon_gravity (cratered moon),
wave_modifier (alarm beacon), speed_upgrade (lightning bolt), health_upgrade
(heart), drop_upgrade (loot chest), barricade_wood and barricade_wire. The
flying rocket uses `rocket_proj.glb`. They are built by
`tools/make_models.py`, a Blender script (barrel points +Y in Blender = -Z in
the game, origin at model center, 12-352 tris each). Run it inside Blender to
rebuild the files, or replace a `.glb` with your own export using the same name,
axis and scale. The client loads them with GLTFLoader and falls back to a plain
box if a file is missing.

Building models live in `public/models/buildings/` and are built by
`tools/make_buildings.py`:

| id | model |
| --- | --- |
| `house_a` | Building A — gable house |
| `house_a_brick` | Building A2 — brick house with side extension |
| `house_a_timber` | Building A3 — timber-frame cottage |
| `house_a_open` | Building A4 — open house (already a shell, no boolean cut) |
| `house_b` | Building B — two-storey cottage |
| `house_b_attic` | Building B2 — mansard cottage with dormers |
| `house_b_porch` | Building B3 — porch cottage |
| `apartment` | Building C — apartment block |
| `apartment_slab` | Building C2 — concrete slab block with balconies |
| `apartment_balcony` | Building C3 — stucco block with projecting balconies |
| `office` | Building D — office tower |
| `office_glass` | Building D2 — glass tower with setbacks |
| `office_brick` | Building D3 — brick mid-rise with water tank |
| `store` | Building E — corner store |
| `store_cafe` | Building E2 — cafe with striped awning |
| `store_auto` | Building E3 — auto shop with pumps |
| `stairs` | Stairs — walkable flight (rise toward the block back) |

Each model is normalized to a 1×1 footprint, base `z = 0`, height `z = 1`, front
along Blender `-Y`. The game scales it by the block `w × h × d`. Select a model
per block in the inspector; **Block (default)** keeps the plain box. A selected
building block also gets a **Default dimensions** button that resets `w × d × h`
to the model's intended size from the `dims` entry in `public/buildings.js`
(plain blocks fall back to 10 × 10 × 8). The authored heights keep every
interior storey at or above `MIN_STOREY`, so floors stay walkable. The id list
lives in `public/buildings.js`; `src/server.js` imports it, so there is one table to
edit. Models missing at load time fall back to the box.

`stairs` is the only model with physics: the client treats its footprint as a
ramp, so players walk up from the low (`+Z` local) edge and can stand on the
top. Rise and run scale with the block `w × h × d`; zombies still collide with
the full block.

### Enterable buildings

Every model is hollowed out by `cut_enter()` in `tools/make_buildings.py` (one
joined boolean cutter: the interior void plus a channel for each door), so
players and zombies walk in through the modelled doorways. The same script
writes `public/buildings.enter.json`, which is the single source of truth for
collision: `client.js` (`enterGeom`) and `src/server.js` (`enterParts`) read it, so
nothing has to be kept in sync by hand.

Per model the file holds fractions of the normalized model — `halfW`, `halfD`
(walled envelope), `wall` (wall thickness), `top` (eaves), `ox`/`oy` (envelope
centre offset), `doors`/`back` (`[xCentre, halfWidth, top]` per opening) and
`levels` (interior storeys). Wall, lintel and roof parts stop movement and
bullets (`blockRay`), so you can shoot in and out of the doorways.

Interiors are generated, never modelled — no furniture. `interiorLevels()` in
`public/metrics.js` turns the model band count into storeys: bands are capped so
a storey never gets shorter than the player (`MIN_STOREY`), then thinned by
`STOREY_SCALE` (1.5), so each storey is 50% taller and tall blocks get fewer
floors than the model has window bands. One straight ramp per storey runs along
alternating side walls, and every slab is open over the ramp that arrives
there, so you can walk up and down between floors. Walkers path through the
doorways (`doorGoal`) and up the ramps (`rampGoal`) after a player on an upper
floor.

## Maps
**Maps…** lists them, creates a blank one, loads one into the editor, sets the
active map, or deletes one (the active map cannot be deleted). Saving a map
that is currently active reloads it live on connected clients.

Map JSON shape:

    {
      "name": "string",
      "size": 200,
      "origin": { "lat": 0, "lon": 0, "bbox": { "s": 0, "w": 0, "n": 0, "e": 0 } },
      "blocks": [{ "x": 0, "z": 0, "w": 10, "d": 8, "h": 6, "rot": 0, "kind": "building", "c": 0, "solid": true }],
      "playerSpawns": [{ "x": 0, "z": 0 }],
      "zombieSpawns": [{ "x": 0, "z": -50 }],
      "itemSpawns": [{ "x": 8, "z": 8, "item": "medkit", "respawn": 20 }],
      "drops": null,
      "waves": { "base": 6, "perWave": 4 }
    }

`size` is the square arena side in meters (20–2000). Road and water blocks are
flat and never block movement. `rot` is clockwise rotation in degrees (0–360,
default 0); collision, bullets and rendering all use the rotated footprint.

## HTTP API

- `GET /api/maps`, `GET|PUT|DELETE /api/maps/:id`, `POST /api/active`
- `GET|PUT /api/items`
- `GET /api/osm?lat=&lon=&size=&name=`
- `POST /api/osm-raw` with `{ "elements": [...] }` (Overpass JSON)
- `GET /api/geocode?q=`

## Tests

    npm test              # unit + API + game-loop tests (node:test, ~0.5 s)
    npm run test:coverage # same run under c8, fails under the thresholds
    npm run test:e2e      # headless Chromium smoke test of game and editor
    npm run test:all      # both suites

`npm test` covers the zombie state machine, terrain sampling, the OSM importer,
the items/building data files, every HTTP route, static file serving and a live
WebSocket session (join, wave start, spawning, movement, shooting, barricades,
pickups, death, restart). It uses `node:test` only and a temporary data dir
(`test/helpers/data-dir.js`), so the checked-in `maps/`, `items/` and
`config.json` are never touched.

`npm run test:e2e` needs `npx playwright install chromium` once. It boots the
real server, joins a match in Chromium, checks that the HUD appears, that `W`
moves the player, that wave zombies spawn and close in, and that the editor
loads a map. Any console error or page exception fails the run.

Coverage is measured for the server modules (`src/server.js`, `src/osm.js`,
`src/terrain.js`, `src/blosm.js`, `src/zombies.js`, `public/metrics.js`, `public/buildings.js`).
`public/client.js` and `public/editor.js` run in the browser and are covered by
the e2e run instead. Current totals: ~75% statements, ~67% branches; the
thresholds sit just under that (70/70/75/65) so a real regression fails the run.
`src/blosm.js` and the network half of `src/terrain.js` need Blender or Overpass, so
their coverage stays low by design.

## Controls in game

`WASD` move, mouse look, left click fire, `Q`/`E` or wheel switch weapon,
`Space` jump, `Shift` sprint, `Tab` hold scores, `P` pause menu, `Esc` releases
the mouse. Pickups collect on contact. Ammo comes from ammo_box pickups, there
is no reload key and no restart key.

The pause menu (`P`) has Map editor, Restart (asks first; resets the match for
everyone on the server), Settings and Exit. Exit leaves the match and returns
to the start screen.

Settings cover field of view, view fog limit (the distance where fog hides the
world), and the keymap. Each keymap row is rebindable; bindings and view
settings are stored in the browser's localStorage. The gamepad Start button
also toggles the pause menu.

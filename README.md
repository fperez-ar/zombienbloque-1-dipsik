# Block Zombies — LAN zombie FPS with map editor

Voxel-style LAN shooter. Node server, browser client (three.js), plus a map
editor that builds playable levels from real OpenStreetMap data.

## Run

    npm install
    npm start

Server listens on port 3000 by default (`PORT=3111 npm start` to change).

- Game:    http://localhost:3000/
- Editor:  http://localhost:3000/editor

Share the LAN address printed at boot with other players.

## Editor quick tour

Toolbar: map name and size, Import OSM, Items & drops, Maps, Undo, Redo,
Save, Play.

Tools (left side, keys in brackets):

- Select [V] — click a block or spawn, drag to move, drag a corner handle to
  resize, drag the round handle above the block to rotate it. Rotation snaps to
  5°, `R` turns the selection 15° (`Shift+R` 90°), `Alt` frees the angle.
  Rotation applies to every kind, including road and water. `Alt` also disables
  position/size snapping.
- Block [B] — drag a rectangle to add a building. Set kind (building, wall,
  road, water) and height in the inspector.
- Player [P], Zombie [Z], Item [I] — click to place a spawn point. Item spawns
  get an item name and a respawn time.
- Erase [X] — click to delete.

Pan with the right mouse button, middle button or `Space` + drag. Zoom with the
wheel. `Delete` removes the selection, `Ctrl+Z` / `Ctrl+Shift+Z` undo and redo,
`Ctrl+S` saves.

## Import a square from OpenStreetMap

1. Open **Import OSM…**.
2. Search a place (Nominatim), or pan and zoom the tile map yourself.
3. Drag a square over the territory. The footer shows the size in meters
   (40–1200 m allowed).
4. Type a map name (the import becomes a new map, nothing is overwritten).
5. Optional: set **Rotate map** (degrees, clockwise). The imported blocks turn
   around the arena center; the arena grows if the turned blocks need more room.
6. **Import this square**, confirm, then place spawns and press **Save**.

The server queries Overpass for buildings (ways and multipolygon relations,
including courtyards and `building:part` pieces) and highways. Each footprint is
aligned to its own walls: rectangular buildings become one rotated block, other
shapes are split into a few rotated rectangles. Height comes from `height`, then
`building:levels` (+ `roof:levels`), then a typical value for the building type.
Roof canopies, underground and floating parts are skipped, and footprints are
clipped to the square. Roads become flat, non-solid tiles. Large areas are capped at 3000 building blocks and 4000 road
tiles; zoom in when the square is too dense.

Public Overpass servers get busy. If a download fails, retry in a minute or use
the **From file** input with an Overpass/Overpass Turbo JSON export.

## Spawn points

- Player spawns are used round-robin for joining players and for revives.
- Zombie spawns are used for wave spawning. If a map has none, zombies spawn on
  a ring around the arena.
- Item spawns place map pickups that respawn after their timer.

## Items and drops

**Items & drops…** edits `items.json` for every map: weapon stats, zombie
stats, pickup effects, the drop chance and the weighted drop table. Card names
are the keys; rename a card and the drop table follows. **Save items.json**
writes the file and pushes the new balance to connected players.

A map can override parts of this file with optional `drops` and `waves`
objects in its JSON.

## Maps

Maps live in `maps/<id>.json`, the active map id lives in `config.json`.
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

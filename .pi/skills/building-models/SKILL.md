---
name: building-models
description: Add or change 3D building models in the zumbi-blocks map game. Use when creating low-poly house/tower/store GLBs with Blender, adding a model to the editor dropdown, or fixing building scale/placement in the client.
---

# Building models

Workflow for `zumbi-blocks-claude`. Models are normalized unit boxes; the game
scales each one to its block footprint. The client, editor and server are already
generic — a new building only needs a `.glb`, a catalog entry and a whitelist
entry.

## Layout

- Geometry script: `tools/make_buildings.py`
- GLBs: `public/models/buildings/<id>.glb`
- Catalog: `public/buildings.js` (`BUILDING_MODELS`)
- Server whitelist: `BUILDING_MODELS` in `src/server.js`
- Editor dropdown: `public/editor.js` (uses the catalog)
- Client render: `buildWorld()` in `public/client.js` (uses the catalog)

## Model conventions (do not break these)

- Blender Z-up, meter units. Model is normalized after build:
  - XY footprint fits inside `[-0.5, 0.5]` on the longer axis,
  - base `Z = 0`,
  - top `Z = 1`.
- The game applies `scale.set(block.w, block.h, block.d)`, so all detail scales
  with the block. Keep proportions plausible for wide, short houses and for tall
  towers.
- Front faces Blender `-Y` (becomes `+Z` after glTF conversion).
- Low poly only. Boxes, cylinders, prisms; flat shading; one mesh with a few
  materials. Budget: 150–1000 tris per building.
- Never let two parts share a plane. A panel on a wall/plinth must straddle the
  host surface: thickness > standoff, standoff ≥ 0.01 (model units, 1 = height).
  Same-direction coplanar faces z-fight; offsets under ~0.005 shimmer once the
  camera passes ~100 units (`PerspectiveCamera(75, …, 0.05, 200)`).

## 1. Build geometry

Edit `tools/make_buildings.py`:

1. Add a build function next to `house_a()` … `store()`. Reuse `box`, `cyl`,
   `prism`, `windows_grid`, and the material lambdas (`WALL`, `ROOF`, `GLASS`,
   `DOOR`, `TRIM`, `CONC`, `METAL`, `SIGN`).
2. Build parts in Blender coordinates centered on 0, base near `Z = 0`. Do not
   normalize by hand; `fit_unit()` does it.
3. Register the model:
   ```python
   for name, fn in [..., ('<id>', <fn>)]:
       clear(); fn(); fit_unit(name)
   ```

Ids are lowercase `[a-z0-9_]`, no dashes (they are used in URLs and JSON).

Run headless:

```sh
/Applications/Blender.app/Contents/MacOS/blender -b --python tools/make_buildings.py
```

On other systems use `blender` from `PATH`, or set `BLENDER=/path/to/blender`.

## 2. Wire it in

Only two edits for a normal new model:

1. `public/buildings.js` — add `{ id: '<id>', label: 'Building F — ...', dims: [w, d, h] }`.
   `dims` is the editor's **Default dimensions** target; keep interior storeys
   (`levels`/`top` in `buildings.enter.json`) at or above `MIN_STOREY` (2.3 m).
2. `src/server.js` — add `'<id>'` to the `BUILDING_MODELS` set (next to
   `ENTERABLE`, which reads the enter specs). Without this, `sanitizeBlock`
   strips `model` on save.

The editor dropdown, client loading, scaling, rotation, fallback box and map JSON
all derive from those two lists. Keep them in sync with the catalog.

Doc update: add a row to the building table in `README.md` under **Models**.

## 3. Verify

Run the GLB checker (union of all primitives, not just the first):

```sh
python3 .pi/skills/building-models/scripts/verify_glb.py public/models/buildings/<id>.glb
```

Expect `min ≈ (-0.5, 0, <=0)` and `max ≈ (<=0.5, 1, <=0.5)`.

Z-fighting check (coplanar and near-parallel faces; exit 1 on findings):

```sh
python3 .pi/skills/building-models/scripts/zfight.py public/models/buildings/<id>.glb
```

Findings are candidates, not verdicts: a pair hidden inside another solid (roof
plate on a wall top, foot inside a plinth) is harmless. Fix by giving one part a
standoff, not by nudging by float noise.

Syntax check and API round-trip:

```sh
node --check src/server.js
for f in public/client.js public/editor.js public/buildings.js; do cp "$f" /tmp/c.mjs; node --check /tmp/c.mjs; done

PORT=3111 node src/server.js &
curl -s -X PUT localhost:3111/api/maps/tmp -H 'content-type: application/json' \
  -d '{"name":"T","size":100,"blocks":[{"x":0,"z":0,"w":10,"d":8,"h":8,"kind":"building","model":"<id>"}]}'
curl -s localhost:3111/api/maps/tmp   # model must survive sanitizeBlock
curl -s -o /dev/null -w '%{http_code}\n' localhost:3111/models/buildings/<id>.glb
curl -s -X DELETE localhost:3111/api/maps/tmp
```

Then in the editor: select a building block, pick the model, resize/rotate the
block, save and press Play. The model must sit on the block base, rotate with
`rot` and fit `w × d`.

## 4. Gotchas

- `transform_apply` after join: `bpy.ops.object.join()` keeps the active
  object's transform. Apply transforms before reading bounds and before setting
  the normalization scale, or the model comes out half size.
- A GLB mesh has one primitive per material. Reading only `accessors[0].min/max`
  reports a subset. Use the verify script or take the union.
- `export_apply=True` and `use_selection=True`; do not export lights, cameras or
  the preview plane.
- Client materials are rebuilt as `MeshLambertMaterial` from base color and
  emission (`prep`/`gameMat`). Textures are ignored. Bake color into materials
  or skip textures.
- `clone(true)` shares geometry and materials across blocks — safe and cheap.
  Do not mutate materials per clone.
- Missing `.glb` or an id absent from the client catalog falls back to the plain
  box silently. If a model does not show, check the catalog, the file name and
  the browser network tab.
- Non-building kinds never keep `model`. Changing kind away from `building` in
  the editor deletes it, by design.
- Block base is `b.y || 0` on flat maps and terrain elevation on imported maps.
  Models must have base at `y = 0`; do not sink them into the ground.
- Non-uniform `w/h/d` scaling stretches window rows and roof details. Design
  features that still read well when stretched (bands, grids, parapets), and
  keep doors small relative to height.

## 5. Optional preview

Render a row of models with Blender Workbench:

```sh
/Applications/Blender.app/Contents/MacOS/blender -b --python /tmp/preview_buildings.py
```

Use an orthographic or 50 mm camera at `(x, -40, 18)`, sun light, plane at
`Z = -0.01`, `render.engine = 'BLENDER_WORKBENCH'`,
`display.shading.color_type = 'MATERIAL'`.

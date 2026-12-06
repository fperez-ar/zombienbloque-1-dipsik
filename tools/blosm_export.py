"""Headless Blosm import: OSM buildings -> oriented boxes for the map importer.

Run: blender -b --factory-startup --python tools/blosm_export.py -- config.json
"""
import bpy
import addon_utils
import json
import math
import os
import sys
import traceback


def log(*args):
    print("[blosm-export]", *args, flush=True)


def enable_blosm():
    for mod in addon_utils.modules():
        name = mod.__name__
        if name == "blosm" or name.endswith(".blosm"):
            bpy.ops.preferences.addon_enable(module=name)
            return name
    raise RuntimeError("Blosm add-on not found. Install it in Blender first.")


def convex_hull(points):
    pts = sorted(set((round(x, 4), round(z, 4)) for x, z in points))
    if len(pts) <= 2:
        return pts

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def min_area_rect(points):
    hull = convex_hull(points)
    if len(hull) < 3:
        return None
    best = None
    for i in range(len(hull)):
        x0, z0 = hull[i]
        x1, z1 = hull[(i + 1) % len(hull)]
        dx, dz = x1 - x0, z1 - z0
        length = math.hypot(dx, dz)
        if length < 1e-6:
            continue
        ux, uz = dx / length, dz / length
        nx, nz = -uz, ux
        us = [p[0] * ux + p[1] * uz for p in hull]
        vs = [p[0] * nx + p[1] * nz for p in hull]
        umin, umax, vmin, vmax = min(us), max(us), min(vs), max(vs)
        w, d = umax - umin, vmax - vmin
        area = w * d
        if best is None or area < best[0]:
            cu, cv = (umin + umax) / 2, (vmin + vmax) / 2
            cx, cz = cu * ux + cv * nx, cu * uz + cv * nz
            best = (area, cx, cz, w, d, math.degrees(math.atan2(uz, ux)))
    return best


def building_objects(collection_name):
    coll = bpy.data.collections.get(collection_name)
    if coll:
        return [o for o in coll.objects if o.type == "MESH"]
    out = []
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        if any(c.name.endswith("_buildings") for c in o.users_collection):
            out.append(o)
    return out


def skip(tags):
    if str(tags.get("building", "")).lower() in ("no", "roof"):
        return True
    if str(tags.get("building:levels", "")) == "0" and not tags.get("height"):
        return True
    return False


def export(cfg):
    name = enable_blosm()
    prefs = bpy.context.preferences.addons[name].preferences
    prefs.dataDir = cfg["dataDir"]
    os.makedirs(prefs.dataDir, exist_ok=True)
    bpy.context.preferences.system.use_online_access = True

    s = bpy.context.scene.blosm
    s.dataType = "osm"
    s.mode = "3Dsimple"
    s.osmSource = "file"
    s.osmFilepath = cfg["osmFile"]
    s.minLat, s.maxLat = cfg["minLat"], cfg["maxLat"]
    s.minLon, s.maxLon = cfg["minLon"], cfg["maxLon"]
    s.buildings = True
    s.highways = s.railways = s.water = s.forests = s.vegetation = False
    s.singleObject = False
    s.progressiveImport = False
    s.relativeToInitialImport = False
    s.terrainObject = ""

    result = bpy.ops.blosm.import_data()
    log("import result:", result)

    coll_name = os.path.splitext(os.path.basename(cfg["osmFile"]))[0] + "_buildings"
    objs = building_objects(coll_name)
    log("building objects:", len(objs))

    half = float(cfg["half"])
    blocks = []
    for obj in objs:
        tags = {k: obj[k] for k in obj.keys()}
        if skip(tags):
            continue
        mw = obj.matrix_world
        verts = [mw @ v.co for v in obj.data.vertices]
        if len(verts) < 3:
            continue
        zmin = min(v.z for v in verts)
        zmax = max(v.z for v in verts)
        h = zmax - zmin
        if h < 0.6:
            continue
        # footprint: vertices at the bottom of the object
        base = [v for v in verts if v.z <= zmin + 0.15]
        if len(base) < 3:
            base = verts
        pts = [(v.x, -v.y) for v in base]
        rect = min_area_rect(pts)
        if not rect:
            continue
        area, cx, cz, w, d, rot = rect
        if area < 2 or min(w, d) < 0.5:
            continue
        if abs(cx) > half + 12 or abs(cz) > half + 12:
            continue
        blocks.append({
            "x": round(cx, 2), "z": round(cz, 2),
            "w": round(w, 2), "d": round(d, 2), "h": round(h, 2),
            "rot": round(rot, 1), "kind": "building", "c": 0, "solid": True,
            "y0": round(zmin, 2)
        })

    blocks.sort(key=lambda b: b["w"] * b["d"], reverse=True)
    limit = int(cfg.get("limit", 6000))
    if len(blocks) > limit:
        blocks = blocks[:limit]
    with open(cfg["outFile"], "w") as f:
        json.dump({"blocks": blocks, "stats": {"objects": len(objs)}}, f)
    log("blocks:", len(blocks))


def main():
    argv = sys.argv
    cfg_path = argv[argv.index("--") + 1] if "--" in argv else None
    if not cfg_path:
        raise SystemExit("config path required")
    with open(cfg_path) as f:
        cfg = json.load(f)
    try:
        export(cfg)
    except Exception:
        traceback.print_exc()
        sys.exit(1)


if __name__ == "__main__":
    main()

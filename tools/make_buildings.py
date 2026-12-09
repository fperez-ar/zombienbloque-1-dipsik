# Low-poly building models for zumbi-blocks. Run inside Blender.
# Every model is normalized: footprint 1x1 in Blender XY, base z=0, height z=1.
# The game scales the model by the block (w, h, d). +X is the model front.
import bpy, json, math, os
from mathutils import Euler, Matrix

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public', 'models', 'buildings')
os.makedirs(OUT, exist_ok=True)

def srgb(h):
    h = h.lstrip('#'); c = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]
    f = lambda x: x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    return (f(c[0]), f(c[1]), f(c[2]), 1.0)

MATS = {}
def mat(name, hexcol, metal=0.0, rough=0.85, emit=None, strength=1.0):
    key = (name, hexcol, emit, strength)
    if key in MATS: return MATS[key]
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = srgb(hexcol)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    if emit:
        b.inputs['Emission Color'].default_value = srgb(emit)
        b.inputs['Emission Strength'].default_value = strength
    MATS[key] = m; return m

PARTS = []
ENTER = {}      # id -> enter spec written to public/buildings.enter.json
_ENT = None     # enter declaration of the model being built (build units)
def clear():
    global PARTS, _ENT
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    PARTS = []
    _ENT = None

def set_enter(doors=(), back=(), eaves=None, wall=None, body=None, off=(0, 0), cut=True, levels=1):
    """Declare how the game enters this building. Coordinates are in build units
    (the same units the model is built in); fit_unit converts them to fractions.

    doors/back: [x_centre, width, top] per opening on the front (-Y) / back (+Y)
    wall. eaves: z where the outer walls stop (roof starts).
    body (w, d): the walled envelope (not the outer bounds - awnings, balconies and
    chimneys stick out past it). off: centre of that envelope. cut=False keeps the
    boolean off for models that are already shells.
    levels: interior storeys above ground (0 = one storey). The client caps this
    so a storey never gets shorter than the player can stand in, then stacks a
    floor slab + a stair ramp per level. Give tall models their window-band count.
    """
    global _ENT
    _ENT = {'doors': [list(d) for d in doors], 'back': [list(d) for d in back], 'eaves': eaves,
            'wall': wall, 'body': body, 'off': list(off), 'cut': cut, 'levels': levels}

def box(loc, size, material, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.scale = size; o.rotation_euler = Euler(rot)
    o.data.materials.append(material); PARTS.append(o); return o

def cyl(loc, r, depth, material, axis='Z', verts=8, rot=None):
    e = {'Z': (0, 0, 0), 'Y': (math.pi / 2, 0, 0), 'X': (0, math.pi / 2, 0)}[axis]
    if rot: e = rot
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=e)
    o = bpy.context.object
    o.data.materials.append(material); PARTS.append(o); return o

def prism(loc, size, material, axis='X'):
    """Triangular prism: size = (length, width, height)."""
    lx, ly, lz = size[0] / 2, size[1] / 2, size[2]
    v = [(-lx, -ly, 0), (lx, -ly, 0), (lx, ly, 0), (-lx, ly, 0),
         (-lx, 0, lz), (lx, 0, lz)]
    f = [(0, 1, 4), (1, 5, 4), (2, 3, 5), (3, 4, 5),
         (0, 4, 3), (1, 2, 5), (0, 3, 2, 1)]
    me = bpy.data.meshes.new('prism'); me.from_pydata(v, [], f); me.update()
    o = bpy.data.objects.new('prism', me)
    bpy.context.collection.objects.link(o)
    o.location = loc; o.data.materials.append(material); PARTS.append(o); return o

def wedge(loc, size, material):
    """Right triangular prism: size = (x thickness, y depth, z height).
    Vertical back at +Y, slope from -Y base to +Y top."""
    lx, ly, lz = size[0] / 2, size[1] / 2, size[2]
    v = [(-lx, -ly, 0), (lx, -ly, 0), (lx, ly, 0), (-lx, ly, 0),
         (-lx, ly, lz), (lx, ly, lz)]
    f = [(0, 1, 2, 3), (0, 1, 5, 4), (2, 5, 4, 3), (0, 4, 3), (1, 2, 5)]
    me = bpy.data.meshes.new('wedge'); me.from_pydata(v, [], f); me.update()
    o = bpy.data.objects.new('wedge', me)
    bpy.context.collection.objects.link(o)
    o.location = loc; o.data.materials.append(material); PARTS.append(o); return o

WALL   = lambda c: mat('wall_' + c.strip('#'), c, 0.0, 0.9)
TRIM   = lambda c='#d8d2c4': mat('trim_' + c.strip('#'), c, 0.0, 0.8)
ROOF   = lambda c='#7d4238': mat('roof_' + c.strip('#'), c, 0.0, 0.85)
DOOR   = lambda c='#4a3324': mat('door_' + c.strip('#'), c, 0.0, 0.7)
GLASS  = lambda: mat('glass', '#a8d8e8', 0.1, 0.2, emit='#5b93a6', strength=0.5)
DARK   = lambda: mat('dark', '#2b2f36', 0.2, 0.7)
METAL  = lambda: mat('metal', '#8b949e', 0.6, 0.45)
SIGN   = lambda c: mat('sign_' + c.strip('#'), c, 0.0, 0.4, emit=c, strength=0.7)
GREEN  = lambda: mat('hedge', '#4f7a3c', 0.0, 0.95)
CONC   = lambda: mat('concrete', '#9a9a94', 0.0, 0.9)

def windows_grid(front, rows, cols, z0, z1, x0, x1, axis, out=0.0, wsize=(0.06, 0.16), mat=None):
    """Place window panes on a wall face. axis 'x' = wall normal +X, 'y' = normal +Y."""
    M = mat or GLASS()
    for r in range(rows):
        for c in range(cols):
            z = z0 + (z1 - z0) * (r + .5) / rows
            u = x0 + (x1 - x0) * (c + .5) / cols
            if axis == 'x':
                box((front + out, u, z), (0.012, wsize[0], wsize[1]), M)
            else:
                box((u, front + out, z), (wsize[0], 0.012, wsize[1]), M)

def fit_unit(name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in PARTS: o.select_set(True)
    bpy.context.view_layer.objects.active = PARTS[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    o = bpy.context.object; o.name = name
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    # normalize: XY footprint to 1x1 (uniform), height to 1, base z=0, centered
    bb = [o.matrix_world @ v.co for v in o.data.vertices]
    xs = [p.x for p in bb]; ys = [p.y for p in bb]; zs = [p.z for p in bb]
    sx = max(xs) - min(xs); sy = max(ys) - min(ys); sz = max(zs) - min(zs)
    sxy = 1.0 / max(sx, sy, 1e-6)
    cx = (max(xs) + min(xs)) / 2; cy = (max(ys) + min(ys)) / 2
    o.scale = (sxy, sxy, 1.0 / max(sz, 1e-6))
    o.location = (-cx * sxy, -cy * sxy, -min(zs) / max(sz, 1e-6))
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    cut_enter(o, name, cx, cy, sz, sxy)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.shade_flat()
    path = os.path.join(OUT, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True)
    print(f'{name}: {len(o.data.polygons)} polys -> {path}')

# ---- enterable shells --------------------------------------------------
# Every building is hollowed out so the game can walk inside: an interior void
# plus a channel through each declared doorway. The fractions used to cut are
# the same ones the client and server collide with (public/buildings.enter.json),
# so geometry and collision cannot drift apart.
WALL_T = 0.05   # wall thickness, model units (1 = block width)

def _cutter(loc, size, material):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    c = bpy.context.object
    c.scale = size
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    c.data.materials.append(material)   # cut faces take the model's wall material
    return c

def cut_enter(o, name, cx, cy, sz, sxy):
    """Hollow the joined model and record its enter spec. Runs after normalize."""
    ent = _ENT
    if name == 'stairs' or not ent or ent['eaves'] is None or not ent['body']:
        return
    # fractions of the normalized model
    top = ent['eaves'] / sz
    fx = lambda v: round((v - cx) * sxy, 4)
    fz = lambda v: round(v / sz, 4)
    hw = round(ent['body'][0] / 2 * sxy, 4); hd = round(ent['body'][1] / 2 * sxy, 4)
    ox, oy = (ent['off'][0] - cx) * sxy, (ent['off'][1] - cy) * sxy
    doors = [[round((d[0] + ent['off'][0] - cx) * sxy, 4), round(d[1] * sxy / 2, 4), fz(d[2])] for d in ent['doors']]
    back = [[round((d[0] + ent['off'][0] - cx) * sxy, 4), round(d[1] * sxy / 2, 4), fz(d[2])] for d in ent['back']]
    wt = ent['wall'] or WALL_T
    spec = {'halfW': hw, 'halfD': hd, 'wall': wt, 'top': round(top, 4), 'roof': 1.0,
            'ox': round(ox, 4), 'oy': round(oy, 4), 'doors': doors, 'back': back,
            'levels': max(1, int(ent['levels'] or 1))}
    ENTER[name] = spec
    if not ent['cut']:
        return
    ix, iy = max(.02, hw - wt), max(.02, hd - wt)
    skin = o.data.materials[0] if len(o.data.materials) else None
    cutters = [_cutter((ox, oy, top / 2), (2 * ix, 2 * iy, top), skin)]
    for doors_, s in ((doors, -1), (back, 1)):
        for dx, dw, dt in doors_:
            y_in, y_out = oy + s * (hd - wt - .06), oy + s * (hd + .06)
            cutters.append(_cutter((dx, (y_in + y_out) / 2, dt / 2), (2 * dw, abs(y_out - y_in), dt), skin))
    # one boolean over the joined cutters: the void and the door channels overlap,
    # so the solver must resolve the cutter's self-intersections (use_self)
    bpy.ops.object.select_all(action='DESELECT')
    for c in cutters: c.select_set(True)
    bpy.context.view_layer.objects.active = cutters[0]
    bpy.ops.object.join()
    cut = bpy.context.object
    m = o.modifiers.new('cut', 'BOOLEAN')
    m.operation = 'DIFFERENCE'; m.object = cut; m.solver = 'EXACT'; m.material_mode = 'TRANSFER'
    m.use_self = True; m.use_hole_tolerant = True
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(cut, do_unlink=True)
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True); bpy.context.view_layer.objects.active = o

# ---- S1: placeable stairs (walkable ramp in the client) ----------------
def stairs():
    """Flight rises toward Blender +Y: enter at the low front (-Y)."""
    C, E = CONC(), TRIM('#b8b2a5')
    n = 8
    tread = 1.0 / n
    for i in range(n):
        top = (i + 1) / n
        y = -.5 + tread * (i + .5)
        box((0, y, top / 2), (.88, tread, top), C)
    for s in (-1, 1):
        wedge((s * .47, 0, 0), (.06, 1.0, 1.0), E)

# ---- Building A: small gable house -------------------------------------
def house_a():
    W, R, T = WALL('#c9b79b'), ROOF('#8a4b3c'), TRIM('#efe8da')
    set_enter(doors=[(0, .20, .32)], eaves=.52, body=(.92, .82))
    box((0, 0, .26), (.92, .82, .52), W)                       # body
    box((0, 0, .02), (.96, .86, .04), CONC())                  # plinth
    # gable roof, ridge along X
    prism((0, 0, .52), (1.0, .98, .26), R)
    box((.0, .0, .70), (.02, .98, .03), R)                     # ridge cap
    box((.28, .16, .80), (.07, .07, .30), WALL('#b98f74'))     # chimney
    box((.28, .16, .96), (.09, .09, .04), DARK())              # chimney cap
    # door + step (front = -Y)
    box((0, -.414, .33), (.24, .020, .03), T)
    box((0, -.44, .015), (.34, .10, .03), CONC())
    # windows + shutters
    for x in (-.30, .30):
        box((x, -.425, .30), (.16, .014, .16), GLASS())
        box((x - .095, -.417, .30), (.03, .014, .18), T)
        box((x + .095, -.417, .30), (.03, .014, .18), T)
    box((.0, -.425, .46), (.10, .014, .10), GLASS())           # gable window
    for y in (-.20, .20):                                      # side windows
        box((.462, y, .30), (.014, .14, .14), GLASS())
        box((-.462, y, .30), (.014, .14, .14), GLASS())
    box((.0, .43, .24), (.14, .014, .14), GLASS())             # back window
    # garden bits
    box((-.34, -.47, .10), (.16, .05, .20), GREEN())
    box((.34, -.47, .08), (.16, .05, .16), GREEN())

# ---- A4: open house with an interior room (enterable) ------------------
# Height fractions are load-bearing: wall top .60, door top .46, roof top .86,
# total 1.0. The client/server shell collision in buildings.js/server.js uses
# these same numbers. Door aperture is .30 of width, centred on the front (-Y).
def house_a_open():
    W, R, T = WALL('#cfc0a5'), ROOF('#7f4b3d'), TRIM('#f0e9db')
    # Already a shell (walls .06 thick): the boolean only removes the floor slab.
    set_enter(doors=[(0, .30, .46)], eaves=.60, wall=.06, body=(.96, .86), cut=False)
    FR = mat('frame', '#efe6d6', 0.0, 0.8)
    # shell walls: .06 thick, z 0..0.60
    box((-.315, -.40, .30), (.33, .06, .60), W)                 # front left of door
    box((.315, -.40, .30), (.33, .06, .60), W)                  # front right of door
    box((0, -.40, .53), (.30, .06, .14), W)                     # door lintel
    box((0, .40, .30), (.96, .06, .60), W)                      # back wall
    box((.45, 0, .30), (.06, .80, .60), W)                      # side walls
    box((-.45, 0, .30), (.06, .80, .60), W)
    box((0, 0, .597), (.98, .88, .02), T)                       # eaves band
    # gable roof, ridge along X
    prism((0, 0, .60), (1.0, .94, .26), R)
    box((0, 0, .86), (.98, .045, .035), R)                      # ridge cap
    box((.30, .16, .795), (.08, .08, .37), WALL('#b98f74'))     # chimney
    box((.30, .16, .98), (.10, .10, .04), DARK())
    # open door leaf swung inward against the left jamb + trim
    box((-.148, -.22, .25), (.03, .30, .44), DOOR())
    for x in (-.15, .15):
        box((x, -.435, .245), (.03, .03, .45), FR)              # jambs
    box((0, -.435, .464), (.33, .03, .032), FR)                 # header
    box((0, -.435, .008), (.42, .07, .016), CONC())             # threshold step
    box((0, -.448, .50), (.05, .04, .05), SIGN('#ffd166'))      # door lamp
    # front windows: pane through the wall + outer frame bars
    for x in (-.315, .315):
        box((x, -.40, .32), (.18, .075, .14), GLASS())
        box((x, -.4375, .395), (.22, .02, .02), FR)
        box((x, -.4375, .245), (.22, .02, .02), FR)
        box((x - .10, -.4375, .32), (.02, .02, .17), FR)
        box((x + .10, -.4375, .32), (.02, .02, .17), FR)
    # one window per side + back
    for sx in (-1, 1):
        box((sx * .45, -.14, .32), (.075, .16, .14), GLASS())
        box((sx * .4875, -.14, .395), (.02, .20, .02), FR)
        box((sx * .4875, -.14, .245), (.02, .20, .02), FR)
        box((sx * .4875, -.24, .32), (.02, .02, .17), FR)
        box((sx * .4875, -.04, .32), (.02, .02, .17), FR)
    box((0, .40, .32), (.18, .075, .14), GLASS())
    box((0, .4375, .395), (.22, .02, .02), FR)
    box((0, .4375, .245), (.22, .02, .02), FR)
    box((-.10, .4375, .32), (.02, .02, .17), FR)
    box((.10, .4375, .32), (.02, .02, .17), FR)
    # interior deliberately empty: no furniture, keeps the room walkable
    # front garden bits
    box((-.36, -.45, .10), (.14, .04, .20), GREEN())
    box((.36, -.45, .10), (.14, .04, .18), GREEN())

# ---- Building B: two-storey cottage with porch -------------------------
def house_b():
    W, R, T = WALL('#a7b0b8'), ROOF('#4f5a66'), TRIM('#f2f4f6')
    set_enter(doors=[(0, .16, .32)], eaves=.94, body=(.90, .84))
    box((0, 0, .47), (.90, .84, .94), W)
    box((0, 0, .02), (.94, .88, .04), CONC())
    box((0, 0, .95), (.94, .88, .06), R)                       # low hip roof
    box((0, 0, .985), (.86, .80, .03), R)
    for x in (-.20, .20):                                      # porch posts
        box((x, -.56, .18), (.05, .05, .36), T)
    box((0, -.56, .37), (.58, .16, .04), T)                    # porch canopy
    box((.0, -.47, .015), (.36, .18, .03), CONC())
    # floor windows
    windows_grid(-.42, 2, 2, .12, .82, -.32, .32, 'y', out=-.002, mat=GLASS())
    for z in (.28, .68):                                       # side windows
        for y in (-.18, .18):
            box((.452, y, z), (.012, .13, .14), GLASS())
            box((-.452, y, z), (.012, .13, .14), GLASS())
    box((0, -.43, .52), (.66, .03, .04), T)                    # storey band
    # balcony
    box((0, -.50, .55), (.62, .16, .04), T)
    for x in (-.30, 0, .30):
        box((x, -.57, .66), (.03, .03, .22), T)
    box((0, -.57, .77), (.66, .03, .03), T)
    box((0, -.60, .78), (.70, .04, .02), METAL())
    # rooftop vent + back windows
    box((.22, .18, 1.0), (.12, .10, .04), METAL())
    windows_grid(.43, 2, 2, .16, .82, -.30, .30, 'y', out=-.002, mat=GLASS())

# ---- Building C: apartment block --------------------------------------
def apartment():
    W, R, T = WALL('#b9ab97'), ROOF('#6c6156'), TRIM('#efe9df')
    # no door modelled before: the shell cut opens a standard entrance
    set_enter(doors=[(0, .26, .40)], eaves=.96, body=(.92, .88), levels=8)
    FLOORS = 8
    box((0, 0, .48), (.92, .88, .96), W)
    box((0, 0, .015), (.98, .94, .03), CONC())
    for f in range(FLOORS):                                    # floor bands
        z = .12 + f * .112
        box((0, -.445, z), (.94, .02, .012), TRIM())
        box((0, .445, z), (.94, .02, .012), TRIM())
        box((.465, 0, z), (.02, .90, .012), TRIM())
        box((-.465, 0, z), (.02, .90, .012), TRIM())
    windows_grid(-.444, FLOORS - 1, 4, .16, .95, -.38, .38, 'y', mat=GLASS(), wsize=(.09, .055))
    windows_grid(.444, FLOORS - 1, 4, .16, .95, -.38, .38, 'y', mat=GLASS(), wsize=(.09, .055))
    for f in range(FLOORS - 1):
        z = .16 + f * .112
        for y in (-.30, -.10, .10, .30):
            box((.467, y, z), (.012, .12, .055), GLASS())
            box((-.467, y, z), (.012, .12, .055), GLASS())
    box((0, 0, .975), (1.0, .96, .05), R)                      # parapet
    box((0, 0, .95), (.90, .86, .02), R)
    box((.20, .16, 1.02), (.20, .16, .10), METAL())            # rooftop unit
    cyl((-.22, -.14, 1.02), .09, .10, CONC(), axis='Z', verts=10)
    box((-.22, -.14, 1.07), (.15, .03, .02), METAL())
    box((0, -.445, .16), (.10, .02, .02), SIGN('#ffd166'))     # entry lamp

# ---- Building D: office tower -----------------------------------------
def office():
    G, T, M = WALL('#8e9aa6'), TRIM('#dfe5ea'), METAL()
    set_enter(doors=[(0, .28, .40)], eaves=.80, body=(.94, .90), levels=5)
    box((0, 0, .40), (.94, .90, .80), G)
    box((0, 0, .015), (1.0, .96, .03), CONC())
    box((0, 0, .22), (.95, .91, .42), mat('curtain_dark', '#2e3d4c', 0.3, 0.35))  # dark glass base
    for f in range(5):                                         # glass bands
        z = .10 + f * .155
        box((0, -.460, z), (.93, .03, .07), GLASS())
        box((0, .460, z), (.93, .03, .07), GLASS())
        box((.470, 0, z), (.03, .89, .07), GLASS())
        box((-.470, 0, z), (.03, .89, .07), GLASS())
    for x in (-.30, 0, .30):                                   # columns
        box((x, -.472, .42), (.055, .02, .84), T)
        box((x, .472, .42), (.055, .02, .84), T)
    for y in (-.30, 0, .30):
        box((.483, y, .42), (.02, .055, .84), T)
        box((-.483, y, .42), (.02, .055, .84), T)
    box((0, 0, .818), (.84, .80, .044), T)                     # cornice
    box((0, 0, .86), (.66, .62, .062), G)                      # setback crown
    box((0, 0, .90), (.68, .64, .02), T)
    box((0, 0, .96), (.06, .06, .12), M)                       # antenna
    box((0, 0, 1.0), (.015, .015, .06), SIGN('#ff5c5c'))
    box((0, -.49, .05), (.50, .02, .06), M)                    # canopy
    box((0, -.49, .015), (.56, .04, .02), T)
    for x in (-.30, .30):
        box((x, -.482, .01), (.10, .04, .02), M)

# ---- Building E: corner store -----------------------------------------
def store():
    W, T, M = WALL('#d8cdb4'), TRIM('#f4efe2'), METAL()
    set_enter(doors=[(.31, .16, .35)], back=[(0, .16, .34)], eaves=.72, body=(.94, .90))
    box((0, 0, .36), (.94, .90, .72), W)
    box((0, 0, .015), (1.0, .96, .03), CONC())
    box((0, 0, .75), (1.0, .96, .08), mat('roof_flat', '#5b5f63', 0.0, 0.9))
    box((0, 0, .80), (.98, .94, .04), T)                       # parapet
    # storefront glass on front (-Y), stops short of the door bay + awning
    box((-.06, -.455, .20), (.60, .02, .34), GLASS())
    for x in (-.18, 0, .18):
        box((x, -.462, .20), (.018, .02, .36), T)
    box((0, -.47, .40), (.80, .06, .06), SIGN('#e8b23a'))      # awning valance
    box((0, -.44, .44), (.82, .10, .02), mat('awning', '#d9534f', 0.0, 0.75))
    box((0, -.455, .58), (.66, .03, .12), SIGN('#eef3f7'))     # sign board
    box((0, -.47, .58), (.52, .02, .06), SIGN('#2e6fb7'))
    # side windows + back door
    for y in (-.26, .02, .30):
        box((.474, y, .26), (.012, .16, .22), GLASS())
        box((-.474, y, .26), (.012, .16, .22), GLASS())
    # roof gear
    box((-.20, .12, .87), (.24, .20, .12), M)
    box((-.20, .12, .93), (.28, .24, .015), M)
    cyl((.22, -.10, .88), .07, .14, CONC(), axis='Z', verts=8)
    box((.22, -.10, .96), (.12, .02, .015), M)
    box((0, -.46, .48), (.06, .02, .02), SIGN('#ff4d4d'))       # door lamp


# ---- Shared helper for variants ---------------------------------------
def pyramid(loc, size, material):
    sx, sy, h = size
    v = [(-sx/2, -sy/2, 0), (sx/2, -sy/2, 0), (sx/2, sy/2, 0), (-sx/2, sy/2, 0), (0, 0, h)]
    f = [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4), (0, 3, 2, 1)]
    me = bpy.data.meshes.new('pyr'); me.from_pydata(v, [], f); me.update()
    o = bpy.data.objects.new('pyr', me); bpy.context.collection.objects.link(o)
    o.location = loc; o.data.materials.append(material); PARTS.append(o); return o

def ridge_y(loc, size, material):
    """Gable roof with the ridge along Y (rotated prism)."""
    o = prism(loc, size, material)
    o.rotation_euler[2] = math.pi / 2
    return o

# ---- A2: brick gable house with flat side extension -------------------
def house_a_brick():
    W, R, T = WALL('#a8563f'), ROOF('#4b4f52'), TRIM('#efe6d8')
    set_enter(doors=[(-.08, .22, .34)], eaves=.60, body=(.78, .74))
    box((-.08, 0, .30), (.76, .80, .60), W)
    box((.36, .02, .22), (.30, .62, .44), W)
    box((-.08, 0, .02), (.80, .84, .04), CONC())
    box((.36, .02, .02), (.34, .66, .04), CONC())
    prism((-.08, 0, .60), (.80, .84, .26), R)
    box((-.08, 0, .73), (.02, .84, .03), R)
    box((.36, .02, .455), (.34, .66, .05), T)
    box((.36, .02, .478), (.36, .68, .02), R)
    for z in (.16, .32, .48):
        box((-.08, -.402, z), (.74, .016, .012), T)
        box((-.08, .402, z), (.74, .016, .012), T)
        box((-.462, 0, z), (.016, .78, .012), T)
    box((.16, .26, .78), (.09, .09, .34), W)
    box((.16, .26, .955), (.11, .11, .05), DARK())
    box((-.08, -.408, .35), (.26, .022, .04), T)
    box((-.08, -.44, .015), (.36, .10, .03), CONC())
    for x in (-.30, .14):
        box((x, -.404, .33), (.17, .018, .17), GLASS())
        box((x, -.406, .425), (.21, .022, .04), T)
    box((-.08, -.404, .55), (.12, .018, .11), GLASS())
    for y in (-.18, .14):
        box((.302, y, .32), (.018, .14, .14), GLASS())
    box((- .462, -.16, .32), (.018, .14, .14), GLASS())
    box((- .462, .16, .32), (.018, .14, .14), GLASS())
    box((.36, -.292, .18), (.20, .02, .30), TRIM())              # roller door
    for k in range(4):
        box((.36, -.30, .06 + k * .08), (.20, .02, .012), mat('shutter', '#8b8f92', 0.2, 0.7))
    box((.36, -.292, .35), (.24, .04, .03), T)
    box((0, .402, .30), (.16, .018, .14), GLASS())
    box((-.52, -.40, .10), (.20, .05, .20), GREEN())
    box((-.28, -.42, .09), (.16, .05, .18), GREEN())

# ---- A3: timber-frame cottage with dormer ------------------------------
def house_a_timber():
    W, T, R = WALL('#e8dfcd'), WALL('#3a2c24'), ROOF('#7a4b3d')
    set_enter(doors=[(0, .18, .34)], eaves=.62, body=(.78, .74))
    box((0, 0, .31), (.78, .74, .62), W)
    box((0, 0, .02), (.84, .80, .04), CONC())
    prism((0, 0, .62), (.86, .86, .34), R)
    box((0, 0, .79), (.02, .86, .03), R)
    for x in (-.37, .0, .37):                                     # studs
        box((x, -.372, .31), (.03, .016, .62), T)
        box((x, .372, .31), (.03, .016, .62), T)
    for z in (.07, .56):                                          # beams
        box((0, -.374, z), (.80, .016, .03), T)
        box((0, .374, z), (.80, .016, .03), T)
        box((.392, 0, z), (.016, .78, .03), T)
        box((-.392, 0, z), (.016, .78, .03), T)
    for x in (-.19, .19):                                         # framed windows
        box((x, -.370, .40), (.16, .014, .16), T)
        box((x, -.377, .40), (.13, .012, .13), GLASS())
    box((0, -.371, .19), (.18, .016, .30), T)
    box((0, -.405, .015), (.32, .09, .03), CONC())
    for y in (-.18, .18):
        box((.394, y, .40), (.018, .13, .15), GLASS())
        box((-.394, y, .40), (.018, .13, .15), GLASS())
    box((0, -.30, .74), (.26, .24, .18), W)                       # dormer
    ridge_y((0, -.30, .83), (.32, .30, .10), R)
    box((0, -.424, .74), (.11, .014, .08), GLASS())
    box((0, -.44, .69), (.24, .05, .03), T)
    box((-.28, .14, .90), (.08, .08, .26), T)
    box((-.28, .14, 1.04), (.10, .10, .04), DARK())

# ---- B2: attic cottage with mansard roof -------------------------------
def house_b_attic():
    W, R, T = WALL('#8f9c86'), ROOF('#3f4a44'), TRIM('#f1efe6')
    set_enter(doors=[(.27, .15, .32)], back=[(.05, .20, .30)], eaves=.86, body=(.86, .82))
    box((0, 0, .43), (.86, .82, .86), W)
    box((0, 0, .02), (.92, .88, .04), CONC())
    box((0, 0, .88), (.94, .90, .10), R)
    box((0, 0, .945), (.84, .80, .13), R)
    pyramid((0, 0, 1.0), (.76, .72, .26), R)
    for x in (-.24, 0, .24):                                      # dormers
        box((x, -.33, .93), (.18, .22, .13), W)
        pyramid((x, -.33, .995), (.20, .24, .09), R)
        box((x, -.446, .93), (.10, .016, .08), GLASS())
    box((0, -.414, .52), (.66, .02, .04), T)
    windows_grid(-.414, 2, 2, .12, .74, -.30, .30, 'y', out=-.002)
    for z in (.24, .62):
        for y in (-.16, .16):
            box((.432, y, z), (.014, .13, .14), GLASS())
            box((-.432, y, z), (.014, .13, .14), GLASS())
    box((.30, -.44, .015), (.28, .08, .03), CONC())
    box((.30, -.425, .35), (.24, .045, .03), T)
    box((-.32, -.43, .13), (.16, .05, .26), GREEN())
    box((0, -.43, .13), (.14, .05, .22), GREEN())

# ---- B3: porch cottage ------------------------------------------------
def house_b_porch():
    W, R, T = WALL('#c4b6a0'), ROOF('#4a4a4a'), TRIM('#fbf8f0')
    set_enter(doors=[(0, .20, .38)], eaves=.88, body=(.78, .70), off=(0, .02))
    box((0, .02, .45), (.78, .70, .86), W)
    box((0, 0, .02), (.90, .84, .04), CONC())
    box((0, .02, .89), (.86, .78, .09), R)
    pyramid((0, .02, .94), (.80, .72, .22), R)
    box((0, -.48, .04), (.98, .30, .08), TRIM())
    box((0, -.50, .02), (.98, .22, .04), CONC())
    for x in (-.44, -.15, .15, .44):
        box((x, -.60, .34), (.055, .055, .52), TRIM())
    box((0, -.60, .60), (.96, .10, .04), TRIM())
    box((0, -.62, .615), (1.0, .03, .03), TRIM())
    for x in (-.30, .30):                                         # railings
        box((x, -.615, .20), (.26, .02, .03), TRIM())
        box((x, -.615, .30), (.03, .02, .14), TRIM())
    for x in (-.44, .44):
        box((x, -.50, .20), (.02, .20, .03), TRIM())
    box((0, -.34, .38), (.24, .022, .03), TRIM())
    for x in (-.30, .30):
        box((x, -.335, .34), (.16, .018, .16), GLASS())
        box((x, -.335, .62), (.16, .018, .12), GLASS())
    box((0, -.34, .70), (.12, .018, .10), GLASS())
    for y in (-.14, .14):
        box((.392, y, .42), (.018, .14, .16), GLASS())
        box((-.392, y, .42), (.018, .14, .16), GLASS())
    box((0, .39, .30), (.16, .018, .14), GLASS())
    box((-.30, -.38, .09), (.22, .06, .18), GREEN())
    box((.30, -.38, .09), (.22, .06, .18), GREEN())

# ---- C2: concrete slab apartment block --------------------------------
def apartment_slab():
    W, R, T = WALL('#b3b0a8'), ROOF('#6e6b66'), TRIM('#dcd8d0')
    set_enter(doors=[(0, .24, .24)], eaves=.96, body=(.90, .80), levels=6)
    box((0, 0, .48), (.90, .80, .96), W)
    box((0, 0, .015), (.96, .86, .03), CONC())
    for f in range(1, 6):                                         # balcony bays (ground floor is the entrance)
        z = .13 + f * .14
        for bx in (-.23, .23):
            box((bx, -.448, z), (.36, .11, .03), T)
            box((bx, -.494, z + .072), (.36, .02, .095), GLASS())
            box((bx, -.499, z + .133), (.38, .03, .03), T)
            box((bx, -.402, z + .07), (.28, .018, .10), GLASS())
        box((0, -.455, z + .05), (.05, .06, .11), T)              # bay divider
    for f in range(5):                                            # side windows
        z = .19 + f * .14
        for y in (-.26, 0, .26):
            box((.456, y, z), (.014, .12, .09), GLASS())
            box((-.456, y, z), (.014, .12, .09), GLASS())
    box((0, -.402, .07), (.95, .02, .02), mat('slab_dark', '#6f7276', 0.0, 0.85))
    box((0, -.44, .015), (.40, .12, .03), CONC())
    box((0, -.455, .36), (.52, .06, .03), TRIM())
    box((0, 0, .965), (1.0, .90, .04), R)
    box((0, 0, .98), (.82, .74, .03), R)
    box((.18, .10, 1.0), (.32, .26, .10), T)                      # stair penthouse
    box((.18, .10, 1.03), (.36, .30, .02), R)
    box((-.26, -.14, 1.0), (.16, .14, .06), METAL())
    cyl((-.26, .16, .97), .07, .06, CONC(), verts=10)
    box((0, -.462, .44), (.10, .02, .02), SIGN('#ffd166'))

# ---- C3: stucco apartments with projecting balconies -------------------
def apartment_balcony():
    W, R, T = WALL('#e0cdb2'), ROOF('#7c5a4a'), TRIM('#c9b393')
    set_enter(doors=[(0, .18, .27)], eaves=.92, body=(.84, .78), levels=5)
    RAL = METAL()
    box((0, 0, .46), (.84, .78, .92), W)
    box((0, 0, .015), (.90, .84, .03), CONC())
    for f in range(1, 5):                                         # balconies; ground floor is the entrance
        z = .14 + f * .155
        box((0, -.435, z), (.62, .13, .035), T)                   # slab
        for x in (-.30, .30):
            box((x, -.49, z + .10), (.035, .04, .19), T)          # balcony side walls
        box((0, -.505, z + .20), (.64, .025, .03), RAL)           # handrail
        for x in (-.22, .0, .22):
            box((x, -.505, z + .10), (.015, .015, .20), RAL)
        box((-.12, -.393, z + .075), (.18, .018, .12), GLASS())   # glazed door
        box((.14, -.393, z + .075), (.18, .018, .12), GLASS())
    for f in range(5):                                            # side windows
        z = .20 + f * .155
        box((.426, -.10, z), (.014, .14, .10), GLASS())
        box((.426, .12, z), (.014, .10, .10), GLASS())
        box((-.426, -.10, z), (.014, .14, .10), GLASS())
        box((-.426, .12, z), (.014, .10, .10), GLASS())
    box((0, -.40, .03), (.40, .14, .06), TRIM())
    box((0, -.395, .35), (.40, .05, .03), SIGN('#e8b23a'))
    box((0, -.395, .525), (.56, .03, .02), T)
    box((0, 0, .925), (.92, .86, .03), R)
    box((0, 0, .945), (.80, .74, .02), R)
    box((-.22, -.12, .98), (.16, .12, .06), METAL())
    cyl((.22, .16, .99), .11, .09, CONC(), verts=10)
    box((.22, .16, 1.045), (.24, .03, .02), METAL())
    for x in (-.28, 0, .28):
        box((x, .22, 1.0), (.03, .03, .13), TRIM())
    box((0, .22, 1.065), (.62, .03, .03), TRIM())
    box((-.32, -.41, .42), (.14, .05, .20), GREEN())

# ---- D2: all-glass tower with setbacks --------------------------------
def office_glass():
    G, T, M = WALL('#7fa6bb'), TRIM('#e6edf1'), METAL()
    set_enter(doors=[(0, .24, .42)], eaves=1.0, body=(.88, .84), levels=7)
    S = mat('spandrel', '#2f4a5c', 0.25, 0.4)
    box((0, 0, .50), (.88, .84, 1.00), G)
    for f in range(7):                                            # spandrel bands
        z = .16 + f * .135
        box((0, -.424, z), (.88, .02, .06), S)
        box((0, .424, z), (.88, .02, .06), S)
        box((.444, 0, z), (.02, .84, .06), S)
        box((-.444, 0, z), (.02, .84, .06), S)
    for f in range(7):                                            # mullion grid
        z = .09 + f * .135
        box((0, -.436, z), (.90, .022, .016), T)
        box((0, .436, z), (.90, .022, .016), T)
        box((.456, 0, z), (.022, .86, .016), T)
        box((-.456, 0, z), (.022, .86, .016), T)
    for x in (-.30, 0, .30):
        box((x, -.442, .50), (.035, .02, 1.00), T)
        box((x, .442, .50), (.035, .02, 1.00), T)
    for y in (-.30, 0, .30):
        box((.462, y, .50), (.02, .035, 1.00), T)
        box((-.462, y, .50), (.02, .035, 1.00), T)
    box((0, 0, .10), (.92, .88, .16), mat('curtain_dark', '#243544', 0.3, 0.3))
    box((0, -.455, .09), (.50, .03, .10), GLASS())
    box((0, 0, 1.0), (.94, .90, .05), T)
    box((0, 0, 1.06), (.72, .68, .10), G)
    box((0, 0, 1.12), (.76, .72, .03), T)
    box((0, 0, 1.18), (.46, .44, .10), G)
    box((0, 0, 1.235), (.50, .48, .03), T)
    box((0, 0, 1.30), (.05, .05, .10), M)
    box((0, 0, 1.355), (.014, .014, .03), SIGN('#ff5c5c'))
    box((0, -.425, .02), (.60, .02, .02), SIGN('#7fd1ff'))

# ---- D3: brick mid-rise ----------------------------------------------
def office_brick():
    W, T = WALL('#9c6b52'), TRIM('#ded6c6')
    set_enter(doors=[(0, .24, .32)], eaves=.89, body=(.92, .86), levels=5)
    box((0, 0, .07), (.96, .90, .12), CONC())
    box((0, 0, .48), (.92, .86, .82), W)
    box((0, 0, .90), (.96, .90, .06), T)
    box((0, 0, .955), (.82, .78, .03), T)
    for f in range(5):
        z = .19 + f * .15
        windows_grid(-.432, 1, 4, z - .035, z + .035, -.36, .36, 'y', out=-.002, wsize=(.08, .07))
        windows_grid(.432, 1, 4, z - .035, z + .035, -.36, .36, 'y', out=-.002, wsize=(.08, .07))
        for y in (-.26, 0, .26):
            box((.462, y, z), (.014, .10, .07), GLASS())
            box((-.462, y, z), (.014, .10, .07), GLASS())
        if f:
            box((0, -.438, z - .085), (.94, .03, .012), T)
            box((.472, 0, z - .085), (.03, .88, .012), T)
            box((-.472, 0, z - .085), (.03, .88, .012), T)
    box((0, -.46, .30), (.34, .06, .04), T)
    for x in (-.16, 0, .16):
        box((x, -.456, .06), (.10, .02, .14), GLASS())
    for x in (-.18, .18):
        for y in (-.14, .14):
            box((x, y, .98), (.03, .03, .06), METAL())
    cyl((0, 0, 1.05), .18, .14, mat('wood_tank', '#8a6a4a', 0.0, 0.9), verts=10)
    box((0, 0, 1.125), (.36, .03, .02), TRIM())
    box((.30, .20, .93), (.16, .14, .06), METAL())
    box((-.30, -.18, 1.0), (.05, .05, .12), METAL())

# ---- E2: cafe --------------------------------------------------------
def store_cafe():
    W, T = WALL('#e6dcc8'), TRIM('#f7f2e6')
    set_enter(doors=[(.30, .15, .35)], back=[(0, .16, .35)], eaves=.70, body=(.92, .88))
    A1, A2 = mat('awning_cream', '#f0e7d2', 0.0, 0.8), mat('awning_green', '#3f6e52', 0.0, 0.8)
    box((0, 0, .35), (.92, .88, .70), W)
    box((0, 0, .015), (1.0, .94, .03), CONC())
    box((0, 0, .73), (1.0, .94, .07), mat('roof_flat', '#5b5f63', 0.0, 0.9))
    box((0, 0, .785), (.96, .90, .04), TRIM())
    box((-.26, -.446, .21), (.30, .02, .28), GLASS())
    box((.06, -.446, .21), (.26, .02, .28), GLASS())
    for x in (-.41, -.11, -.07, .19):
        box((x, -.452, .21), (.016, .02, .30), TRIM())
    box((-.16, -.446, .09), (.44, .016, .10), TRIM())
    for i in range(8):                                            # striped awning
        x = -.42 + (i + .5) * .105
        box((x, -.50, .44), (.105, .11, .03), A1 if i % 2 else A2, rot=(0.22, 0, 0))
    box((0, -.555, .40), (.86, .02, .05), A2)
    box((0, -.448, .56), (.60, .03, .10), SIGN('#fdf7e8'))
    box((0, -.465, .56), (.46, .02, .05), SIGN('#2e6fb7'))
    box((.33, -.44, .18), (.12, .014, .28), GLASS())
    for y in (-.24, .02, .28):
        box((.464, y, .30), (.014, .16, .20), GLASS())
    for x in (-.26, .12):                                         # tables
        cyl((x, -.70, .10), .025, .20, METAL(), verts=8)
        cyl((x, -.70, .21), .12, .02, TRIM(), verts=10)
        cyl((x, -.70, .34), .012, .26, METAL(), verts=8)
        cyl((x, -.70, .47), .20, .02, A2, verts=10)
        box((x, -.70, .485), (.03, .03, .02), A1)
    for x in (-.42, .42):
        box((x, -.66, .06), (.05, .05, .12), TRIM())
        box((x, -.66, .13), (.10, .10, .03), TRIM())
        box((x, -.66, .20), (.07, .06, .11), GREEN())

# ---- E3: auto shop ---------------------------------------------------
def store_auto():
    W, T, M = WALL('#c9c2b4'), TRIM('#5a5f63'), METAL()
    # two roll-up bays plus the office door; the bays are wide walk-in openings
    set_enter(doors=[(-.145, .16, .40), (.10, .32, .40), (.38, .14, .36)],
              back=[(0, .18, .33)], eaves=.72, body=(.94, .88))
    RED = SIGN('#d13b2f')
    SH = mat('shutter', '#7f858a', 0.2, 0.6)
    box((0, 0, .36), (.94, .88, .72), W)
    box((0, 0, .015), (1.0, .94, .03), CONC())
    box((0, 0, .74), (1.0, .94, .06), TRIM())
    box((0, 0, .80), (.98, .90, .06), TRIM())
    box((0, -.46, .50), (.92, .06, .05), SIGN('#e8b23a'))
    box((0, -.44, .60), (.66, .03, .12), SIGN('#f2f2f2'))
    box((0, -.455, .60), (.46, .02, .06), SIGN('#d13b2f'))
    for y in (-.26, .02, .30):
        box((.471, y, .56), (.014, .16, .10), GLASS())
        box((-.471, y, .56), (.014, .16, .10), GLASS())
    for x in (-.28, -.06):                                       # pumps on the forecourt, clear of the bays
        box((x, -.72, .13), (.11, .11, .22), mat('pump', '#d8d8d4', 0.1, 0.6))
        box((x, -.782, .16), (.05, .02, .09), RED)
        box((x, -.72, .27), (.13, .13, .02), TRIM())
        box((x, -.72, .30), (.05, .05, .04), SIGN('#e8b23a'))
    box((.66, -.48, .30), (.10, .10, .60), M)                    # pylon
    box((.66, -.48, .66), (.30, .14, .18), SIGN('#f2f2f2'))
    box((.66, -.55, .66), (.22, .02, .10), RED)
    box((.66, -.48, .78), (.34, .18, .02), METAL())

for name, fn in [('house_a', house_a), ('house_b', house_b), ('apartment', apartment), ('office', office), ('store', store),
                 ('house_a_brick', house_a_brick), ('house_a_timber', house_a_timber),
                 ('house_b_attic', house_b_attic), ('house_b_porch', house_b_porch),
                 ('apartment_slab', apartment_slab), ('apartment_balcony', apartment_balcony),
                 ('office_glass', office_glass), ('office_brick', office_brick),
                 ('store_cafe', store_cafe), ('store_auto', store_auto), ('stairs', stairs),
                 ('house_a_open', house_a_open)]:
    clear(); fn(); fit_unit(name)
JSON = os.path.join(os.path.dirname(os.path.dirname(OUT)), 'buildings.enter.json')
with open(JSON, 'w') as f:
    json.dump(ENTER, f, indent=2, sort_keys=True)
print(f'{len(ENTER)} enter specs -> {JSON}')
print('DONE')

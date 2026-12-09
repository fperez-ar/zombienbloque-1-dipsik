# Low-poly building models for zumbi-blocks. Run inside Blender.
# Every model is normalized: footprint 1x1 in Blender XY, base z=0, height z=1.
# The game scales the model by the block (w, h, d). +X is the model front.
import bpy, math, os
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
def clear():
    global PARTS
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    PARTS = []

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
    o.scale = (sxy, sxy, 1.0 / max(sz, 1e-6))
    o.location = (-(max(xs) + min(xs)) / 2 * sxy, -(max(ys) + min(ys)) / 2 * sxy, -min(zs) / max(sz, 1e-6))
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.shade_flat()
    path = os.path.join(OUT, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True)
    print(f'{name}: {len(o.data.polygons)} polys -> {path}')

# ---- Building A: small gable house -------------------------------------
def house_a():
    W, R, T = WALL('#c9b79b'), ROOF('#8a4b3c'), TRIM('#efe8da')
    box((0, 0, .26), (.92, .82, .52), W)                       # body
    box((0, 0, .02), (.96, .86, .04), CONC())                  # plinth
    # gable roof, ridge along X
    prism((0, 0, .52), (1.0, .98, .26), R)
    box((.0, .0, .70), (.02, .98, .03), R)                     # ridge cap
    box((.28, .16, .80), (.07, .07, .30), WALL('#b98f74'))     # chimney
    box((.28, .16, .96), (.09, .09, .04), DARK())              # chimney cap
    # door + step (front = -Y)
    box((0, -.414, .16), (.20, .016, .32), DOOR())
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

# ---- Building B: two-storey cottage with porch -------------------------
def house_b():
    W, R, T = WALL('#a7b0b8'), ROOF('#4f5a66'), TRIM('#f2f4f6')
    box((0, 0, .47), (.90, .84, .94), W)
    box((0, 0, .02), (.94, .88, .04), CONC())
    box((0, 0, .95), (.94, .88, .06), R)                       # low hip roof
    box((0, 0, .985), (.86, .80, .03), R)
    for x in (-.20, .20):                                      # porch posts
        box((x, -.56, .18), (.05, .05, .36), T)
    box((0, -.56, .37), (.58, .16, .04), T)                    # porch canopy
    box((0, -.40, .16), (.16, .016, .32), DOOR())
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
    box((-.15, .44, .08), (.34, .02, .12), DOOR())             # back service door
    box((0, 0, .975), (1.0, .96, .05), R)                      # parapet
    box((0, 0, .95), (.90, .86, .02), R)
    box((.20, .16, 1.02), (.20, .16, .10), METAL())            # rooftop unit
    cyl((-.22, -.14, 1.02), .09, .10, CONC(), axis='Z', verts=10)
    box((-.22, -.14, 1.07), (.15, .03, .02), METAL())
    box((0, -.445, .16), (.10, .02, .02), SIGN('#ffd166'))     # entry lamp

# ---- Building D: office tower -----------------------------------------
def office():
    G, T, M = WALL('#8e9aa6'), TRIM('#dfe5ea'), METAL()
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
    box((.34, -.462, .18), (.18, .02, .34), DOOR())            # glazed door frame, flush with mullions
    box((.34, -.454, .18), (.12, .012, .28), GLASS())          # recessed door pane
    # side windows + back door
    for y in (-.26, .02, .30):
        box((.474, y, .26), (.012, .16, .22), GLASS())
        box((-.474, y, .26), (.012, .16, .22), GLASS())
    box((0, .455, .18), (.16, .02, .32), DOOR())
    # roof gear
    box((-.20, .12, .87), (.24, .20, .12), M)
    box((-.20, .12, .93), (.28, .24, .015), M)
    cyl((.22, -.10, .88), .07, .14, CONC(), axis='Z', verts=8)
    box((.22, -.10, .96), (.12, .02, .015), M)
    box((0, -.46, .48), (.06, .02, .02), SIGN('#ff4d4d'))       # door lamp

for name, fn in [('house_a', house_a), ('house_b', house_b), ('apartment', apartment), ('office', office), ('store', store)]:
    clear(); fn(); fit_unit(name)
print('DONE')

# Low-poly weapon & pickup models for zumbi-blocks. Run inside Blender.
# Barrel points +Y (glTF -Z), up +Z, origin at model center.
import bpy, math, os
from mathutils import Euler, Matrix

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public', 'models')
os.makedirs(OUT, exist_ok=True)

def srgb(h):
    h = h.lstrip('#'); c = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]
    f = lambda x: x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    return (f(c[0]), f(c[1]), f(c[2]), 1.0)

MATS = {}
def mat(name, hexcol, metal=0.35, rough=0.55, emit=None, strength=1.0):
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

def cyl(loc, r, depth, material, axis='Y', verts=8, rot=None):
    e = {'Z': (0, 0, 0), 'Y': (math.pi / 2, 0, 0), 'X': (0, math.pi / 2, 0)}[axis]
    if rot: e = rot
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=e)
    o = bpy.context.object
    o.data.materials.append(material); PARTS.append(o); return o

def cone(loc, r, depth, material, verts=8, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=0, depth=depth, location=loc, rotation=rot)
    o = bpy.context.object
    o.data.materials.append(material); PARTS.append(o); return o

def ico(loc, r, material, subdiv=2, scale=(1, 1, 1), rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdiv, radius=r, location=loc, rotation=rot)
    o = bpy.context.object
    o.scale = scale
    o.data.materials.append(material); PARTS.append(o); return o

def torus(loc, major, minor, material, rot=(0, 0, 0), major_seg=12, minor_seg=4):
    bpy.ops.mesh.primitive_torus_add(location=loc, rotation=rot, major_radius=major,
                                     minor_radius=minor, major_segments=major_seg, minor_segments=minor_seg)
    o = bpy.context.object
    o.data.materials.append(material); PARTS.append(o); return o

DARK = lambda: mat('gun_dark', '#23272d', 0.55, 0.45)
METAL = lambda: mat('gun_metal', '#3d444d', 0.65, 0.4)
LIGHT = lambda: mat('gun_light', '#59626d', 0.6, 0.4)
GRIP = lambda: mat('grip', '#2c2824', 0.05, 0.85)
WOOD = lambda: mat('wood', '#6d4a2e', 0.05, 0.75)
GLASS = lambda: mat('glass', '#8fe6ff', 0.1, 0.1, emit='#3fc4e8', strength=2.0)
BRASS = lambda: mat('brass', '#c9a227', 0.8, 0.35)
ACC = lambda hexcol: mat('accent_' + hexcol.strip('#'), hexcol, 0.5, 0.35)
WOOD_PLANK = lambda: mat('wood_plank', '#8b5f38', 0.05, 0.78)
WOOD_DARK = lambda: mat('wood_dark', '#5d4023', 0.05, 0.82)
STEEL = lambda: mat('wire_steel', '#9aa4ad', 0.7, 0.4)
STEEL_DARK = lambda: mat('wire_steel_dark', '#5b636b', 0.7, 0.45)
BARB = lambda: mat('wire_barb', '#c7ced4', 0.8, 0.3)

def finish(name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in PARTS: o.select_set(True)
    bpy.context.view_layer.objects.active = PARTS[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.join()
    o = bpy.context.object; o.name = name
    # put origin at world 0 so game placement math is simple
    o.data.transform(Matrix.Translation(o.location)); o.location = (0, 0, 0)
    # recalc normals + shade flat for crisp low-poly look
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.shade_flat()
    path = os.path.join(OUT, name + '.glb')
    try:
        bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True)
    except TypeError:
        bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_selected=True, export_apply=True)
    print(f'{name}: {len(o.data.polygons)} polys -> {path}')

def pistol(accent):
    A = ACC(accent)
    box((0, .03, .035), (.052, .36, .06), METAL())            # slide
    cyl((0, .235, .035), .016, .06, DARK())                   # barrel tip
    box((0, -.01, -.005), (.048, .30, .04), DARK())           # frame
    box((0, -.06, -.055), (.045, .09, .012), DARK())          # trigger guard bottom
    box((0, -.10, -.032), (.045, .012, .05), DARK())          # trigger guard front
    box((0, -.135, -.10), (.046, .085, .19), GRIP(), (-0.25, 0, 0))
    box((0, -.135, -.10), (.05, .05, .09), A, (-0.25, 0, 0))  # grip accent plate
    box((0, .205, .072), (.012, .02, .018), DARK())           # front sight
    box((0, -.10, .072), (.034, .02, .018), DARK())           # rear sight

def smg(accent):
    A = ACC(accent)
    box((0, -.02, .02), (.062, .34, .085), METAL())           # receiver
    box((0, .02, .072), (.03, .22, .018), DARK())             # top rail
    cyl((0, .24, .02), .018, .22, DARK())                     # barrel
    box((0, .17, .02), (.05, .10, .055), LIGHT())             # shroud
    box((0, .22, .062), (.012, .02, .03), DARK())             # front sight
    box((0, -.01, -.075), (.04, .085, .16), DARK(), (.15, 0, 0))  # mag
    box((0, -.15, -.075), (.045, .05, .13), GRIP(), (-0.2, 0, 0))
    box((0, -.10, -.04), (.04, .06, .012), DARK())            # trigger guard
    box((.03, -.26, .02), (.012, .20, .02), DARK())           # stock rail R
    box((-.03, -.26, .02), (.012, .20, .02), DARK())          # stock rail L
    box((0, -.365, .005), (.06, .022, .09), DARK())           # butt plate
    box((.033, -.02, .04), (.006, .16, .03), A)               # accent R
    box((-.033, -.02, .04), (.006, .16, .03), A)              # accent L

def shotgun(accent):
    A = ACC(accent)
    box((0, -.16, .005), (.06, .20, .09), METAL())            # receiver
    cyl((0, .17, .032), .022, .46, DARK())                    # barrel
    cyl((0, .13, -.015), .016, .42, LIGHT())                  # mag tube
    box((0, .10, -.01), (.075, .15, .065), WOOD())            # pump
    box((0, -.30, -.015), (.05, .20, .085), WOOD(), (0.08, 0, 0))  # stock
    box((0, -.405, -.022), (.055, .02, .10), DARK())          # butt pad
    box((0, -.225, -.085), (.045, .05, .13), WOOD(), (-0.15, 0, 0))  # grip
    box((0, -.175, -.045), (.04, .06, .012), DARK())          # trigger guard
    cyl((0, .385, .058), .008, .015, BRASS(), axis='Z')       # bead sight
    box((.032, -.16, .005), (.006, .12, .035), A)             # accent R
    box((-.032, -.16, .005), (.006, .12, .035), A)            # accent L

def rifle(accent):
    A = ACC(accent)
    box((0, -.10, .01), (.058, .30, .08), METAL())            # receiver
    box((0, .11, .015), (.055, .24, .06), DARK())             # handguard
    cyl((0, .30, .015), .016, .34, DARK())                    # barrel
    cyl((0, .475, .015), .024, .05, METAL())                  # brake
    box((0, -.32, -.005), (.05, .22, .08), DARK())            # stock
    box((0, -.435, -.005), (.052, .02, .09), GRIP())          # butt pad
    box((0, -.03, -.085), (.04, .09, .15), DARK(), (.1, 0, 0))   # mag
    box((0, -.20, -.075), (.045, .05, .12), GRIP(), (-0.22, 0, 0))
    box((0, -.155, -.04), (.04, .06, .012), DARK())           # trigger guard
    cyl((0, -.02, .115), .03, .20, DARK())                    # scope tube
    cyl((0, .085, .115), .034, .022, DARK())                  # front bell
    cyl((0, -.12, .115), .034, .022, DARK())                  # rear bell
    cyl((0, .098, .115), .028, .006, GLASS())                 # lens
    box((0, .05, .085), (.02, .03, .05), DARK())              # mount F
    box((0, -.07, .085), (.02, .03, .05), DARK())             # mount R
    box((.031, .11, .015), (.006, .14, .03), A)               # accent R
    box((-.031, .11, .015), (.006, .14, .03), A)              # accent L

def sniper(accent):
    A = ACC(accent)
    box((0, -.12, 0), (.05, .30, .075), METAL())              # receiver
    cyl((0, .25, .015), .014, .44, DARK())                    # barrel
    cyl((0, .49, .015), .02, .05, DARK())                     # brake
    box((0, -.36, -.005), (.048, .26, .075), DARK())          # stock
    box((0, -.31, .06), (.042, .16, .04), DARK())             # cheek riser
    box((0, -.50, -.005), (.05, .02, .09), GRIP())            # butt pad
    box((0, -.26, -.07), (.045, .05, .12), GRIP(), (-0.22, 0, 0))
    box((0, -.215, -.035), (.04, .06, .012), DARK())          # trigger guard
    box((0, -.14, -.08), (.036, .08, .10), DARK(), (.1, 0, 0))   # mag
    cyl((0, -.05, .125), .036, .30, DARK())                   # scope tube
    cyl((0, .11, .125), .042, .04, DARK())                    # front bell
    cyl((0, -.21, .125), .042, .04, DARK())                   # rear bell
    cyl((0, .132, .125), .034, .006, GLASS())                 # lens
    cyl((0, -.05, .165), .018, .05, DARK(), axis='Z')         # turret
    box((0, .02, .09), (.02, .035, .05), DARK())              # mount F
    box((0, -.12, .09), (.02, .035, .05), DARK())             # mount R
    box((.035, .28, -.085), (.012, .02, .20), DARK(), (0, 0.3, 0))   # bipod R
    box((-.035, .28, -.085), (.012, .02, .20), DARK(), (0, -0.3, 0))  # bipod L
    box((.026, -.36, -.005), (.006, .16, .04), A)             # accent R
    box((-.026, -.36, -.005), (.006, .16, .04), A)            # accent L

def medkit():
    W = mat('white', '#e9edf1', 0.05, 0.7)
    R = mat('red', '#e0364a', 0.05, 0.6)
    box((0, 0, 0), (.38, .26, .16), W)
    box((0, 0, .085), (.19, .05, .012), R)
    box((0, 0, .085), (.05, .19, .012), R)
    box((0, .14, .02), (.10, .012, .05), R)                   # front cross bar
    box((0, .14, .02), (.04, .012, .10), R)                   # front cross bar
    box((0, 0, .105), (.12, .03, .02), DARK())                # handle

def ammo_box():
    O = mat('olive', '#5c6b3a', 0.2, 0.65)
    OL = mat('olive_light', '#72833f', 0.2, 0.6)
    box((0, 0, -.02), (.40, .26, .18), O)
    box((0, 0, .075), (.42, .28, .05), OL)                    # lid
    box((0, .15, .02), (.08, .02, .06), DARK())               # latch
    for x in (-.07, 0, .07):
        cyl((x, -.01, .11), .022, .10, BRASS(), axis='Z')
    box((0, -.14, .02), (.16, .012, .05), mat('stencil', '#d9d2b0', 0.05, 0.8))

def double_damage():
    M = mat('crystal', '#ff4dff', 0.15, 0.2, emit='#ff2bd6', strength=2.5)
    cone((0, 0, .09), .13, .18, M, verts=4)
    cone((0, 0, -.09), .13, .18, M, verts=4, rot=(math.pi, 0, 0))

def nuke():
    Y = mat('nuke_yellow', '#e8d24a', 0.3, 0.45, emit='#6b5c10', strength=0.4)
    K = mat('nuke_dark', '#2a2a2a', 0.4, 0.55)
    cyl((0, 0, .02), .15, .28, Y, axis='Z')
    cone((0, 0, .26), .15, .20, Y, verts=8)
    cyl((0, 0, -.02), .152, .05, K, axis='Z')
    for a in range(4):
        ang = a * math.pi / 2
        x, y = math.sin(ang) * .155, math.cos(ang) * .155
        box((x, y, -.06), (abs(math.cos(ang)) * .12 + .012, abs(math.sin(ang)) * .12 + .012, .18), K,
            (0, 0, ang))

def rocket_launcher(accent):
    A = ACC(accent)
    cyl((0, .02, .03), .085, .92, METAL())
    cyl((0, .47, .03), .105, .10, DARK())
    cyl((0, .53, .03), .11, .02, A)
    cyl((0, -.40, .03), .10, .12, DARK())
    cyl((0, -.47, .03), .115, .04, A)
    cone((0, -.58, .03), .10, .16, DARK(), rot=(math.pi / 2, 0, 0))
    box((0, -.02, .155), (.05, .30, .05), DARK())
    cyl((0, .19, .175), .045, .16, DARK())
    cyl((0, .27, .175), .05, .02, A)
    cyl((0, .11, .175), .05, .02, A)
    cyl((0, .28, .175), .038, .006, GLASS())
    box((0, -.18, -.115), (.05, .07, .18), GRIP(), (-0.18, 0, 0))
    box((0, -.10, -.06), (.04, .10, .012), DARK())
    box((0, .16, -.12), (.045, .06, .14), GRIP(), (0.15, 0, 0))
    box((0, -.47, -.06), (.06, .18, .12), DARK())
    box((0, -.56, -.09), (.05, .06, .22), GRIP())
    box((.088, .02, .03), (.006, .40, .05), A)
    box((-.088, .02, .03), (.006, .40, .05), A)

def rocket_proj(accent):
    A = ACC(accent)
    cyl((0, .02, 0), .05, .42, LIGHT())
    cyl((0, .24, 0), .052, .08, A)
    cone((0, .39, 0), .05, .22, A, rot=(-math.pi / 2, 0, 0))
    cyl((0, -.24, 0), .045, .12, DARK())
    cone((0, -.33, 0), .035, .06, DARK(), rot=(math.pi / 2, 0, 0))
    box((.09, -.26, 0), (.12, .16, .02), A)
    box((-.09, -.26, 0), (.12, .16, .02), A)
    box((0, -.26, .09), (.02, .16, .12), A)
    box((0, -.26, -.09), (.02, .16, .12), A)

GLOW = lambda hexcol: mat('glow_' + hexcol.strip('#'), hexcol, 0.1, 0.25, emit=hexcol, strength=2.2)


def extrude(profile, thick, material, loc=(0, 0, 0)):
    """Extrude a closed 2D profile (x, z) along Y by `thick`."""
    n = len(profile); h = thick / 2
    v = [(x, -h, z) for x, z in profile] + [(x, h, z) for x, z in profile]
    f = [tuple(range(n - 1, -1, -1)), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        f.append((i, j, j + n, i + n))
    me = bpy.data.meshes.new('ex'); me.from_pydata(v, [], f); me.update()
    o = bpy.data.objects.new('ex', me)
    bpy.context.collection.objects.link(o)
    o.location = loc; o.data.materials.append(material); PARTS.append(o); return o


def invulnerability():
    """Round shield, emissive ward cross on both faces."""
    S = mat('shield_body', '#2f7d55', 0.6, 0.35)
    R = mat('shield_rim', '#c9d6cf', 0.7, 0.3)
    G = GLOW('#7dff9e')
    cyl((0, 0, 0), .165, .05, S, axis='Y', verts=12)           # disc
    torus((0, 0, 0), .168, .018, R, rot=(math.pi / 2, 0, 0))   # rim
    for sy in (-1, 1):
        cyl((0, sy * .033, 0), .055, .022, G, axis='Y', verts=8)
        box((0, sy * .045, .085), (.03, .016, .175), G)
        box((0, sy * .045, 0), (.175, .016, .03), G)
    box((0, 0, .175), (.05, .06, .045), R)                     # top mount


def bullet_time():
    """Stopwatch: dark case, glowing face, two hands."""
    C = mat('clock_case', '#243447', 0.65, 0.4)
    R = mat('clock_rim', '#8fe6ff', 0.7, 0.3)
    F = mat('clock_face', '#0d2b3d', 0.1, 0.4, emit='#1d6f8c', strength=1.2)
    H = GLOW('#7fe7ff')
    cyl((0, 0, 0), .16, .055, C, axis='Y', verts=14)          # case
    cyl((0, -.031, 0), .152, .012, R, axis='Y', verts=14)     # bezel
    cyl((0, -.044, 0), .128, .008, F, axis='Y', verts=14)     # face
    box((0, -.053, .06), (.016, .012, .12), H)                # minute hand
    box((.045, -.055, 0), (.10, .012, .016), H)               # hour hand
    cyl((0, -.058, 0), .018, .014, R, axis='Y', verts=8)      # pin
    cyl((0, .005, .185), .022, .045, R, axis='X', verts=8)    # crown
    for sx in (-1, 1):
        box((sx * .07, .005, .20), (.05, .04, .025), C, (0, sx * .5, 0))


def moon_gravity():
    """Cratered moon with an orbit ring."""
    M = mat('moon', '#cfcbd8', 0.05, 0.85)
    D = mat('moon_dark', '#7c7692', 0.05, 0.9)
    O = GLOW('#c8b6ff')
    ico((0, 0, 0), .15, M, subdiv=2)
    ico((.055, -.075, .075), .05, D, subdiv=1, scale=(1, 1, .45))
    ico((-.065, -.06, -.015), .042, D, subdiv=1, scale=(1, 1, .45))
    ico((.012, -.115, .012), .032, D, subdiv=1, scale=(1, 1, .45))
    ico((-.045, .01, .105), .036, D, subdiv=1, scale=(1, 1, .45))
    torus((0, 0, 0), .245, .011, O, rot=(.45, 0, .2))


def wave_modifier():
    """Alarm beacon: more zombies next wave."""
    K = mat('alarm_base', '#2b2f36', 0.6, 0.45)
    Y = mat('alarm_stripe', '#e8b13a', 0.3, 0.5, emit='#4a3205', strength=0.5)
    R = GLOW('#ff6a3d')
    cyl((0, 0, -.14), .14, .06, K, axis='Z', verts=10)        # base
    cyl((0, 0, -.06), .095, .12, K, axis='Z', verts=10)       # column
    cyl((0, 0, -.09), .10, .035, Y, axis='Z', verts=10)       # stripe
    ico((0, 0, .05), .095, R, subdiv=2, scale=(1, 1, .95))    # lamp
    cyl((0, 0, .135), .035, .035, K, axis='Z', verts=8)       # cap
    for a in range(4):
        ang = a * math.pi / 2 + math.pi / 4
        box((math.sin(ang) * .125, math.cos(ang) * .125, .02),
            (.03, .05, .16), K, (0, 0, ang))


def speed_upgrade():
    """Lightning bolt."""
    G = GLOW('#7fe7ff')
    extrude([(.03, .20), (-.075, -.01), (-.005, -.01), (-.03, -.20),
             (.085, .045), (.015, .045)], .07, G)


def health_upgrade():
    """Heart."""
    G = mat('heart', '#2fa35c', 0.1, 0.45, emit='#1f7a3f', strength=1.0)
    cyl((-.055, 0, .04), .085, .10, G, axis='Y', verts=10)
    cyl((.055, 0, .04), .085, .10, G, axis='Y', verts=10)
    cone((0, 0, -.075), .17, .20, G, verts=4, rot=(math.pi, 0, math.pi / 4))


def drop_upgrade():
    """Loot chest."""
    W = mat('chest_wood', '#6d4a2e', 0.05, 0.8)
    B = mat('chest_brass', '#c9a227', 0.8, 0.35)
    cyl((0, 0, .02), .105, .30, W, axis='X', verts=8)         # domed lid
    box((0, 0, -.045), (.30, .19, .11), W)                    # body
    box((0, 0, -.02), (.325, .215, .028), B)                   # girth band
    for sx in (-1, 1):
        box((sx * .09, 0, .02), (.028, .23, .13), B)          # lid straps
    box((0, -.098, -.045), (.055, .022, .05), B)              # lock
    box((0, .098, -.045), (.055, .022, .05), B)


def barricade_wood():
    """Wood barricade. Nominal 3.4 wide x 2.2 high, base Z=0, front -Y."""
    for sx in (-1, 1):
        box((sx * 1.56, 0, 1.1), (.22, .22, 2.2), WOOD_DARK())        # posts
        box((sx * 1.5, .1, .07), (.34, .85, .14), WOOD_DARK())        # feet
    for i in range(6):                                                  # vertical planks
        x = -1.3 + i * .52
        box((x, -.01, 1.0), (.44, .09, 1.55), WOOD_PLANK() if i % 2 else WOOD())
    for z in (.45, 1.65):
        box((0, -.1, z), (3.0, .1, .14), WOOD_DARK())                  # rails
    box((0, 0, 2.1), (3.36, .2, .16), WOOD_DARK())                     # cap
    box((0, -.22, 1.05), (2.8, .09, .17), WOOD_DARK(), (0, .5, 0))     # diagonal brace
    for sx in (-1, 1):                                                 # cap nails
        cyl((sx * 1.52, 0, 2.22), .028, .06, BRASS(), axis='Z', verts=6)


def barricade_wire():
    """Steel mesh barricade. Nominal 3.4 wide x 2.2 high, base Z=0, front -Y."""
    S, SD = STEEL(), STEEL_DARK()
    for sx in (-1, 1):
        cyl((sx * 1.6, 0, 1.1), .06, 2.2, S, axis='Z', verts=8)        # posts
        box((sx * 1.6, 0, .05), (.24, .6, .1), SD)                     # post feet
    cyl((0, 0, 2.16), .05, 3.3, S, axis='X', verts=8)                  # top rail
    cyl((0, 0, .38), .04, 3.26, S, axis='X', verts=8)                  # bottom rail
    for i in range(13):                                                # vertical wires
        box((-1.5 + i * .25, 0, 1.27), (.025, .025, 1.74), S)
    for i in range(7):                                                 # horizontal wires
        box((0, 0, .5 + i * .25), (3.24, .025, .025), S)
    for x in (-1.05, 0, 1.05):                                         # razor coil
        torus((x, 0, 2.3), .15, .018, BARB(), rot=(0, math.pi / 2, 0), major_seg=10, minor_seg=4)
    for sx in (-1, 1):                                                 # corner brackets
        box((sx * 1.47, 0, 2.02), (.14, .14, .28), SD)
        box((sx * 1.47, 0, .3), (.14, .14, .24), SD)


def hammer(accent):
    """Sledgehammer: wooden haft, steel head. Handle points +Y, head across X."""
    A = ACC(accent)
    S = mat('hammer_steel', '#555c63', 0.8, 0.35)
    SL = mat('hammer_steel_light', '#7d858d', 0.8, 0.3)
    box((0, -.02, 0), (.05, .92, .05), WOOD())                 # haft
    box((0, -.44, 0), (.062, .16, .062), GRIP())               # butt wrap
    box((0, .08, 0), (.056, .06, .056), A)                     # accent band
    box((0, .13, 0), (.054, .03, .054), DARK())                # band edge
    cyl((0, .30, 0), .046, .10, DARK())                        # collar
    cyl((0, .375, 0), .075, .30, S, axis='X', verts=8)         # head
    box((0, .375, 0), (.315, .062, .105), DARK())              # head band
    for sx in (-1, 1):
        cyl((sx * .165, .375, 0), .088, .05, SL, axis='X', verts=8)   # striking face
        cyl((sx * .192, .375, 0), .06, .012, S, axis='X', verts=8)    # face bevel


WEAPONS = {
    'pistol': (pistol, '#c0c0c0'),
    'hammer': (hammer, '#c8a15a'),
    'smg': (smg, '#7fd6ff'),
    'shotgun': (shotgun, '#ffb04a'),
    'rifle': (rifle, '#8affa0'),
    'sniper': (sniper, '#ff5c7a'),
    'rocket': (rocket_launcher, '#ff7a3d'),
}
for name, (fn, accent) in WEAPONS.items():
    clear(); fn(accent); finish(name)
clear(); rocket_proj('#ff7a3d'); finish('rocket_proj')
PICKUPS = {'medkit': medkit, 'ammo_box': ammo_box, 'double_damage': double_damage, 'nuke': nuke,
           'invulnerability': invulnerability, 'bullet_time': bullet_time, 'moon_gravity': moon_gravity,
           'wave_modifier': wave_modifier, 'speed_upgrade': speed_upgrade,
           'health_upgrade': health_upgrade, 'drop_upgrade': drop_upgrade}
for name, fn in PICKUPS.items():
    clear(); fn(); finish(name)

for name, fn in {'barricade_wood': barricade_wood, 'barricade_wire': barricade_wire}.items():
    clear(); fn(); finish(name)

# lay everything out for a preview render
clear()
xs = -1.4
for f in sorted(os.listdir(OUT)):
    if not f.endswith('.glb'): continue
    bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, f))
    o = bpy.context.object
    o.location = (xs, 0, .6 if f.split('.')[0] in PICKUPS else 0)
    xs += 1.1
print('DONE')

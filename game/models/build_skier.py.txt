"""
Builds the skier character in Blender and exports it as a rigged GLB.

Run with:  python build_skier.py   (needs the `bpy` package, Blender 5.x)

Blender coordinates: Z is up, the skier faces -Y, their left side is +X.
The exporter converts this to Y-up / facing +Z for the game.
Everything is one skinned mesh so the game only has to load one object.
"""
import bpy, bmesh, math, os, sys
from mathutils import Vector

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
GLB = os.path.join(OUT, "game", "models", "skier.glb")

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ---------------------------------------------------------------- palette
# Retro mountain-town kit: mustard shell, rust and cream chest stripes,
# deep navy pants, cream helmet, rose-gold mirrored lens.
def mat(name, hexcol, rough=0.7, metal=0.0, double=False, sheen=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    h = hexcol.lstrip("#")
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*lin, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    m.diffuse_color = (*lin, 1)
    m.use_backface_culling = not double
    return m

M = {
    "jacket": mat("Jacket", "#D9971F", 0.62),
    "stripeA": mat("StripeRust", "#B4442A", 0.62),
    "stripeB": mat("StripeCream", "#EFE4CC", 0.62),
    "pants": mat("Pants", "#1F2C45", 0.75, double=True),
    "gloves": mat("Gloves", "#3A2A20", 0.5),
    "gaiter": mat("Gaiter", "#2A3B5C", 0.9),
    "helmet": mat("Helmet", "#EEE7D8", 0.35, double=True),
    "frame": mat("GoggleFrame", "#1C1C1F", 0.45),
    "lens": mat("Lens", "#E07A55", 0.08, 0.85),
    "strap": mat("Strap", "#B4442A", 0.8),
    "boot": mat("Boot", "#2B2B30", 0.35),
    "buckle": mat("Buckle", "#C9CCD2", 0.25, 0.9),
    "skiTop": mat("SkiTop", "#EFE4CC", 0.3),
    "skiTip": mat("SkiTip", "#B4442A", 0.3),
    "skiBase": mat("SkiBase", "#141416", 0.4),
    "pole": mat("Pole", "#8C9096", 0.3, 0.8),
    "grip": mat("PoleGrip", "#1C1C1F", 0.6),
}
MAT_ORDER = list(M.keys())

# ---------------------------------------------------------------- skeleton
# joint positions (metres). Left side is +X; the right side is mirrored.
J = {
    "pelvis": (0, 0, 0.97), "waist": (0, 0, 1.10), "chest": (0, 0, 1.30),
    "neck": (0, 0, 1.46), "head": (0, -0.005, 1.60), "headTop": (0, 0, 1.73),
    "clav": (0.05, 0, 1.42), "shoulder": (0.19, 0.0, 1.415), "elbow": (0.33, 0.02, 1.19),
    "wrist": (0.43, -0.02, 0.99), "handTip": (0.47, -0.045, 0.905),
    "hip": (0.10, 0, 0.93), "knee": (0.11, -0.01, 0.53), "ankle": (0.11, 0.01, 0.16),
    "toe": (0.11, -0.15, 0.16),
}
def jp(name, side=1):
    x, y, z = J[name]
    return Vector((x * side, y, z))

# bones: name, head, tail, parent
BONES = [("hips", jp("pelvis"), jp("waist"), None),
         ("spine", jp("waist"), jp("chest"), "hips"),
         ("chest", jp("chest"), jp("neck"), "spine"),
         ("neck", jp("neck"), Vector((0, 0, 1.55)), "chest"),
         ("head", Vector((0, 0, 1.55)), jp("headTop"), "neck")]
for s, sfx in ((1, "L"), (-1, "R")):
    BONES += [(f"clavicle_{sfx}", jp("clav", s), jp("shoulder", s), "chest"),
              (f"upperarm_{sfx}", jp("shoulder", s), jp("elbow", s), f"clavicle_{sfx}"),
              (f"forearm_{sfx}", jp("elbow", s), jp("wrist", s), f"upperarm_{sfx}"),
              (f"hand_{sfx}", jp("wrist", s), jp("handTip", s), f"forearm_{sfx}"),
              (f"thigh_{sfx}", jp("hip", s), jp("knee", s), "hips"),
              (f"shin_{sfx}", jp("knee", s), jp("ankle", s), f"thigh_{sfx}"),
              (f"foot_{sfx}", jp("ankle", s), jp("toe", s), f"shin_{sfx}")]

arm_data = bpy.data.armatures.new("SkierRig")
rig = bpy.data.objects.new("SkierRig", arm_data)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for name, h, t, parent in BONES:
    b = arm_data.edit_bones.new(name)
    b.head, b.tail = h, t
    if parent:
        b.parent = arm_data.edit_bones[parent]
        b.use_connect = False
bpy.ops.object.mode_set(mode="OBJECT")

# ---------------------------------------------------------------- body (skin modifier)
verts, radii, edges = [], [], []
def add(p, r):
    verts.append(p); radii.append(r); return len(verts) - 1

v_pel = add(jp("pelvis"), (0.165, 0.130))
v_wai = add(jp("waist"), (0.172, 0.135))
v_che = add(jp("chest"), (0.198, 0.145))
v_nek = add(jp("neck") + Vector((0, 0, 0.02)), (0.075, 0.078))
v_hed = add(jp("head"), (0.112, 0.124))
v_top = add(jp("headTop") - Vector((0, 0, 0.035)), (0.085, 0.09))
edges += [(v_pel, v_wai), (v_wai, v_che), (v_che, v_nek), (v_nek, v_hed), (v_hed, v_top)]
for s in (1, -1):
    sh = add(jp("shoulder", s), (0.088, 0.088))
    el = add(jp("elbow", s), (0.070, 0.070))
    wr = add(jp("wrist", s), (0.058, 0.058))
    ha = add(jp("handTip", s), (0.060, 0.047))
    hp = add(jp("hip", s), (0.105, 0.105))
    kn = add(jp("knee", s), (0.088, 0.090))
    an = add(jp("ankle", s) + Vector((0, -0.01, 0.06)), (0.090, 0.094))
    edges += [(v_che, sh), (sh, el), (el, wr), (wr, ha), (v_pel, hp), (hp, kn), (kn, an)]

me = bpy.data.meshes.new("BodySkeleton")
me.from_pydata([tuple(v) for v in verts], edges, [])
body = bpy.data.objects.new("Body", me)
scene.collection.objects.link(body)
skin = body.modifiers.new("Skin", "SKIN")
skin.branch_smoothing = 0.6
sv = me.skin_vertices[0].data
for i, r in enumerate(radii):
    sv[i].radius = r
sv[v_pel].use_root = True
sub = body.modifiers.new("Subsurf", "SUBSURF")
sub.levels = 2
dg = bpy.context.evaluated_depsgraph_get()
body_mesh = bpy.data.meshes.new_from_object(body.evaluated_get(dg))
bpy.data.objects.remove(body)
body = bpy.data.objects.new("Skier", body_mesh)
scene.collection.objects.link(body)

# ---------------------------------------------------------------- weights + materials for the body
segs = [(n, h, t) for n, h, t, _ in BONES]
def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
    return (p - (a + ab * t)).length

def body_weights(p):
    d = sorted(((seg_dist(p, h, t), n) for n, h, t in segs))
    # never blend across the body midline into the other limb
    side = "L" if p.x > 0.03 else ("R" if p.x < -0.03 else None)
    d = [x for x in d if not (side and x[1].endswith("_R" if side == "L" else "_L"))]
    top = d[:3]
    w = [(1.0 / max(dd, 0.004) ** 4, n) for dd, n in top]
    tot = sum(x for x, _ in w)
    return [(x / tot, n) for x, n in w if x / tot > 0.02], top[0][1]

bm = bmesh.new(); bm.from_mesh(body.data)
for z in (0.235, 0.93, 1.235, 1.300, 1.345):
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=0.0001,
                           plane_co=(0, 0, z), plane_no=(0, 0, 1))
for x in (0.405, -0.405):   # glove cuff line on the forearm
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=0.0001,
                           plane_co=(x, 0, 1.0), plane_no=(0.55 if x > 0 else -0.55, 0, -0.83))
bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
# open pant hem: the baggy cuff drops over the boot instead of going into it
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_center_median().z < 0.235], context="FACES")
bm.to_mesh(body.data); bm.free()

for m in M.values():
    body.data.materials.append(m)
MI = {k: i for i, k in enumerate(MAT_ORDER)}

groups = {n: body.vertex_groups.new(name=n) for n, *_ in BONES}
for v in body.data.vertices:
    ws, _ = body_weights(v.co)
    for w, n in ws:
        groups[n].add([v.index], w, "REPLACE")

for poly in body.data.polygons:
    c = poly.center
    _, near = body_weights(c)
    if near.startswith(("hand", "forearm")) and abs(c.x) > 0.25 and (abs(c.x) - 0.405) * 0.55 - (c.z - 1.0) * 0.83 > 0:
        k = "gloves"
    elif near in ("head", "neck"):
        k = "gaiter"
    elif c.z < 0.93 and not near.startswith(("hand", "forearm", "upperarm")):
        k = "pants"
    elif 1.235 < c.z < 1.30 and not near.startswith(("forearm", "hand")):
        k = "stripeA"
    elif 1.30 <= c.z < 1.345 and not near.startswith(("forearm", "hand")):
        k = "stripeB"
    else:
        k = "jacket"
    poly.material_index = MI[k]
    poly.use_smooth = True

# ---------------------------------------------------------------- rigid gear
def new_obj(name, bm):
    m = bpy.data.meshes.new(name)
    bm.to_mesh(m); bm.free()
    o = bpy.data.objects.new(name, m)
    scene.collection.objects.link(o)
    return o

def finish(o, matkey, bone, smooth=False):
    o.data.materials.append(M[matkey])
    for p in o.data.polygons:
        p.use_smooth = smooth
    vg = o.vertex_groups.new(name=bone)
    vg.add(list(range(len(o.data.vertices))), 1.0, "REPLACE")
    return o

def box(name, size, loc, bevel=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2])) + Vector(loc)
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=3, affect="EDGES")
    return new_obj(name, bm)

def cyl(name, p0, p1, r, seg=10):
    p0, p1 = Vector(p0), Vector(p1)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=(p1 - p0).length)
    o = new_obj(name, bm)
    d = (p1 - p0).normalized()
    o.rotation_mode = "QUATERNION"
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d)
    o.location = (p0 + p1) / 2
    return o

gear = []

# helmet: half sphere, a bit longer front-to-back, low at the back
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=28, v_segments=16, radius=0.146)
kill = [v for v in bm.verts if v.co.z < -0.035 + 0.05 * max(0.0, -v.co.y / 0.146)]
bmesh.ops.delete(bm, geom=kill, context="VERTS")
for v in bm.verts:
    v.co.y *= 1.1
    v.co += Vector((0, 0.004, 1.628))
gear.append(finish(new_obj("Helmet", bm), "helmet", "head", True))

# goggles: curved strip across the face (frame + mirrored lens) and a strap
def arc_strip(name, R, z0, z1, a0, a1, n=16, yoff=0.0):
    bm = bmesh.new()
    rows = []
    for i in range(n + 1):
        a = math.radians(a0 + (a1 - a0) * i / n)
        x, y = math.sin(a) * R, -math.cos(a) * R * 1.06 + yoff
        rows.append((bm.verts.new((x, y, z0)), bm.verts.new((x, y, z1))))
    for i in range(n):
        bm.faces.new((rows[i][0], rows[i + 1][0], rows[i + 1][1], rows[i][1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=0.008)
    return new_obj(name, bm)

gear.append(finish(arc_strip("GoggleFrame", 0.140, 1.546, 1.654, -82, 82, n=20), "frame", "head", True))
gear.append(finish(arc_strip("GoggleLens", 0.150, 1.556, 1.644, -68, 68, n=20, yoff=-0.003), "lens", "head", True))
gear.append(finish(arc_strip("GoggleStrap", 0.157, 1.592, 1.622, 78, 282, n=24), "strap", "head", True))
# tall jacket collar
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=False, segments=20, radius1=0.112, radius2=0.098, depth=0.075)
for v in bm.verts:
    v.co.y *= 1.08
    v.co += Vector((0, 0.008, 1.478))
gear.append(finish(new_obj("Collar", bm), "jacket", "chest", True))

for s, sfx in ((1, "L"), (-1, "R")):
    foot = f"foot_{sfx}"
    x = 0.11 * s
    # boot shell, cuff, buckles
    gear.append(finish(box(f"Boot_{sfx}", (0.115, 0.30, 0.10), (x, -0.025, 0.09), 0.02), "boot", foot))
    gear.append(finish(box(f"BootCuff_{sfx}", (0.118, 0.155, 0.24), (x, 0.012, 0.215), 0.03), "boot", foot))
    for i, z in enumerate((0.15, 0.205)):
        gear.append(finish(box(f"Buckle_{sfx}{i}", (0.13, 0.03, 0.014), (x, -0.03 + i * 0.04, z)), "buckle", foot))
    gear.append(finish(box(f"Binding_{sfx}", (0.07, 0.36, 0.022), (x, -0.025, 0.029)), "boot", foot))

    # ski: flat plank with an upturned tip and a slight tail kick
    L, W, T = 1.62, 0.088, 0.016
    yc = -0.06
    bm = bmesh.new()
    n = 28
    prev = None
    for i in range(n + 1):
        u = i / n                         # 0 = tail, 1 = tip
        y = yc + L / 2 - u * L            # tip is toward -Y (forward)
        lift = 0.0
        if u > 0.84: lift = ((u - 0.84) / 0.16) ** 2 * 0.075
        if u < 0.06: lift = ((0.06 - u) / 0.06) ** 2 * 0.02
        w = W * (1.0 - 0.12 * math.sin(u * math.pi))   # sidecut
        if u > 0.97: w *= 0.75
        ring = [bm.verts.new((x + sx * w / 2, y, lift + sz)) for sx, sz in ((-1, 0), (1, 0), (1, T), (-1, T))]
        if prev:
            for k in range(4):
                bm.faces.new((prev[k], prev[(k + 1) % 4], ring[(k + 1) % 4], ring[k]))
        else:
            bm.faces.new(ring[::-1])
        prev = ring
    bm.faces.new(prev)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    ski = new_obj(f"Ski_{sfx}", bm)
    for k in ("skiTop", "skiTip", "skiBase"):
        ski.data.materials.append(M[k])
    for p in ski.data.polygons:
        p.use_smooth = False
        if p.normal.z < -0.5: p.material_index = 2
        elif p.center.y < yc - L / 2 + 0.30 or p.center.y > yc + L / 2 - 0.06: p.material_index = 1
        else: p.material_index = 0
    vg = ski.vertex_groups.new(name=foot)
    vg.add(list(range(len(ski.data.vertices))), 1.0, "REPLACE")
    gear.append(ski)

    # pole: grip in the mitten, shaft angled down, back and out, basket near the tip
    hand = f"hand_{sfx}"
    grip = Vector((0.462 * s, -0.035, 0.935))
    d = Vector((0.20 * s, 0.30, -0.93)).normalized()
    tip = grip + d * 1.0
    gear.append(finish(cyl(f"Grip_{sfx}", grip - d * 0.07, grip + d * 0.08, 0.017), "grip", hand, True))
    gear.append(finish(cyl(f"Pole_{sfx}", grip, tip, 0.008), "pole", hand, True))
    bpos = grip + d * 0.90
    gear.append(finish(cyl(f"Basket_{sfx}", bpos - d * 0.006, bpos + d * 0.006, 0.045, 14), "grip", hand))

# apply object transforms on gear so joining keeps their positions
bpy.context.view_layer.update()
for o in gear:
    o.data.transform(o.matrix_world)
    o.matrix_world.identity()

with bpy.context.temp_override(active_object=body, selected_editable_objects=[body] + gear,
                               object=body, selected_objects=[body] + gear):
    bpy.ops.object.join()

# merge duplicate materials created by joining
body = bpy.data.objects["Skier"]
body.parent = rig
arm_mod = body.modifiers.new("Armature", "ARMATURE")
arm_mod.object = rig

print("verts", len(body.data.vertices), "tris", sum(len(p.vertices) - 2 for p in body.data.polygons))

# ---------------------------------------------------------------- export
os.makedirs(os.path.dirname(GLB), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=GLB, export_format="GLB", export_yup=True,
                          export_skins=True, export_animations=False,
                          export_apply=False, export_materials="EXPORT")
print("wrote", GLB, os.path.getsize(GLB), "bytes")

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "blender", "skier.blend"))

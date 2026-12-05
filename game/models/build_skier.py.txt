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
    "hem": mat("Hem", "#2A3B5C", 0.8),
    "binding": mat("Binding", "#A9AEB6", 0.3, 0.85),
    "sole": mat("Sole", "#141416", 0.8),
    "bootAccent": mat("BootAccent", "#B4442A", 0.4),
}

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

# ---------------------------------------------------------------- body: lofted cross-sections
# Each part is a tube of rounded cross-sections swept along the bones (a Catmull-Rom curve through the
# given centres and radii), so the silhouette has real shape: hips and seat, a deep chest, puffy jacket
# sleeves with cuffs, baggy pants that bend at the knee and flare over the boots.
segs = [(n, h, t) for n, h, t, _ in BONES]
def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
    return (p - (a + ab * t)).length

def body_weights(p, allowed=None):
    d = sorted(((seg_dist(p, h, t), n) for n, h, t in segs if allowed is None or n in allowed))
    side = "L" if p.x > 0.03 else ("R" if p.x < -0.03 else None)
    d = [x for x in d if not (side and x[1].endswith("_R" if side == "L" else "_L"))]
    top = d[:3]
    w = [(1.0 / max(dd, 0.004) ** POW, n) for dd, n in top]
    tot = sum(x for x, _ in w)
    return [(x / tot, n) for x, n in w if x / tot > 0.02], top[0][1]
POW = 3   # softer falloff than 4: smoother bends at knees and elbows

MAT_ORDER = list(M.keys())
MI = {k: i for i, k in enumerate(MAT_ORDER)}

def cr(p0, p1, p2, p3, t):   # Catmull-Rom, works on floats and Vectors
    t2, t3 = t * t, t * t * t
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)

def loft(name, centers, radii, mats, allowed, seg=22, steps=4, sq=2.0, front=Vector((0, -1, 0)),
         cap0=True, cap1=True, face_mat=None, rigid=None):
    """centers: Vectors; radii: (side, front-back) half-sizes; mats: material per interval."""
    n = len(centers)
    C = [Vector(c) for c in centers]
    R = [tuple(r) for r in radii]
    samples = []   # (centre, ru, rv, mat)
    for k in range(n - 1):
        for j in range(steps if k < n - 2 else steps + 1):
            t = j / steps
            i0, i1, i2, i3 = max(0, k - 1), k, k + 1, min(n - 1, k + 2)
            c = cr(C[i0], C[i1], C[i2], C[i3], t)
            ru = cr(R[i0][0], R[i1][0], R[i2][0], R[i3][0], t)
            rv = cr(R[i0][1], R[i1][1], R[i2][1], R[i3][1], t)
            samples.append((c, ru, rv, mats[k]))
    bm = bmesh.new()
    rings = []
    for i, (c, ru, rv, m) in enumerate(samples):
        a, b = samples[max(0, i - 1)][0], samples[min(len(samples) - 1, i + 1)][0]
        T = (b - a).normalized()
        V = (front - T * front.dot(T)).normalized()
        U = T.cross(V).normalized()
        ring = []
        for q in range(seg):
            ang = 2 * math.pi * q / seg
            co, si = math.cos(ang), math.sin(ang)
            x = math.copysign(abs(co) ** (2 / sq), co); y = math.copysign(abs(si) ** (2 / sq), si)
            ring.append(bm.verts.new(c + U * (ru * x) + V * (rv * y)))
        rings.append((ring, m))
    for i in range(len(rings) - 1):
        r0, m = rings[i]; r1, _ = rings[i + 1]
        for q in range(seg):
            f = bm.faces.new((r0[q], r0[(q + 1) % seg], r1[(q + 1) % seg], r1[q]))
            f.material_index = MI[m]
    for cap, idx in ((cap0, 0), (cap1, -1)):
        if not cap: continue
        r, m = rings[idx]
        ctr = bm.verts.new(samples[idx][0])
        for q in range(seg):
            f = bm.faces.new((r[q], r[(q + 1) % seg], ctr) if idx == -1 else (r[(q + 1) % seg], r[q], ctr))
            f.material_index = MI[m]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if face_mat:
        for f in bm.faces:
            k = face_mat(f.calc_center_median(), MAT_ORDER[f.material_index])
            if k: f.material_index = MI[k]
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); scene.collection.objects.link(o)
    for m in M.values(): o.data.materials.append(m)
    for p in o.data.polygons: p.use_smooth = True
    if rigid:
        vg = o.vertex_groups.new(name=rigid); vg.add(list(range(len(me.vertices))), 1.0, "REPLACE")
    else:
        groups = {}
        for v in me.vertices:
            al = allowed if v.co.z < 0.95 else [n for n in allowed if not n.startswith("thigh")]   # only the hem follows the legs
            for w, bn in body_weights(v.co, al)[0]:
                if bn not in groups: groups[bn] = o.vertex_groups.new(name=bn)
                groups[bn].add([v.index], w, "REPLACE")
    return o

def stripes(c, cur):   # the chest bands run round the torso and across the upper sleeves
    if cur != "jacket": return None
    if 1.235 < c.z < 1.30: return "stripeA"
    if 1.30 <= c.z < 1.345: return "stripeB"
    return None

parts = []
# jacket torso: hem flare, waist, a deep chest, square-ish shoulders (superellipse sections)
TOR = [(0.855, 0.182, 0.138, 0.006), (0.905, 0.178, 0.134, 0.006), (0.99, 0.170, 0.128, 0.002),
       (1.09, 0.168, 0.127, -0.004), (1.20, 0.186, 0.137, -0.010), (1.30, 0.202, 0.142, -0.012),
       (1.37, 0.204, 0.134, -0.006), (1.425, 0.192, 0.118, 0.004), (1.462, 0.140, 0.098, 0.008), (1.485, 0.08, 0.07, 0.008)]
body = loft("Skier", [Vector((0, y, z)) for z, _, _, y in TOR], [(w, d) for _, w, d, _ in TOR],
            ["hem"] + ["jacket"] * (len(TOR) - 2), ["hips", "spine", "chest", "clavicle_L", "clavicle_R", "thigh_L", "thigh_R"],
            seg=28, sq=2.25, face_mat=stripes)
# pelvis (pants) under the hem
parts.append(loft("Pelvis", [Vector((0, 0.006, z)) for z in (0.76, 0.84, 0.93)], [(0.150, 0.114), (0.160, 0.121), (0.150, 0.114)],
                  ["pants", "pants"], ["hips", "thigh_L", "thigh_R"], seg=24, sq=2.3))
for s, sfx in ((1, "L"), (-1, "R")):
    hip, knee, ank = jp("hip", s), jp("knee", s), jp("ankle", s)
    th, sh = knee - hip, ank - knee
    # baggy pants: full at the seat, easing to the knee (a touch of kneecap), roomy shin, flared hem over the boot
    parts.append(loft(f"Leg_{sfx}",
        [hip + Vector((s * -0.012, 0.004, -0.03)), hip + th * 0.25, hip + th * 0.62, knee - th * 0.08 + Vector((0, -0.006, 0)),
         knee + Vector((0, -0.008, 0)), knee + sh * 0.3, knee + sh * 0.62, Vector((ank.x, ank.y - 0.004, 0.30)), Vector((ank.x, ank.y - 0.006, 0.215))],
        [(0.090, 0.094), (0.094, 0.098), (0.087, 0.091), (0.079, 0.086), (0.078, 0.087), (0.077, 0.083), (0.082, 0.088), (0.093, 0.100), (0.099, 0.106)],
        ["pants"] * 8, ["hips", f"thigh_{sfx}", f"shin_{sfx}"], seg=20, cap1=False))
    sho, elb, wri, tip = jp("shoulder", s), jp("elbow", s), jp("wrist", s), jp("handTip", s)
    ua, fa = elb - sho, wri - elb
    # puffy shell sleeve: deltoid, biceps, elbow, forearm, a gathered cuff
    parts.append(loft(f"Arm_{sfx}",
        [sho - ua * 0.18 + Vector((-s * 0.02, 0, 0.01)), sho + ua * 0.05, sho + ua * 0.4, sho + ua * 0.78, elb, elb + fa * 0.45, wri - fa * 0.16, wri - fa * 0.02],
        [(0.068, 0.068), (0.076, 0.075), (0.074, 0.072), (0.069, 0.067), (0.065, 0.064), (0.062, 0.061), (0.066, 0.065), (0.061, 0.060)],
        ["jacket"] * 6 + ["hem"], [f"clavicle_{sfx}", f"upperarm_{sfx}", f"forearm_{sfx}"], seg=18,
        face_mat=lambda c, cur, sho=sho, ua=ua: stripes(sho + ua * max(-0.3, min(1.0, (c - sho).dot(ua) / ua.length_squared)), cur)))
    # mitten (thin across the palm, wide front to back) and thumb, rigid in the hand
    d = tip - wri
    parts.append(loft(f"Mitten_{sfx}", [wri - d * 0.15, wri + d * 0.25, wri + d * 0.7, tip + d * 0.12, tip + d * 0.3],
        [(0.036, 0.040), (0.040, 0.050), (0.038, 0.050), (0.032, 0.044), (0.018, 0.024)], ["gloves"] * 4, None, seg=16, rigid=f"hand_{sfx}"))
    tb = wri + d * 0.3 + Vector((-s * 0.012, -0.028, 0))
    parts.append(loft(f"Thumb_{sfx}", [tb, tb + d * 0.35 + Vector((0, -0.03, 0)), tb + d * 0.55 + Vector((0, -0.045, -0.01))],
        [(0.018, 0.018), (0.017, 0.017), (0.012, 0.012)], ["gloves"] * 2, None, seg=10, rigid=f"hand_{sfx}"))
# neck gaiter and head (a balaclava under the helmet and goggles)
parts.append(loft("Neck", [Vector((0, 0.005, z)) for z in (1.43, 1.50, 1.565)], [(0.064, 0.066), (0.062, 0.064), (0.070, 0.074)],
                  ["gaiter", "gaiter"], ["chest", "neck", "head"], seg=18, cap0=False, cap1=False))
HEAD = [(1.50, 0.058, 0.064, -0.004), (1.55, 0.084, 0.098, -0.006), (1.615, 0.092, 0.106, -0.002), (1.675, 0.088, 0.100, 0.004),
        (1.715, 0.064, 0.074, 0.006), (1.735, 0.03, 0.035, 0.006)]
parts.append(loft("Head", [Vector((0, y, z)) for z, _, _, y in HEAD], [(w, dd) for _, w, dd, _ in HEAD], ["gaiter"] * 5, None, seg=22, rigid="head"))

# ---------------------------------------------------------------- rigid gear
def new_obj(name, bm):
    m = bpy.data.meshes.new(name)
    bm.to_mesh(m); bm.free()
    o = bpy.data.objects.new(name, m)
    scene.collection.objects.link(o)
    return o

def finish(o, matkey, bone, smooth=False):
    if matkey is None: return o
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

gear = [o for o in parts]

# front zip: a thin dark strip just proud of the jacket front, skinned like the torso
bm = bmesh.new(); prev = None
for z, w, d, y in TOR[1:8]:
    fy = y - d - 0.004
    row = (bm.verts.new((-0.006, fy, z)), bm.verts.new((0.006, fy, z)))
    if prev: bm.faces.new((prev[0], prev[1], row[1], row[0]))
    prev = row
zo = new_obj("Zip", bm); zo.data.materials.append(M["frame"])
zg = {}
for v in zo.data.vertices:
    for w, bn in body_weights(v.co, ["hips", "spine", "chest"])[0]:
        if bn not in zg: zg[bn] = zo.vertex_groups.new(name=bn)
        zg[bn].add([v.index], w, "REPLACE")
gear.append(zo)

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
    # boot: a lofted shell (narrow toe, tall instep, heel), a forward-leaning cuff, buckles, a power strap,
    # a thick sole; then a toe piece and heel piece on a plate
    SH = [(-0.188, 0.036, 0.068), (-0.165, 0.050, 0.098), (-0.11, 0.057, 0.128), (-0.03, 0.060, 0.150), (0.06, 0.059, 0.152), (0.10, 0.054, 0.140), (0.12, 0.044, 0.118)]
    gear.append(finish(loft(f"BootShell_{sfx}", [Vector((x, y, 0.036 + top / 2 - 0.018)) for y, _, top in SH],
        [(w, top / 2 - 0.004) for _, w, top in SH], ["boot"] * (len(SH) - 1), None, seg=16, sq=3.0, front=Vector((0, 0, 1)), rigid=foot), None, None))
    gear.append(finish(loft(f"BootCuff_{sfx}", [Vector((x, 0.024, 0.10)), Vector((x, 0.010, 0.22)), Vector((x, -0.004, 0.32))],
        [(0.060, 0.080), (0.057, 0.071), (0.053, 0.062)], ["boot", "boot"], [f"shin_{sfx}", foot], seg=16, sq=2.6), None, None))
    gear.append(finish(box(f"Sole_{sfx}", (0.118, 0.318, 0.022), (x, -0.034, 0.031), 0.006), "sole", foot))
    # (the pants cover the cuff, so only the two instep buckles show; a red heel stripe on the shell)
    for i, (yy, z) in enumerate(((-0.14, 0.118), (-0.085, 0.142))):
        gear.append(finish(box(f"Buckle_{sfx}{i}", (0.124, 0.022, 0.012), (x, yy, z)), "buckle", foot))
    gear.append(finish(box(f"HeelStripe_{sfx}", (0.112, 0.012, 0.05), (x, 0.118, 0.095)), "bootAccent", foot))
    gear.append(finish(box(f"BindPlate_{sfx}", (0.07, 0.42, 0.012), (x, -0.025, 0.022)), "binding", foot))
    gear.append(finish(box(f"BindToe_{sfx}", (0.078, 0.07, 0.045), (x, -0.215, 0.048), 0.008), "boot", foot))
    gear.append(finish(box(f"BindHeel_{sfx}", (0.082, 0.11, 0.07), (x, 0.155, 0.06), 0.01), "binding", foot))
    gear.append(finish(box(f"BindHeelTop_{sfx}", (0.084, 0.06, 0.02), (x, 0.13, 0.098), 0.006), "boot", foot))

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

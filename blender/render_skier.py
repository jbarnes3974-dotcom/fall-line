"""Renders preview shots of the skier: rest pose from 3 angles + a skiing stance."""
import bpy, math, os, sys
from mathutils import Vector, Euler

HERE = os.path.dirname(os.path.abspath(__file__))
OUTDIR = os.path.join(HERE, "..", "renders")
bpy.ops.wm.open_mainfile(filepath=os.path.join(HERE, "skier.blend"))
scene = bpy.context.scene
rig = bpy.data.objects["SkierRig"]

scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = int(os.environ.get("SAMPLES", 40))
scene.cycles.use_denoising = True
scene.render.resolution_x = 900
scene.render.resolution_y = 1100
scene.render.film_transparent = False
scene.view_settings.view_transform = "AgX"

world = bpy.data.worlds.new("W"); scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.62, 0.74, 0.90, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.7

bpy.ops.mesh.primitive_plane_add(size=30)
snow = bpy.data.materials.new("Snow"); snow.use_nodes = True
snow.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.85, 0.88, 0.93, 1)
snow.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.8
bpy.context.object.data.materials.append(snow)

sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
sun.data.energy = 4.0; sun.data.color = (1.0, 0.9, 0.78); sun.data.angle = math.radians(3)
sun.rotation_euler = Euler((math.radians(50), 0, math.radians(-35)))
scene.collection.objects.link(sun)

cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
scene.collection.objects.link(cam); scene.camera = cam
cam.data.lens = 70

def shoot(name, yaw_deg, height=1.0, dist=4.6, target=(0, -0.05, 0.85)):
    a = math.radians(yaw_deg)
    t = Vector(target)
    cam.location = t + Vector((math.sin(a) * dist, -math.cos(a) * dist, height - t.z + 0.35))
    cam.rotation_euler = (t - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = os.path.join(OUTDIR, name + ".png")
    bpy.ops.render.render(write_still=True)

def pose(rots):
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"; pb.rotation_euler = (0, 0, 0); pb.location = (0, 0, 0)
    for n, e in rots.items():
        rig.pose.bones[n].rotation_euler = [math.radians(v) for v in e]

which = sys.argv[-1] if len(sys.argv) > 1 else "all"
if which in ("all", "rest"):
    pose({})
    shoot("rest_front34", 30)
    shoot("rest_side", 90)
    shoot("rest_back", 200)

# athletic stance: ankles and knees flexed, hips back, hands forward, poles trailing
STANCE = {
    "hips": (-8, 0, 0), "spine": (14, 0, 0), "chest": (8, 0, 0), "neck": (-12, 0, 0), "head": (-8, 0, 0),
    "thigh_L": (-48, 0, 3), "shin_L": (66, 0, 0), "foot_L": (-26, 0, -3),
    "thigh_R": (-48, 0, -3), "shin_R": (66, 0, 0), "foot_R": (-26, 0, 3),
    "upperarm_L": (-42, 0, -18), "forearm_L": (-42, 0, 6), "hand_L": (10, 0, 0),
    "upperarm_R": (-42, 0, 18), "forearm_R": (-42, 0, -6), "hand_R": (10, 0, 0),
}
if which in ("all", "stance"):
    pose(STANCE)
    rig.location.z = -0.115
    shoot("stance_front34", 35, target=(0, -0.05, 0.75))
    shoot("stance_side", 90, target=(0, -0.05, 0.75))

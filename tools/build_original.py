#!/usr/bin/env python3
"""Build Kestrel Ridge: a made-up ski resort laid out on real, undeveloped Colorado terrain.

The ground is real (USGS 3DEP elevation via the AWS Terrain Tiles: public domain, free to use in a paid
game). Everything else is designed here: the lifts, the trails, the forest, the village. No OpenStreetMap
or other share-alike data goes in, so the result is ours to ship anywhere.

Writes game/data/<id>.json and <id>-rasters.json in the same format as tools/build_cb.py, so the game
draws it with the same code as the real resorts.

Trails are routed with A* over the 8 m height grid: each one runs between a start and an end (lift
terminals or points on the hill) and pays for every metre steeper than its difficulty allows, so a
green finds a long traverse and a black takes the fall line. The rating printed for each trail comes
from the steepest stretch it actually ended up on.

usage: python3 tools/build_original.py [tile cache dir]
"""
import base64, heapq, json, math, os, sys, urllib.request, zlib
import numpy as np
from PIL import Image

ID, NAME = 'kestrel', 'Kestrel Ridge'
LAT0, LON0 = 39.4436, -105.6926          # the middle of the site (Park County, Colorado; no ski area there)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'game', 'data')
CACHE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '.tiles')
CELL, BACK_CELL = 8.0, 60.0
X0, X1, Z0, Z1 = -2600.0, 2200.0, -2100.0, 1500.0   # the skiable area (x east, z south, metres from the site centre)
MX, MZ = 111320.0 * math.cos(math.radians(LAT0)), 110540.0
rng = np.random.default_rng(7)

# ------------------------------------------------------------------ the design
# lifts: bottom and top terminals (x, z)
LIFTS = [
    {'name': 'Kestrel Gondola', 'kind': 'gondola', 'seats': 8, 'bot': (-520, -1540), 'top': (-260, 1040)},
    {'name': 'Westside Express', 'kind': 'chair_lift', 'seats': 6, 'bot': (-1640, -1380), 'top': (-1560, 640)},
    {'name': 'Eastern Express', 'kind': 'chair_lift', 'seats': 4, 'bot': (980, -1160), 'top': (1180, 880)},
    {'name': 'Pika Lift', 'kind': 'chair_lift', 'seats': 2, 'bot': (-760, -1590), 'top': (-1000, -1290)},
]
LB = {l['name']: l for l in LIFTS}
BASE = (-560, -1620)     # the village square
def top(n, dx=0, dz=0): t = LB[n]['top']; return (t[0] + dx, t[1] + dz)
def bot(n, dx=0, dz=0): b = LB[n]['bot']; return (b[0] + dx, b[1] + dz)

# trails: name, kind (green / blue / black / double), start, end, optional via points
# groomed: a groomed trail (default for green and blue); bumps: mogul amount; glade: thinned trees, not cut
TRAILS = [
    # from the top of the gondola
    {'name': 'Long Traverse', 'kind': 'green', 'a': top('Kestrel Gondola', 60, -40), 'b': BASE},
    {'name': 'Kestrel', 'kind': 'blue', 'a': top('Kestrel Gondola', 0, -50), 'b': bot('Kestrel Gondola', 30, -40)},
    {'name': 'Windfall', 'kind': 'blue', 'a': top('Kestrel Gondola', -60, -40), 'b': bot('Westside Express', 40, -30), 'via': [(-900, -300)]},
    {'name': 'Ptarmigan', 'kind': 'blue', 'a': top('Kestrel Gondola', 80, -30), 'b': bot('Eastern Express', -40, -30), 'via': [(500, 0)], 'park': True},
    {'name': 'Hawk Chute', 'kind': 'black', 'a': top('Kestrel Gondola', -90, -170), 'b': bot('Kestrel Gondola', -50, -20), 'bumps': 0.7},
    {'name': 'Stoop', 'kind': 'double', 'a': top('Kestrel Gondola', 70, -190), 'b': bot('Kestrel Gondola', 60, -10), 'bumps': 0.9},
    {'name': 'Talon Glades', 'kind': 'black', 'a': top('Kestrel Gondola', 120, -20), 'b': bot('Eastern Express', -80, -10), 'glade': True},
    # from the top of the Westside Express
    {'name': 'Sundown', 'kind': 'green', 'a': top('Westside Express', 40, -40), 'b': bot('Westside Express', 50, -20)},
    {'name': 'Larkspur', 'kind': 'blue', 'a': top('Westside Express', -30, -40), 'b': bot('Westside Express', -40, -30)},
    {'name': 'Rimrock', 'kind': 'black', 'a': top('Westside Express', 90, -20), 'b': bot('Westside Express', 80, 0), 'bumps': 0.6},
    {'name': 'Cutover', 'kind': 'blue', 'a': top('Westside Express', 0, -80), 'b': bot('Kestrel Gondola', -40, -30), 'via': [(-1150, -800)]},
    {'name': 'Bristlecone Trees', 'kind': 'black', 'a': top('Westside Express', -80, -30), 'b': bot('Westside Express', -70, -10), 'glade': True},
    # from the top of the Eastern Express
    {'name': 'Aspen Flats', 'kind': 'green', 'a': top('Eastern Express', -40, -40), 'b': bot('Eastern Express', -50, -20)},
    {'name': 'Updraft', 'kind': 'blue', 'a': top('Eastern Express', 30, -40), 'b': bot('Eastern Express', 40, -30)},
    {'name': 'Falcon', 'kind': 'black', 'a': top('Eastern Express', 0, -60), 'b': bot('Eastern Express', 20, -10), 'bumps': 0.6},
    {'name': 'Scree Couloir', 'kind': 'double', 'a': top('Eastern Express', 70, -30), 'b': bot('Eastern Express', 60, -10)},
    {'name': 'Homeward', 'kind': 'green', 'a': bot('Eastern Express', -60, 0), 'b': BASE},
    # around the village
    {'name': 'Bunny Hop', 'kind': 'green', 'a': top('Pika Lift', 30, -20), 'b': bot('Pika Lift', 20, -30)},
    {'name': 'First Tracks', 'kind': 'green', 'a': top('Pika Lift', -20, -30), 'b': BASE},
]
# how steep each kind may get before it pays for it (degrees), and how wide it's cut (m)
KIND = {'green': (13, 40, 1), 'blue': (21, 36, 2), 'black': (30, 28, 3), 'double': (42, 22, 4)}

# ------------------------------------------------------------------ terrain
def tile(z, x, y):
    os.makedirs(CACHE, exist_ok=True)
    p = os.path.join(CACHE, f'{z}_{x}_{y}.png')
    if not os.path.exists(p):
        with urllib.request.urlopen(f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', timeout=60) as r: open(p, 'wb').write(r.read())
    a = np.asarray(Image.open(p).convert('RGB'), dtype=np.float64)
    return a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768

def sample_grid(z, xs, zs):
    LAT, LON = np.meshgrid(LAT0 - zs / MZ, LON0 + xs / MX, indexing='ij')
    n = 256 * 2 ** z
    px = (LON + 180) / 360 * n
    py = (1 - np.log(np.tan(np.radians(LAT)) + 1 / np.cos(np.radians(LAT))) / np.pi) / 2 * n
    tx0, tx1, ty0, ty1 = int(px.min() // 256), int(px.max() // 256), int(py.min() // 256), int(py.max() // 256)
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256))
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = tile(z, tx, ty)
    fx, fy = px - tx0 * 256 - 0.5, py - ty0 * 256 - 0.5
    ix, iy = np.clip(np.floor(fx).astype(int), 0, mosaic.shape[1] - 2), np.clip(np.floor(fy).astype(int), 0, mosaic.shape[0] - 2)
    ax, ay = fx - ix, fy - iy
    return mosaic[iy, ix] * (1 - ax) * (1 - ay) + mosaic[iy, ix + 1] * ax * (1 - ay) + mosaic[iy + 1, ix] * (1 - ax) * ay + mosaic[iy + 1, ix + 1] * ax * ay

def blur(a, r):   # mean over a (2r+1)^2 square
    p = np.pad(a.astype(np.float64), r, mode='edge'); c = p.cumsum(0).cumsum(1); c = np.pad(c, ((1, 0), (1, 0)))
    k = 2 * r + 1
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)

xs, zs = np.arange(X0, X1 + 1, CELL), np.arange(Z0, Z1 + 1, CELL)
nx, nz = len(xs), len(zs)
H = sample_grid(14, xs, zs)
H = (blur(H, 1) * 2 + H) / 3                       # take the stair-steps out of the upsampled tiles
GX, GZ = np.meshgrid(xs, zs)
print(f'detail {nx}x{nz}, elevation {H.min():.0f}-{H.max():.0f} m')
BH = 13000.0
bxs = np.arange(-BH, BH + 1, BACK_CELL)
B = sample_grid(11, bxs, bxs)

def hat(x, z):
    fx, fz = np.clip((x - X0) / CELL, 0, nx - 1.001), np.clip((z - Z0) / CELL, 0, nz - 1.001)
    i, j = int(fx), int(fz); u, v = fx - i, fz - j
    return (H[j, i] * (1 - u) + H[j, i + 1] * u) * (1 - v) + (H[j + 1, i] * (1 - u) + H[j + 1, i + 1] * u) * v

# the village bench: flatten a pad around the square and under the bottom terminals, as a real base area is graded
def flatten(cx, cz, r, feather):
    d = np.hypot(GX - cx, GZ - cz)
    w = np.clip((r + feather - d) / feather, 0, 1); w = w * w * (3 - 2 * w)
    m = d < r + feather
    target = np.median(H[d < r])
    H[m] = H[m] * (1 - w[m]) + target * w[m]
flatten(*BASE, 70, 90)
for l in LIFTS: flatten(*l['bot'], 14, 22); flatten(*l['top'], 12, 20)

# ------------------------------------------------------------------ trail routing
def noise(shape, scale, seed):
    r = np.random.default_rng(seed); out = np.zeros(shape)
    for k, amp in ((1, 1.0), (2, 0.5), (4, 0.25)):
        n = max(2, int(shape[1] * CELL / (scale / k))); m = max(2, int(shape[0] * CELL / (scale / k)))
        g = Image.fromarray((r.random((m + 1, n + 1)) * 255).astype(np.uint8)).resize((shape[1], shape[0]), Image.BICUBIC)
        out += (np.asarray(g, np.float64) / 255 - 0.5) * amp
    return out / 1.75 + 0.5
wig = 0.7 + 0.6 * noise((nz, nx), 260, 11)            # a little unevenness in what's easy to cut, so trails wander
Hs = blur(H, 2)
gzs, gxs = np.gradient(Hs, CELL)
grad = np.hypot(gxs, gzs)
used = np.zeros((nz, nx), np.float32)
N8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]

def cell_of(p): return (int(round((p[1] - Z0) / CELL)), int(round((p[0] - X0) / CELL)))
def route(a, b, kind):
    tdeg, _, _ = KIND[kind]; t = math.tan(math.radians(tdeg))
    (sj, si), (gj, gi) = cell_of(a), cell_of(b)
    pad = 150 if kind == 'green' else 90
    j0, j1, i0, i1 = max(0, min(sj, gj) - pad), min(nz - 1, max(sj, gj) + pad), max(0, min(si, gi) - pad), min(nx - 1, max(si, gi) + pad)
    goal_r = 3
    best = {(sj, si): 0.0}; prev = {}
    pq = [(0.0, 0.0, sj, si)]
    while pq:
        f, g, j, i = heapq.heappop(pq)
        if g > best.get((j, i), 1e18): continue
        if abs(j - gj) <= goal_r and abs(i - gi) <= goal_r:
            path = [(j, i)]
            while path[-1] in prev: path.append(prev[path[-1]])
            return [(xs[i_], zs[j_]) for j_, i_ in reversed(path)]
        h0 = Hs[j, i]
        for dj, di in N8:
            jj, ii = j + dj, i + di
            if jj < j0 or jj > j1 or ii < i0 or ii > i1: continue
            L = CELL * (1.4142 if dj and di else 1.0)
            s = (h0 - Hs[jj, ii]) / L                       # + downhill
            if s < -0.10: continue                          # no real climbing (a catwalk can grade through a dip)
            c = L * wig[jj, ii]
            if kind in ('black', 'double'): c += L * (0.9 if kind == 'black' else 1.6) * max(0.0, 0.62 - s) / 0.62   # experts' runs seek the steep
            if s < -0.02: c += L * 30 * (-0.02 - s)
            if s < 0.03: c += L * 2.5 * (0.03 - s) / 0.07   # flat catwalks are slow: avoid when there's a choice
            if s > t: c += L * (25 if kind == 'green' else 8) * ((s - t) / 0.08) ** 2
            cross = math.sqrt(max(0.0, grad[jj, ii] ** 2 - s * s))
            if kind in ('green', 'blue') and cross > 0.35: c += L * 3 * (cross - 0.35)   # steep side-hill
            near_goal = abs(jj - gj) + abs(ii - gi) < 25
            if not near_goal: c += L * 0.9 * used[jj, ii]
            ng = g + c
            if ng < best.get((jj, ii), 1e18):
                best[(jj, ii)] = ng; prev[(jj, ii)] = (j, i)
                heapq.heappush(pq, (ng + math.hypot(jj - gj, ii - gi) * CELL, ng, jj, ii))
    raise RuntimeError(f'no route {a} -> {b}')

def smooth(path, it=2):
    p = [np.array(q, float) for q in path]
    for _ in range(it):
        q = [p[0]]
        for a_, b_ in zip(p[:-1], p[1:]): q += [a_ * 0.75 + b_ * 0.25, a_ * 0.25 + b_ * 0.75]
        q.append(p[-1]); p = q
    out = [p[0]]
    for q in p[1:]:
        if np.hypot(*(q - out[-1])) >= 10: out.append(q)
    if np.hypot(*(p[-1] - out[-1])) > 1: out.append(p[-1])
    return [(float(x), float(z)) for x, z in out]

def steepest(path, span=50):
    d = [0.0]
    for (ax, az), (bx, bz) in zip(path[:-1], path[1:]): d.append(d[-1] + math.hypot(bx - ax, bz - az))
    hs = [hat(x, z) for x, z in path]; worst = 0
    k = 0
    for i in range(len(path)):
        while k < len(path) - 1 and d[k] - d[i] < span: k += 1
        if d[k] - d[i] > 10: worst = max(worst, math.degrees(math.atan((hs[i] - hs[k]) / (d[k] - d[i]))))
    return worst, d[-1]

def mark_used(path, r=40):
    for x, z in path[::2]:
        j, i = cell_of((x, z)); rr = int(r / CELL)
        used[max(0, j - rr):j + rr + 1, max(0, i - rr):i + rr + 1] = 1

trail_paths = []
for T in TRAILS:
    pts = [T['a']] + T.get('via', []) + [T['b']]
    path = []
    try:
        for a_, b_ in zip(pts[:-1], pts[1:]):
            seg = route(a_, b_, T['kind'])
            path += seg if not path else seg[1:]
    except RuntimeError as e:
        print('  SKIPPED', T['name'], e); continue
    path = smooth(path)
    mark_used(path)
    worst, length = steepest(path)
    rated = 1 if worst < 19.5 else 2 if worst < 27 else 3 if worst < 33 else 4   # rated against this mountain, as resorts do
    want = KIND[T['kind']][2]
    print(f"  {T['name']:<18} {T['kind']:<6} {length:5.0f} m, drop {hat(*path[0]) - hat(*path[-1]):4.0f} m, steepest {worst:4.1f} deg -> rated {rated}{'' if rated == want else '  (designed ' + str(want) + ')'}")
    # the sign tells the truth: what the steepest pitch says, but a black stays black (bumps and trees make it harder),
    # and only a run with a real 33-degree pitch is a double
    final = max(rated, 3) if T['kind'] in ('black', 'double') else rated
    trail_paths.append((T, path, final))

# ------------------------------------------------------------------ rasters: trails
groom = np.zeros((nz, nx), np.float32); diff = np.zeros((nz, nx), np.uint8); bumps = np.zeros((nz, nx), np.float32)
glade_m = np.zeros((nz, nx), np.float32)
def paint(path, width, d, groomed, bump, glade):
    half = width / 2
    for (ax, az), (bx, bz) in zip(path[:-1], path[1:]):
        i0, i1 = max(0, int((min(ax, bx) - half - 12 - X0) / CELL)), min(nx, int((max(ax, bx) + half + 12 - X0) / CELL) + 2)
        j0, j1 = max(0, int((min(az, bz) - half - 12 - Z0) / CELL)), min(nz, int((max(az, bz) + half + 12 - Z0) / CELL) + 2)
        if i0 >= i1 or j0 >= j1: continue
        px, pz = GX[j0:j1, i0:i1], GZ[j0:j1, i0:i1]
        vx, vz = bx - ax, bz - az; L2 = max(vx * vx + vz * vz, 1e-6)
        t = np.clip(((px - ax) * vx + (pz - az) * vz) / L2, 0, 1)
        dist = np.hypot(px - (ax + t * vx), pz - (az + t * vz))
        on = dist < half + 2
        dsub = diff[j0:j1, i0:i1]; dsub[on & ((dsub == 0) | (dsub > d))] = d
        np.maximum(groom[j0:j1, i0:i1], np.clip((half + 4 - dist) / 8, 0, 1) * groomed, out=groom[j0:j1, i0:i1])
        if bump: np.maximum(bumps[j0:j1, i0:i1], np.clip((half + 2 - dist) / 6, 0, 1) * bump, out=bumps[j0:j1, i0:i1])
        if glade: np.maximum(glade_m[j0:j1, i0:i1], np.clip((half + 8 - dist) / 10, 0, 1), out=glade_m[j0:j1, i0:i1])

piste_out = []
for T, path, d in trail_paths:
    _, width, _ = KIND[T['kind']]
    if T.get('glade'): width = 70
    width *= 0.9 + 0.2 * rng.random()
    groomed = T.get('groomed', T['kind'] in ('green', 'blue') and not T.get('glade'))
    paint(path, width, d, 1.0 if groomed else 0.15, T.get('bumps', 0.0), T.get('glade', False))
    piste_out.append({'name': T['name'], 'd': d, 'area': False, 'groomed': bool(groomed), 'park': False, 'p': [[round(x, 1), round(z, 1)] for x, z in path]})

# ------------------------------------------------------------------ forest
def tree_cover(Hm, slope_deg, nse):
    tl = np.clip((3560 - Hm) / 180, 0, 1)                 # treeline at about 3,560 m
    cover = np.clip(nse * 1.7 - 0.25, 0, 1) * tl          # stands and natural meadows
    cover *= np.clip((44 - slope_deg) / 8, 0.2, 1)        # rock bands on the steepest ground
    return cover
slope_deg = np.degrees(np.arctan(grad))
dens = tree_cover(H, slope_deg, noise((nz, nx), 420, 3))
cut = (diff > 0) & (groom > 0.05) | (diff > 0) & (glade_m < 0.5)
dens = np.where(glade_m > 0.5, np.minimum(dens, 0.35), np.where(diff > 0, 0.0, dens))
for l in LIFTS:                                           # lift lines are cut 12 m each side of the cable
    (ax, az), (bx, bz) = l['bot'], l['top']
    vx, vz = bx - ax, bz - az; L2 = vx * vx + vz * vz
    t = np.clip(((GX - ax) * vx + (GZ - az) * vz) / L2, -0.02, 1.02)
    dist = np.hypot(GX - (ax + t * vx), GZ - (az + t * vz))
    dens[dist < 12] = 0
    dens[np.hypot(GX - ax, GZ - az) < 45] = 0; dens[np.hypot(GX - bx, GZ - bz) < 45] = 0
dens[np.hypot(GX - BASE[0], GZ - BASE[1]) < 260] *= 0.0
bsl = np.degrees(np.arctan(np.hypot(*np.gradient(B, BACK_CELL))))
bfor = np.round(tree_cover(B, bsl, noise(B.shape, 420 * BACK_CELL / CELL / 7.5, 5)) * 254).astype(np.uint8); bfor[bfor == 128] = 129

# ------------------------------------------------------------------ the terrain park: on Ptarmigan, the middle third
parks = []
for T, path, d in trail_paths:
    if not T.get('park'): continue
    n = len(path); seg = path[int(n * 0.35):int(n * 0.6)]
    left, right = [], []
    for k, (x, z) in enumerate(seg):
        a_, b_ = seg[max(0, k - 1)], seg[min(len(seg) - 1, k + 1)]
        dx, dz = b_[0] - a_[0], b_[1] - a_[1]; L = math.hypot(dx, dz) or 1
        left.append((x - dz / L * 24, z + dx / L * 24)); right.append((x + dz / L * 24, z - dx / L * 24))
    parks.append({'name': 'Ptarmigan Park', 'p': [[round(x, 1), round(z, 1)] for x, z in left + right[::-1]]})

# ------------------------------------------------------------------ lifts
lift_out = [{'name': l['name'], 'kind': l['kind'], 'p': [list(l['bot']), list(l['top'])], 'pylons': [], 'seats': l['seats']} for l in LIFTS]
for l in LIFTS:
    worst = max(math.degrees(math.atan2(hat(*l['top']) - hat(*l['bot']), math.dist(l['bot'], l['top']))), 0)
    print(f"  {l['name']:<18} {math.dist(l['bot'], l['top']):5.0f} m long, {hat(*l['top']) - hat(*l['bot']):4.0f} m vertical")

# ------------------------------------------------------------------ the village
# a base lodge across from the gondola, then chalets and condos stepped along the bench, facing the hill
def rect(cx, cz, w, d, a, h):
    c, s = math.cos(a), math.sin(a)
    pts = [(cx + u * c - v * s, cz + u * s + v * c) for u, v in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2))]
    return {'h': round(h, 1), 'p': [[round(x, 1), round(z, 1)] for x, z in pts], 'r': [round(cx, 1), round(cz, 1), round(w, 1), round(d, 1), round(a, 3)]}
def clear_for_building(cx, cz, r):
    j, i = cell_of((cx, cz)); rr = int(r / CELL) + 1
    if j - rr < 0 or i - rr < 0 or j + rr >= nz or i + rr >= nx: return False
    win = (slice(j - rr, j + rr + 1), slice(i - rr, i + rr + 1))
    if diff[win].any() or slope_deg[win].max() > 17: return False
    for l in LIFTS:
        (ax, az), (bx, bz) = l['bot'], l['top']; vx, vz = bx - ax, bz - az
        t = max(0, min(1, ((cx - ax) * vx + (cz - az) * vz) / (vx * vx + vz * vz)))
        if math.hypot(cx - (ax + t * vx), cz - (az + t * vz)) < r + 16: return False
    return True
build_out = []
ga = math.atan2(LIFTS[0]['top'][1] - LIFTS[0]['bot'][1], LIFTS[0]['top'][0] - LIFTS[0]['bot'][0])
along = ga + math.pi / 2                                  # buildings line up across the fall line
placed = []
def place(cx, cz, w, d, h, a=along):
    r = math.hypot(w, d) / 2
    if any(math.hypot(cx - px, cz - pz) < r + pr + 8 for px, pz, pr in placed): return False
    if not clear_for_building(cx, cz, r): return False
    placed.append((cx, cz, r)); build_out.append(rect(cx, cz, w, d, a, h)); return True
place(BASE[0] + 40, BASE[1] - 50, 46, 26, 13)          # the base lodge
for k in range(2000):
    ang = rng.random() * 2 * math.pi; rad = 70 + rng.random() * 260
    cx, cz = BASE[0] + math.cos(ang) * rad * 1.7, BASE[1] + math.sin(ang) * rad * 0.6
    big = rng.random() < 0.3
    w, d = (30 + rng.random() * 20, 16 + rng.random() * 6) if big else (12 + rng.random() * 8, 9 + rng.random() * 5)
    place(cx, cz, w, d, (10 + rng.random() * 6) if big else (6 + rng.random() * 3), along + (rng.random() - 0.5) * 0.25)
    if len(build_out) >= 34: break
# a warming hut at the top of the gondola
tg = LB['Kestrel Gondola']['top']
for dx, dz in ((50, 30), (-50, 30), (60, -10), (-60, -10)):
    if place(tg[0] + dx, tg[1] + dz, 22, 14, 7): break
print(len(build_out), 'buildings')

# ------------------------------------------------------------------ write
hmin = float(np.floor(H.min())); bmin = float(np.floor(B.min()))
hq = np.clip(np.round((H - hmin) * 10), 0, 65535).astype('<u2')
bq = np.clip(np.round((B - bmin) * 10), 0, 65535).astype('<u2')
pr = np.stack([np.round(groom * 255).astype(np.uint8), diff], axis=-1)
fr = np.round(np.clip(dens, 0, 1) * 255).astype(np.uint8)
bumps *= np.clip(1 - groom, 0, 1)
bu = np.round(np.clip(bumps, 0, 1) * 255).astype(np.uint8)
blobs = [hq.tobytes(), pr.tobytes(), fr.tobytes(), bq.tobytes(), bfor.tobytes(), bu.tobytes()]
offs, o = [], 0
for b in blobs: offs.append(o); o += len(b); o += (-o) % 4
raw = b''.join(b + b'\0' * ((-len(b)) % 4) for b in blobs)
os.makedirs(OUT, exist_ok=True)
json.dump({'size': len(raw), 'zlib': base64.b64encode(zlib.compress(raw, 9)).decode()}, open(os.path.join(OUT, ID + '-rasters.json'), 'w'))
meta = {'name': NAME, 'origin': [LAT0, LON0], 'detail': {'x0': X0, 'z0': Z0, 'nx': nx, 'nz': nz, 'cell': CELL, 'hmin': hmin},
        'back': {'x0': -BH, 'z0': -BH, 'nx': len(bxs), 'nz': len(bxs), 'cell': BACK_CELL, 'bmin': bmin},
        'offsets': {'height': offs[0], 'piste': offs[1], 'forest': offs[2], 'back': offs[3], 'backForest': offs[4], 'bumps': offs[5]},
        'pistes': piste_out, 'lifts': lift_out, 'buildings': build_out, 'parks': parks,
        'credits': 'Kestrel Ridge is a made-up resort. Elevation: USGS 3DEP (public domain) via AWS Terrain Tiles.'}
json.dump(meta, open(os.path.join(OUT, ID + '.json'), 'w'), separators=(',', ':'))
print('wrote', o, 'bytes of rasters,', len(piste_out), 'trails,', len(lift_out), 'lifts')

# a plan view to check the layout by eye (tools/.kestrel-plan.png)
if os.environ.get('PLAN'):
    shade = np.clip((gxs * 0.7 - gzs * 0.7 + 1) / np.sqrt(1 + gxs ** 2 + gzs ** 2), 0, 1.4) / 1.4
    rgb = np.stack([shade * 0.95, shade * 0.97, shade], -1)
    rgb = rgb * (1 - 0.55 * dens[..., None]) + np.array([0.1, 0.3, 0.15]) * 0.55 * dens[..., None]
    colors = {1: (0.2, 0.75, 0.3), 2: (0.2, 0.4, 0.95), 3: (0.05, 0.05, 0.05), 4: (0.6, 0.0, 0.6)}
    for dd, cval in colors.items(): rgb[diff == dd] = rgb[diff == dd] * 0.4 + np.array(cval) * 0.6
    im = Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
    from PIL import ImageDraw
    dr = ImageDraw.Draw(im)
    P = lambda x, z: ((x - X0) / CELL, (z - Z0) / CELL)
    for l in LIFTS: dr.line([P(*l['bot']), P(*l['top'])], fill=(220, 30, 30), width=2); dr.text(P(*l['top']), l['name'], fill=(150, 0, 0))
    for T, path, d in trail_paths: dr.text(P(*path[len(path) // 3]), T['name'], fill=(0, 0, 0))
    for b in build_out: dr.polygon([P(*q) for q in b['p']], fill=(120, 60, 40))
    for p in parks: dr.polygon([P(*q) for q in p['p']], outline=(255, 140, 0))
    im.save(os.environ['PLAN'])

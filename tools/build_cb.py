#!/usr/bin/env python3
"""Build the Crested Butte data the game loads (game/data/cb.json + game/data/cb-rasters.json).

Sources (both free and open):
  - Elevation: AWS Terrain Tiles ("terrarium" PNGs), mostly USGS 3DEP 1/3 arc-second (~10 m) in the US.
  - Trails, lifts, forest: OpenStreetMap (ODbL), fetched with the OSM API map call for the resort's box.

Output frame: metres, x = east, z = south (so -z is north), y = elevation above the lowest detail sample.
  the rasters (cb-rasters.json, zlib + base64) hold, in order:
    detail heights  uint16 (decimetres above hmin), nx*nz, cell DETAIL_CELL m
    piste raster    uint8 pairs (groomed amount 0-255, difficulty 0-5), same grid
    forest raster   uint8 (tree density 0-255), same grid
    backdrop        uint16 (decimetres above bmin), bnx*bnz, cell BACK_CELL m
    moguls          uint8 (bump amplitude 0-255), detail grid, last
    backdrop forest uint8 (tree fraction 0-254 from WorldCover, or OSM 255/0; 128 = unknown), bnx*bnz
usage: python3 tools/build_cb.py path/to/cb.osm [id] [name]   (id defaults to cb: writes data/<id>.json, <id>-rasters.json)
"""
import io, json, math, os, struct, sys, urllib.request
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image

OSM = sys.argv[1]
RID = sys.argv[2] if len(sys.argv) > 2 else 'cb'
RNAME = sys.argv[3] if len(sys.argv) > 3 else 'Crested Butte'
# optional clip box (minlon,minlat,maxlon,maxlat): trails and lifts outside it belong to a neighbouring resort
CLIP = [float(v) for v in sys.argv[4].split(',')] if len(sys.argv) > 4 else None
OUT = os.path.join(os.path.dirname(__file__), '..', 'game', 'data')
CACHE = os.path.join(os.path.dirname(OSM), 'tiles')
DETAIL_CELL, BACK_CELL = 8.0, 60.0
DIFF = {'novice': 1, 'easy': 1, 'intermediate': 2, 'advanced': 3, 'expert': 4, 'extreme': 5, 'freeride': 4}
WIDTH = {1: 34, 2: 38, 3: 30, 4: 24, 5: 18}   # typical cut-trail widths in metres (OSM lines carry no width)

# ------------------------------------------------------------------ OSM
root = ET.parse(OSM).getroot()
nodes = {n.get('id'): (float(n.get('lat')), float(n.get('lon')), {t.get('k'): t.get('v') for t in n.iter('tag')}) for n in root.iter('node')}
ways = []
for w in root.iter('way'):
    tags = {t.get('k'): t.get('v') for t in w.iter('tag')}
    refs = [nd.get('ref') for nd in w.findall('nd') if nd.get('ref') in nodes]
    if len(refs) >= 2: ways.append((tags, refs))

pistes = [(t, r) for t, r in ways if t.get('piste:type') in ('downhill', 'snow_park')]
parks = [(t, r) for t, r in ways if t.get('piste:type') == 'snow_park' and t.get('area') == 'yes' and r[0] == r[-1]]
lifts = [(t, r) for t, r in ways if t.get('aerialway') in ('chair_lift', 'gondola', 'mixed_lift')]
if CLIP:
    def _in(r): return all(CLIP[0] <= nodes[i][1] <= CLIP[2] and CLIP[1] <= nodes[i][0] <= CLIP[3] for i in r)
    pistes, parks, lifts = [w for w in pistes if _in(w[1])], [w for w in parks if _in(w[1])], [w for w in lifts if _in(w[1])]
def is_wood(t): return t.get('natural') == 'wood' or t.get('landuse') == 'forest'
# forest as lists of closed rings (tested even-odd, so a multipolygon's inner holes cut out by themselves):
# closed ways, plus multipolygon relations whose member ways are joined end to end into rings. Big
# forests (Aspen Mountain's, for one) are mapped only as relations.
forest = [[r] for t, r in ways if is_wood(t) and r[0] == r[-1]]
way_refs = {w.get('id'): [nd.get('ref') for nd in w.findall('nd') if nd.get('ref') in nodes] for w in root.iter('way')}
def join_rings(parts):
    parts = [list(p) for p in parts if len(p) >= 2]; rings = []
    while parts:
        cur = parts.pop()
        while cur[0] != cur[-1]:
            for k, q in enumerate(parts):
                if q[0] == cur[-1]: cur += q[1:]
                elif q[-1] == cur[-1]: cur += q[-2::-1]
                elif q[-1] == cur[0]: cur = q[:-1] + cur
                elif q[0] == cur[0]: cur = q[:0:-1] + cur
                else: continue
                parts.pop(k); break
            else: break      # open ring (members missing from the download): drop it
        if cur[0] == cur[-1] and len(cur) >= 4: rings.append(cur)
    return rings
for rel in root.iter('relation'):
    t = {x.get('k'): x.get('v') for x in rel.iter('tag')}
    if t.get('type') == 'multipolygon' and is_wood(t):
        rings = join_rings([way_refs.get(m.get('ref'), []) for m in rel.findall('member') if m.get('type') == 'way'])
        if rings: forest.append(rings)
print(len(forest), 'forest polygons,', sum(len(f) > 1 for f in forest), 'from multipolygons')

lat_all = [nodes[i][0] for t, r in pistes + lifts if t.get('piste:type') != 'snow_park' for i in r]
lon_all = [nodes[i][1] for t, r in pistes + lifts if t.get('piste:type') != 'snow_park' for i in r]
lat0, lon0 = (min(lat_all) + max(lat_all)) / 2, (min(lon_all) + max(lon_all)) / 2
MX, MZ = 111320.0 * math.cos(math.radians(lat0)), 110540.0
def local(lat, lon): return ((lon - lon0) * MX, -(lat - lat0) * MZ)
def geo(x, z): return (lat0 - z / MZ, lon0 + x / MX)

pts = np.array([local(nodes[i][0], nodes[i][1]) for t, r in pistes + lifts if t.get('piste:type') != 'snow_park' for i in r])
pad = 450.0
X0, Z0 = math.floor((pts[:, 0].min() - pad) / DETAIL_CELL) * DETAIL_CELL, math.floor((pts[:, 1].min() - pad) / DETAIL_CELL) * DETAIL_CELL
X1, Z1 = math.ceil((pts[:, 0].max() + pad) / DETAIL_CELL) * DETAIL_CELL, math.ceil((pts[:, 1].max() + pad) / DETAIL_CELL) * DETAIL_CELL
nx, nz = int((X1 - X0) / DETAIL_CELL) + 1, int((Z1 - Z0) / DETAIL_CELL) + 1
print(f'origin {lat0:.5f},{lon0:.5f}  detail {nx}x{nz} ({(X1-X0)/1000:.1f} x {(Z1-Z0)/1000:.1f} km)')

# ------------------------------------------------------------------ elevation tiles
def tile(z, x, y):
    os.makedirs(CACHE, exist_ok=True)
    p = os.path.join(CACHE, f'{z}_{x}_{y}.png')
    if not os.path.exists(p):
        url = f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
        with urllib.request.urlopen(url, timeout=60) as r: open(p, 'wb').write(r.read())
    a = np.asarray(Image.open(p).convert('RGB'), dtype=np.float64)
    return a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768

def merc(lat, lon, z):   # fractional global pixel coordinates at zoom z
    n = 256 * 2 ** z
    return (lon + 180) / 360 * n, (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n

def sample_grid(z, xs, zs):
    """bilinear elevation at every (x, z) of the local grid, from zoom-z tiles"""
    LAT, LON = np.meshgrid(lat0 - zs / MZ, lon0 + xs / MX)   # shape (len(xs), len(zs))
    LAT, LON = LAT.T, LON.T                                   # (nz, nx)
    n = 256 * 2 ** z
    px = (LON + 180) / 360 * n
    py = (1 - np.log(np.tan(np.radians(LAT)) + 1 / np.cos(np.radians(LAT))) / np.pi) / 2 * n
    tx0, tx1 = int(px.min() // 256), int(px.max() // 256)
    ty0, ty1 = int(py.min() // 256), int(py.max() // 256)
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256))
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = tile(z, tx, ty)
    print(f'  zoom {z}: {(tx1-tx0+1)*(ty1-ty0+1)} tiles')
    fx, fy = px - tx0 * 256 - 0.5, py - ty0 * 256 - 0.5   # pixel centres
    ix, iy = np.clip(np.floor(fx).astype(int), 0, mosaic.shape[1] - 2), np.clip(np.floor(fy).astype(int), 0, mosaic.shape[0] - 2)
    ax, ay = fx - ix, fy - iy
    return (mosaic[iy, ix] * (1 - ax) * (1 - ay) + mosaic[iy, ix + 1] * ax * (1 - ay) + mosaic[iy + 1, ix] * (1 - ax) * ay + mosaic[iy + 1, ix + 1] * ax * ay)

xs, zs = X0 + np.arange(nx) * DETAIL_CELL, Z0 + np.arange(nz) * DETAIL_CELL
H = sample_grid(14, xs, zs)
# a light 3x3 smoothing takes the stair-steps out of the upsampled tiles without moving any landform
Hp = np.pad(H, 1, mode='edge')
H = sum(Hp[1 + dy:1 + dy + nz, 1 + dx:1 + dx + nx] * w for dy, dx, w in [(-1, -1, 1), (-1, 0, 2), (-1, 1, 1), (0, -1, 2), (0, 0, 4), (0, 1, 2), (1, -1, 1), (1, 0, 2), (1, 1, 1)]) / 16
hmin = float(np.floor(H.min()))
print(f'  elevation {H.min():.0f}-{H.max():.0f} m')

# backdrop: 26 km square around the resort at ~60 m
BH = 13000.0
bxs = np.arange(-BH, BH + 1, BACK_CELL); bzs = np.arange(-BH, BH + 1, BACK_CELL)
B = sample_grid(11, bxs, bzs)
bmin = float(np.floor(B.min()))

# ------------------------------------------------------------------ piste raster
groom = np.zeros((nz, nx), np.float32); diff = np.zeros((nz, nx), np.uint8); bumps = np.zeros((nz, nx), np.float32)
GX, GZ = np.meshgrid(xs, zs)

def paint_line(path, width, d, groomed, bump=0.0):
    half = width / 2
    for (ax, az), (bx, bz) in zip(path[:-1], path[1:]):
        x0, x1 = min(ax, bx) - half - 8, max(ax, bx) + half + 8
        z0, z1 = min(az, bz) - half - 8, max(az, bz) + half + 8
        i0, i1 = max(0, int((x0 - X0) / DETAIL_CELL)), min(nx, int((x1 - X0) / DETAIL_CELL) + 2)
        j0, j1 = max(0, int((z0 - Z0) / DETAIL_CELL)), min(nz, int((z1 - Z0) / DETAIL_CELL) + 2)
        if i0 >= i1 or j0 >= j1: continue
        px, pz = GX[j0:j1, i0:i1], GZ[j0:j1, i0:i1]
        vx, vz = bx - ax, bz - az; L2 = max(vx * vx + vz * vz, 1e-6)
        t = np.clip(((px - ax) * vx + (pz - az) * vz) / L2, 0, 1)
        dist = np.hypot(px - (ax + t * vx), pz - (az + t * vz))
        amt = np.clip((half + 4 - dist) / 8, 0, 1) * groomed
        sub = groom[j0:j1, i0:i1]; dsub = diff[j0:j1, i0:i1]
        on = dist < half + 2
        dsub[on & ((dsub == 0) | (dsub > d))] = d          # where trails overlap, the easier one wins (it's what's groomed)
        np.maximum(sub, amt, out=sub)
        if bump:
            bs = bumps[j0:j1, i0:i1]; np.maximum(bs, np.clip((half + 2 - dist) / 6, 0, 1) * bump, out=bs)

def inside(poly, px, pz):
    res = np.zeros(px.shape, bool); n = len(poly)
    for k in range(n - 1):
        (ax, az), (bx, bz) = poly[k], poly[k + 1]
        c = ((az > pz) != (bz > pz)) & (px < (bx - ax) * (pz - az) / ((bz - az) + 1e-12) + ax)
        res ^= c
    return res

piste_out = []
for t, r in pistes:
    d = DIFF.get(t.get('piste:difficulty'), 2)
    path = [local(nodes[i][0], nodes[i][1]) for i in r]
    gt = t.get('piste:grooming')
    back = gt in ('backcountry', 'mogul', 'no') or d >= 4
    groomed = 0.15 if back else 1.0     # experts' terrain, mogul runs and hike-to are left ungroomed
    # moguls: where OSM says so, and on ungroomed steep terrain (skied-in snow on a black bumps up)
    bump = 1.0 if gt == 'mogul' else 0.0 if gt == 'classic' else 0.8 if d >= 4 else 0.45 if d == 3 else 0.0
    name = t.get('piste:name') or t.get('name') or ''
    if t.get('area') == 'yes' and r[0] == r[-1]:
        x0, x1 = min(p[0] for p in path), max(p[0] for p in path); z0, z1 = min(p[1] for p in path), max(p[1] for p in path)
        i0, i1 = max(0, int((x0 - X0) / DETAIL_CELL)), min(nx, int((x1 - X0) / DETAIL_CELL) + 2)
        j0, j1 = max(0, int((z0 - Z0) / DETAIL_CELL)), min(nz, int((z1 - Z0) / DETAIL_CELL) + 2)
        if i0 < i1 and j0 < j1:
            m = inside(path, GX[j0:j1, i0:i1], GZ[j0:j1, i0:i1])
            sub = groom[j0:j1, i0:i1]; sub[m] = np.maximum(sub[m], groomed)
            dsub = diff[j0:j1, i0:i1]; dsub[m & ((dsub == 0) | (dsub > d))] = d
            if bump: bs = bumps[j0:j1, i0:i1]; bs[m] = np.maximum(bs[m], bump)
    else:
        paint_line(path, WIDTH[d], d, groomed, bump)
    piste_out.append({'name': name, 'd': d, 'area': t.get('area') == 'yes', 'groomed': not back, 'park': t.get('piste:type') == 'snow_park',
                      'p': [[round(x, 1), round(z, 1)] for x, z in path]})

# ------------------------------------------------------------------ forest raster
from PIL import ImageDraw
def raster_rings(rings, gx0, gz0, cell, w, h):
    # even-odd fill of a set of rings onto a w x h grid whose sample (0,0) is at (gx0, gz0); PIL's polygon
    # fill is fast enough for forest relations with a hundred thousand nodes
    m = np.zeros((h, w), bool)
    for r in rings:
        im = Image.new('1', (w, h), 0)
        pts = [((x - gx0) / cell, (z - gz0) / cell) for x, z in (local(nodes[i][0], nodes[i][1]) for i in r)]
        ImageDraw.Draw(im).polygon(pts, fill=1)
        m ^= np.asarray(im, bool)
    return m
# ESA WorldCover 2021 (10 m land cover from Sentinel satellites): where the trees really are. OSM maps
# forest patchily (Aspen Mountain's flanks barely at all), so trees come from WorldCover, with OSM forest
# added on top. Read as windows of the public cloud-optimised GeoTIFFs; needs rasterio (pip install rasterio).
def wc_pieces(lat0_, lat1_, lon0_, lon1_):
    import rasterio
    from rasterio.windows import from_bounds
    os.environ.setdefault('CURL_CA_BUNDLE', '/etc/ssl/certs/ca-certificates.crt' if not os.path.exists('/root/.ccr/ca-bundle.crt') else '/root/.ccr/ca-bundle.crt')
    out = []
    for la in range(int(math.floor(lat0_ / 3) * 3), int(math.floor(lat1_ / 3) * 3) + 1, 3):
        for lo in range(int(math.floor(lon0_ / 3) * 3), int(math.floor(lon1_ / 3) * 3) + 1, 3):
            name = f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}"
            url = f'/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{name}_Map.tif'
            with rasterio.open(url) as ds:
                w = from_bounds(max(lon0_, lo), max(lat0_, la), min(lon1_, lo + 3), min(lat1_, la + 3), ds.transform).round_offsets().round_lengths()
                out.append((ds.read(1, window=w), ds.window_transform(w)))
    return out
def wc_sample(pieces, LAT, LON):
    res = np.zeros(LAT.shape, np.uint8)
    for a, tr in pieces:
        col = np.floor((LON - tr.c) / tr.a).astype(int); row = np.floor((LAT - tr.f) / tr.e).astype(int)
        ok = (col >= 0) & (col < a.shape[1]) & (row >= 0) & (row < a.shape[0])
        res[ok] = a[row[ok], col[ok]]
    return res
def box(a, r):   # mean over a (2r+1)^2 square
    p = np.pad(a.astype(np.float32), r, mode='edge'); c = p.cumsum(0).cumsum(1); c = np.pad(c, ((1, 0), (1, 0)))
    k = 2 * r + 1
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)
bl0, bo0 = geo(-BH - 200, BH + 200); bl1, bo1 = geo(BH + 200, -BH - 200)   # (lat, lon) of the backdrop corners
try:
    WC = wc_pieces(min(bl0, bl1), max(bl0, bl1), min(bo0, bo1), max(bo0, bo1))
except Exception as e:
    print('  WorldCover unavailable, OSM forest only:', e); WC = None
dens = np.zeros((nz, nx), np.float32)
if WC:
    LATd, LONd = lat0 - GZ / MZ, lon0 + GX / MX
    cls = wc_sample(WC, LATd, LONd)
    built = box(cls == 50, 4)                                  # town: keep street trees out of the 'forest'
    dens = np.clip(box(cls == 10, 1) * 1.15 - 0.1, 0, 1) * np.clip(1 - built * 3, 0, 1)
    print(f'  WorldCover: {(cls == 10).mean() * 100:.0f}% trees in the detail area')
for rings in forest: dens[raster_rings(rings, X0, Z0, DETAIL_CELL, nx, nz)] = 1.0
off_piste = (diff == 0) & (groom < 0.05)
glade = (diff >= 4) & (groom < 0.2)          # expert terrain through the trees: sparse, gladed
dens *= np.where(off_piste, 1.0, np.where(glade, 0.3, 0.0))
dens = np.clip(dens, 0, 1)

# backdrop forest: real OSM forest where the downloaded box covers it (255 forest, 0 open),
# 128 beyond it (the game fills that in procedurally)
bd = root.find('bounds')
bx0, bz1 = local(float(bd.get('minlat')), float(bd.get('minlon'))); bx1, bz0 = local(float(bd.get('maxlat')), float(bd.get('maxlon')))
BGX, BGZ = np.meshgrid(bxs, bzs)
bfor = np.full(BGX.shape, 128, np.uint8)
cov = (BGX > bx0 + 30) & (BGX < bx1 - 30) & (BGZ > bz0 + 30) & (BGZ < bz1 - 30)
bfor[cov] = 0
for rings in forest: bfor[raster_rings(rings, bxs[0], bzs[0], BACK_CELL, len(bxs), len(bzs)) & cov] = 255
if WC:   # tree fraction of each 60 m cell from a 4x4 sample of WorldCover, 0-254 (128 is kept for 'unknown')
    frac = np.zeros(BGX.shape, np.float32)
    for oy in (-22.5, -7.5, 7.5, 22.5):
        for ox in (-22.5, -7.5, 7.5, 22.5):
            frac += wc_sample(WC, lat0 - (BGZ + oy) / MZ, lon0 + (BGX + ox) / MX) == 10
    bfor = np.round(frac / 16 * 254).astype(np.uint8); bfor[bfor == 128] = 129

# ------------------------------------------------------------------ lifts
lift_out = []
for t, r in lifts:
    path = [local(nodes[i][0], nodes[i][1]) for i in r]
    pyl = [k for k, i in enumerate(r) if nodes[i][2].get('aerialway') == 'pylon']
    lift_out.append({'name': (t.get('name') or 'Lift').replace(' LIft', ' Lift'), 'kind': t.get('aerialway'),
                     'p': [[round(x, 1), round(z, 1)] for x, z in path], 'pylons': pyl,
                     'seats': int(t.get('aerialway:occupancy', '4') or 4)})

# ------------------------------------------------------------------ buildings
# footprints from OSM; nearly-rectangular ones get a pitched roof, the rest a flat one. Few carry a height,
# so the number of storeys is guessed from the type and footprint (homes 1-3 floors; the base-area lodges are big, 4-6)
def min_rect(pts):
    from math import atan2, cos, sin
    best = None
    for k in range(len(pts) - 1):
        a = atan2(pts[k + 1][1] - pts[k][1], pts[k + 1][0] - pts[k][0]); c, s_ = cos(a), sin(a)
        u = [x * c + z * s_ for x, z in pts]; v = [-x * s_ + z * c for x, z in pts]
        area = (max(u) - min(u)) * (max(v) - min(v))
        if best is None or area < best[0]:
            cu, cv = (max(u) + min(u)) / 2, (max(v) + min(v)) / 2
            best = (area, cu * c - cv * s_, cu * s_ + cv * c, max(u) - min(u), max(v) - min(v), a)
    return best
def poly_area(pts): return abs(sum(pts[k][0] * pts[k + 1][1] - pts[k + 1][0] * pts[k][1] for k in range(len(pts) - 1))) / 2
build_out = []
for t, r in ways:
    if 'building' not in t or r[0] != r[-1] or len(r) < 4: continue
    path = [local(nodes[i][0], nodes[i][1]) for i in r]
    cx, cz = sum(p[0] for p in path[:-1]) / (len(path) - 1), sum(p[1] for p in path[:-1]) / (len(path) - 1)
    if not (X0 + 20 < cx < X1 - 20 and Z0 + 20 < cz < Z1 - 20): continue
    A = poly_area(path)
    if A < 12: continue
    h = abs(hash((round(cx), round(cz)))) % 100 / 100
    lv = t.get('building:levels')
    try: lv = float(lv) if lv else None
    except ValueError: lv = None
    if lv is None:
        kind = t.get('building')
        lv = 1 if kind in ('garage', 'roof', 'shed') else 1.5 + round(h) * 0.5 if kind == 'house' or A < 200 else 2 + round(h) if A < 700 else 3 + round(h) if A < 1800 else 4 + round(h * 2)
    rect = min_rect(path)
    b = {'h': round(lv * 3.0 + 0.5, 1), 'p': [[round(x, 1), round(z, 1)] for x, z in path[:-1]]}
    if A / rect[0] > 0.82: b['r'] = [round(rect[1], 1), round(rect[2], 1), round(rect[3], 1), round(rect[4], 1), round(rect[5], 3)]
    build_out.append(b)
print(len(build_out), 'buildings,', sum('r' in b for b in build_out), 'rectangular')

# ------------------------------------------------------------------ write
os.makedirs(OUT, exist_ok=True)
hq = np.clip(np.round((H - hmin) * 10), 0, 65535).astype('<u2')
bq = np.clip(np.round((B - bmin) * 10), 0, 65535).astype('<u2')
pr = np.stack([np.round(groom * 255).astype(np.uint8), diff], axis=-1)
fr = np.round(dens * 255).astype(np.uint8)
bumps *= np.clip(1 - groom, 0, 1)                   # a groomed trail crossing a bump run flattens it
bu = np.round(np.clip(bumps, 0, 1) * 255).astype(np.uint8)
print(f'  moguls on {(bu > 64).mean() * 100:.1f}% of the detail area')
blobs = [hq.tobytes(), pr.tobytes(), fr.tobytes(), bq.tobytes(), bfor.tobytes(), bu.tobytes()]
offs, o = [], 0
for b in blobs: offs.append(o); o += len(b); o += (-o) % 4
raw = b''.join(b + b'\0' * ((-len(b)) % 4) for b in blobs)
# the rasters ship as zlib-compressed base64 inside a JSON file (any static host serves .json; the browser
# inflates them with DecompressionStream)
import base64, zlib
json.dump({'size': len(raw), 'zlib': base64.b64encode(zlib.compress(raw, 9)).decode()}, open(os.path.join(OUT, RID + '-rasters.json'), 'w'))
meta = {'name': RNAME, 'origin': [lat0, lon0], 'detail': {'x0': X0, 'z0': Z0, 'nx': nx, 'nz': nz, 'cell': DETAIL_CELL, 'hmin': hmin},
        'back': {'x0': -BH, 'z0': -BH, 'nx': len(bxs), 'nz': len(bzs), 'cell': BACK_CELL, 'bmin': bmin},
        'offsets': {'height': offs[0], 'piste': offs[1], 'forest': offs[2], 'back': offs[3], 'backForest': offs[4], 'bumps': offs[5]},
        'pistes': piste_out, 'lifts': lift_out, 'buildings': build_out,
        'parks': [{'name': t.get('name') or 'Terrain park', 'p': [[round(x, 1), round(z, 1)] for x, z in [local(nodes[i][0], nodes[i][1]) for i in r[:-1]]]} for t, r in parks],
        'credits': 'Elevation: USGS 3DEP via AWS Terrain Tiles. Trails, lifts and buildings: © OpenStreetMap contributors (ODbL). Tree cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (CC BY 4.0) and OpenStreetMap.'}
json.dump(meta, open(os.path.join(OUT, RID + '.json'), 'w'), separators=(',', ':'))
print('wrote', o, 'bytes of rasters,', len(piste_out), 'pistes,', len(lift_out), 'lifts')

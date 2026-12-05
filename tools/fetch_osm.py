#!/usr/bin/env python3
"""Fetch every OSM element in a box with the OSM API "map" call, splitting it into tiles as needed
(the API refuses boxes with more than 50,000 nodes, and dense towns get there fast), and merge the
tiles into one .osm file for build_cb.py.

usage: python3 tools/fetch_osm.py minlon minlat maxlon maxlat out.osm
"""
import sys, time, urllib.request, urllib.error
import xml.etree.ElementTree as ET

API = 'https://api.openstreetmap.org/api/0.6/map?bbox={:.5f},{:.5f},{:.5f},{:.5f}'
x0, y0, x1, y1 = map(float, sys.argv[1:5])
OUT = sys.argv[5]
nodes, ways, rels = {}, {}, {}


def get(a, b, c, d, depth=0):
    url = API.format(a, b, c, d)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'fall-line-terrain-builder/1.0'})
            data = urllib.request.urlopen(req, timeout=180).read()
            break
        except urllib.error.HTTPError as e:
            if e.code == 400 and depth < 5:   # too many nodes: split in four
                mx, my = (a + c) / 2, (b + d) / 2
                for box in ((a, b, mx, my), (mx, b, c, my), (a, my, mx, d), (mx, my, c, d)):
                    get(*box, depth + 1)
                return
            if e.code == 509 or e.code == 429:
                time.sleep(10 * (attempt + 1)); continue
            raise
        except Exception:
            time.sleep(5 * (attempt + 1))
    else:
        raise RuntimeError('failed ' + url)
    root = ET.fromstring(data)
    for el in root:
        if el.tag == 'node': nodes[el.get('id')] = el
        elif el.tag == 'way': ways[el.get('id')] = el
        elif el.tag == 'relation': rels[el.get('id')] = el
    print(f'tile {a:.4f},{b:.4f} .. {c:.4f},{d:.4f}: {len(nodes)} nodes, {len(ways)} ways so far', flush=True)
    time.sleep(1)


get(x0, y0, x1, y1)
# the map call returns a relation but only the member ways that fall inside the box; big forests are
# multipolygon relations, so fetch those whole
for rid, rel in list(rels.items()):
    t = {x.get('k'): x.get('v') for x in rel.iter('tag')}
    if t.get('type') == 'multipolygon' and (t.get('natural') in ('wood',) or t.get('landuse') == 'forest'):
        req = urllib.request.Request(f'https://api.openstreetmap.org/api/0.6/relation/{rid}/full', headers={'User-Agent': 'fall-line-terrain-builder/1.0'})
        full = ET.fromstring(urllib.request.urlopen(req, timeout=180).read())
        for el in full:
            if el.tag == 'node': nodes.setdefault(el.get('id'), el)
            elif el.tag == 'way': ways.setdefault(el.get('id'), el)
        print('relation', rid, 'fetched whole', flush=True)
        time.sleep(1)
root = ET.Element('osm', version='0.6', generator='fall-line fetch_osm.py')
ET.SubElement(root, 'bounds', minlat=f'{y0:.7f}', minlon=f'{x0:.7f}', maxlat=f'{y1:.7f}', maxlon=f'{x1:.7f}')
for d in (nodes, ways, rels):
    for el in d.values(): root.append(el)
ET.ElementTree(root).write(OUT, encoding='utf-8', xml_declaration=True)
print('wrote', OUT, len(nodes), 'nodes', len(ways), 'ways', len(rels), 'relations')

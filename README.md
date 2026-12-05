# Fall Line

A free browser skiing game with three maps:

- **Practice hill**: a terrain park, a mogul field, a gate course and other skiers.
- **Crested Butte** (`?map=cb`): the real mountain, built from public data.
- **Aspen Mountain** (`?map=aspen`): also real.

Play it on the GitHub Pages site, or serve `game/` with any static web server (for example `python3 -m http.server`) and open `index.html`.

## Where the real mountains come from

- **Terrain:** USGS 3DEP elevation, via the AWS Terrain Tiles (Terrarium PNGs).
- **Trails, lifts and buildings:** OpenStreetMap, © OpenStreetMap contributors (ODbL). This includes difficulty, grooming and mogul tags.
- **Tree cover:** ESA WorldCover 2021, 10 m resolution (CC BY 4.0), plus OpenStreetMap forest.

## Adding a resort

1. **Download the OpenStreetMap data.** Use a box around the ski area. The script splits big boxes into tiles and also fetches large forest relations whole.

   ```
   python3 tools/fetch_osm.py minlon minlat maxlon maxlat path/to/resort.osm
   ```

2. **Build the game data.** This needs `numpy`, `pillow` and `rasterio`. It writes `game/data/<id>.json` and `game/data/<id>-rasters.json`.

   ```
   python3 tools/build_cb.py path/to/resort.osm <id> "<Resort Name>" [minlon,minlat,maxlon,maxlat]
   ```

   The last argument is optional. It clips trails and lifts to that box, which keeps a neighbouring resort's runs out of the map.

3. **Add the resort to the game.** Add an entry to `RESORTS` in `game/js/world.js` (the name, where it is, and the starting lift). Then add a link next to the others in the `nav.maps` bar in `game/index.html`.

## Character

- `blender/build_skier.py` builds and rigs the skier in Blender 5.x (`pip install bpy`) and writes `game/models/skier.glb`.
- `game/models/skier-model.js` is the same model stored as base64, so it can be served as a script.

# Fall Line

A skiing game with four maps, and multiplayer:

- **Practice hill**: a terrain park, a mogul field, a gate course and other skiers.
- **Kestrel Ridge** (`?map=kestrel`): our own resort. The ground is a real, undeveloped Colorado mountainside; the lifts, trails, forest and village are designed by `tools/build_original.py`.
- **Crested Butte** (`?map=cb`): the real mountain, built from public data.
- **Aspen Mountain** (`?map=aspen`): also real.

Play it on the GitHub Pages site, or serve `game/` with any static web server (for example `python3 -m http.server`) and open `index.html`.

## Where the real mountains come from

- **Terrain:** USGS 3DEP elevation, via the AWS Terrain Tiles (Terrarium PNGs).
- **Trails, lifts and buildings:** OpenStreetMap, © OpenStreetMap contributors (ODbL). This includes difficulty, grooming and mogul tags.
- **Tree cover:** ESA WorldCover 2021, 10 m resolution (CC BY 4.0), plus OpenStreetMap forest.

## Kestrel Ridge, the original mountain

`python3 tools/build_original.py` rebuilds it. The lifts and trails are listed at the top of that file: each trail is a start, an end and a difficulty, and A* routes it over the real slope (greens pay for every degree over 13, blacks look for the steep). The sign on each trail shows the rating of the steepest pitch it ended up on. Only USGS elevation (public domain) goes in, so the map has no share-alike strings attached.

## Multiplayer

`server/` is a small Cloudflare Worker: one room per mountain, up to 40 skiers each, relaying every player's skier 15 times a second. To run your own:

1. Make a free Cloudflare account.
2. In `server/`, run `npm install`, then `npx wrangler login`, then `npx wrangler deploy`. It prints the server's address, like `https://fall-line.<you>.workers.dev`.
3. Put that address, with `wss://` in place of `https://`, in `DEFAULT_SERVER` at the top of `game/js/net.js`.

To test without deploying, run `npx wrangler dev` in `server/` and open the game with `?server=ws://localhost:8787`. Each copy of the game you open is another skier.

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

# Yövahti viewer: notes

The 3D dashboard for the Operator. Terms follow `GLOSSARY.md`, messages follow `schemas/`.

## Run it

Needs Node.js 22 or newer, and the backend running on http://127.0.0.1:8000.

```powershell
npm install
npm run dev
```

Then open http://127.0.0.1:5173. Add `?scan=full` for the 8.3-million-splat scan (about 27 s to load on Timo's PC, against about 9 s for the default 3-million one).
Set `YOVAHTI_BACKEND` to use a backend at another address.

## Place stalls and sensors

- **Place stall**, then click the square. Q and E turn it, Esc stops.
- **Place sensor**, then click a Pole or a stall within 10 m, then click where it should look.
- Click an item to select it. Then turn it, change a sensor's range, or press Delete. A stall takes its sensors with it. **Clear layout** removes everything, after a second click.
- The backend saves the layout in `data/layout.json` (gitignored), so it survives a restart. **Export layout** downloads a copy to share.
- With no sensor placed, every Pole detects people within 25 m. Once one is placed, only placed sensors do. The demo's Reset button does not clear the layout.

## Guided Routes

- A wandering person gets a route when their Stage rises above Normal: the backend picks the Poles, the viewer lights them and draws arrows to the door.
- Warm Places and their opening hours are in `geodata/warm-places.geojson`. They come from OpenStreetMap and nobody has checked them on site.

## Make the 3D files

They are too big for git, so they live in `data/derived/viewer/` (gitignored). The originals in `data/raw/realitytwin/` are only read. From `frontend/`, with KTX-Software installed:

```powershell
node tools/compress-tile.mjs keskustori_tile1.glb   # and tile2, tile3, tile4
node tools/ground.mjs
npx splat-transform -w ../data/raw/realitytwin/RT_Export.ply -N -B "-160,-217,-1000,85,49,1000" -V "opacity,gt,0.1" ../data/derived/viewer/square.spz
npx splat-transform -w ../data/raw/realitytwin/RT_Export.ply -N -B "-160,-217,-1000,85,49,1000" -V "opacity,gt,0.1" -d 3000000 ../data/derived/viewer/_tmp.ply
npx splat-transform -w ../data/derived/viewer/_tmp.ply ../data/derived/viewer/square-fast.spz
```

The crop box looks odd on purpose: splat-transform turns the scan by 180°, so x and y change sign. In scan coordinates it keeps x -85 to 160 and y -49 to 217.

## What we learned

- The tiles and the scan share one coordinate system (the scan's local metres, z up). No shift is needed. `geodata/realitytwin-to-epsg3067.json` converts to map coordinates.
- Tile textures were the heavy part: 1.95 GB became 56 MB with KTX2 at 1024 px near the square and 512 px beyond 350 m.
- Tile buildings are cut away inside the scan area, so nothing is drawn twice.
- The street map is a MapLibre picture drawn once and laid on the ground, so the camera can still go down to street level. It needs internet access; without it the ground stays plain.
- Spark builds its level-of-detail data in the browser on every load. Building it beforehand would need Rust.

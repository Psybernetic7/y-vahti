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

## Christmas market 2026

- **Place Christmas market** adds 60 huts and the two big tents from `geodata/market-2026.json`. Other placed items stay.
- Positions, sizes and numbers were measured on the organisers' area map at https://joulutori.tampere.fi/en/info/. The map says it is illustrative. Its 8 lamp posts match our Poles within 0.8 m, and its grid squares are 5 m.
- Which way a hut faces follows the map's handicraft badges, which sit on the customer side. Huts without a badge follow their neighbours.
- Estimated from photos: heights, and the mix of colours. The colours are not matched hut by hut. The look is in `src/stall.ts`.
- Left out: staff containers, stage, sauna, igloos and carousel.
- Huts do not block a sensor's view or the simulated people yet.

## Guided Routes (partly built, parked)

Parked on 2026-12-15: the placed sensor device will show the direction on its own display, so more work here comes much later, if at all. What exists stays in.

- A wandering person gets a route when their Stage rises above Normal: the backend picks the Poles, the viewer lights them and draws arrows to the door.
- Warm Places and their opening hours are in `geodata/warm-places.geojson`. They come from OpenStreetMap and nobody has checked them on site.
- Not done: asking the places to take part, hours for hotels and taxi ranks, and early mornings (about 05:00 to 10:00), when no reachable place is open. Only Hämpin Pizzeria and Hesburger can be reached today.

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

## Still to do

- **Cold Map** (Timo, 2026-12-15: not now). We have enough for a first version:
  - Buildings: the tiles and the scan. Stalls: the site layout.
  - Live wind and temperature: FMI open data, free and without a key. Stored query `fmi::observations::weather::simple`, `place=tampere`, parameters `t2m,ws_10min,wd_10min`. The station is about 2 km away, and single readings can be `NaN`, so keep the last valid one.
  - Missing: the organisers' 9 weather stations in the centre. We have their IDs but no way to read them outside Reality Twin (`docs/iot-sensors.md`). Without them the map is an estimate that nobody has checked.
  - Backend work: fetch the weather (now fixed at -15.2 °C and 6.4 m/s), replace `uniform_cold_map` in `engine.py` with one value per spot, and add an address the viewer can read the map from. Keep a switch for fixed cold weather for the demo.
- **Camera shots** (Timo, 2026-12-15: not now). Unfinished code is in a git stash on Timo's PC.

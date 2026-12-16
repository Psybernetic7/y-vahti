# Yövahti viewer: notes

The 3D dashboard for the Operator. Terms follow `GLOSSARY.md`, messages follow `schemas/`.

## Run it

Setting it up on a new computer, with the keys and the data folder: see `SETUP.md`.

Needs Node.js 22.13 or newer, and the backend running on http://127.0.0.1:8000.

```powershell
npm install
npm run dev
```

Then open http://127.0.0.1:5173. Add `?scan=full` for the 8.3-million-splat scan (it took about 27 s to load in a test, against about 9 s for the default 3-million one).
Set `YOVAHTI_BACKEND` to use a backend at another address.

## What the colours mean

| Where | Colour | Meaning |
| --- | --- | --- |
| Person, label, card | Yellow | Check-in: the lamp above brightens and a speaker asks if they are okay |
| Person, label, card | Red | Patrol Alert: the Operator is asked to send a Patrol |
| Lamp | Bright amber, steady | It lights a person in Check-in or Patrol Alert |
| Lamp | Amber, pulsing | It is part of a Guided Route |
| Lamp | Soft warm white | An ordinary street lamp at night |
| Place label | Green edge / grey text | Open / closed at the time the viewer shows |

People at Stage Normal are not drawn, because the backend sends only people above Normal. The colours are set in `src/tracks.ts` (people), `src/lights.ts` (lamps) and `src/style.css` (labels and cards).

## Place sensors

- **Place sensor**, then click a lamp, Pole, stall, gate or fence, then click where it should look. Esc stops. The backend takes the gate and fence IDs from `geodata/market-2026.json`.
- Click a sensor to select it. Then turn it (Q and E), change its range, or press Delete. **Clear layout** removes every sensor, after a second click. The market stays.
- The backend saves the layout in `data/layout.json` (gitignored), so it survives a restart. **Export layout** downloads a copy to share.
- With no sensor placed, every Pole detects people within 25 m. Once one is placed, only placed sensors do. The demo's Reset button does not clear the layout.

## Christmas market 2026

- The market is always there: 60 huts and the two big tents from `geodata/market-2026.json`. They can't be moved or removed in the viewer. When the page loads, it saves them to the backend if they are missing there or differ from the file.
- Positions, sizes and numbers were measured on the organisers' area map at https://joulutori.tampere.fi/en/info/. The map says it is illustrative. Its 8 lamp posts match our Poles within 0.8 m, and its grid squares are 5 m.
- Which way a hut faces follows the map's handicraft badges, which sit on the customer side. Huts without a badge follow their neighbours.
- Estimated from photos: heights, and the mix of colours. The colours are not matched hut by hut. The look is in `src/stall.ts`.
- `src/scenery.ts` adds what is not a hut: three gates and a decorated tree (places from the map), and the city's big Christmas tree by the Old Church. They are not part of the saved layout.
- Checked against videos filmed at the 2026 market, mainly https://www.youtube.com/watch?v=wmSmAqviZfQ and https://www.youtube.com/watch?v=CwBhmyDJCAg. Seen from the gate by the Raatihuone, hut 9 lines up with the video. The big tree's spot comes from two sight lines, so it can be a few metres off. Its size and the gates' are estimates from the same videos.
- The printed fence along the Old Church side and the low green fence around the glass igloos are not on the map. Their lines come from the videos and are estimates, good to a few metres. On the theatre side the printed one goes around the lamp POLE_22 and the WC and STAFF cabins, and ends at the corner of the bushes.
- The glass dome over the fountain is in the scan itself, so the viewer does not draw one. In the evening the real one is lit purple.
- The map marks a fourth entrance by the theatre, at local (96, 18). We left its gate out: at 3:07, https://www.youtube.com/watch?v=ph9b5b5NVgY shows that side open, with two striped poles and no gate or fence.
- `src/attractions.ts` draws the rest of the map: the service cabins (STAFF, INFO, WC and five without a name), the sauna (59), stage, carousel (61), light tree, red ball, gift and sleigh. Places and footprints are the map's. Cabins are simple boxes on purpose. They are scenery, so they are not in the saved layout and cannot hold a Sensor Unit.
- The printed fence stops at STAFF and INFO, which face the open area, and goes on from the square cabin beside them. This route is an estimate. The first seconds of https://www.youtube.com/watch?v=ph9b5b5NVgY seem to show it passing in front of the buildings on that side, so the real one may differ.
- Huts do not block a sensor's view or the simulated people yet.

## Guided Routes (partly built)

Only partly built, because the placed sensor device will show the direction on its own display.

- A wandering person gets a route when their Stage rises above Normal: the backend picks the Poles, the viewer lights them and draws arrows to the door.
- Warm Places and their opening hours are in `geodata/warm-places.geojson`. They come from OpenStreetMap and nobody has checked them on site. **All Warm Places** in the View panel shows them on every ground, each with its hours at the time the viewer shows (`src/hours.ts`). It uses the saved Google hours where there are any, see "Opening hours from Google". The backend still picks routes by the OpenStreetMap hours.
- Not done: asking the places to take part, hours for hotels and taxi ranks, and early mornings (about 05:00 to 10:00), when no reachable place is open. Only Hämpin Pizzeria and Hesburger can be reached today.

## Make the 3D files

They are too big for git, so they live in `data/derived/viewer/` (gitignored). The originals in `data/raw/realitytwin/` are only read. From `frontend/`, with KTX-Software installed:

```powershell
node tools/compress-tile.mjs keskustori_tile1.glb   # and tile2, tile3, tile4
node tools/ground.mjs
node tools/bridge.mjs
npx splat-transform -w ../data/raw/realitytwin/RT_Export.ply -N -B "-160,-217,-1000,85,49,1000" -V "opacity,gt,0.1" ../data/derived/viewer/square.spz
npx splat-transform -w ../data/raw/realitytwin/RT_Export.ply -N -B "-160,-217,-1000,85,49,1000" -V "opacity,gt,0.1" -d 3000000 ../data/derived/viewer/_tmp.ply
npx splat-transform -w ../data/derived/viewer/_tmp.ply ../data/derived/viewer/square-fast.spz
```

The crop box looks odd on purpose: splat-transform turns the scan by 180°, so x and y change sign. In scan coordinates it keeps x -85 to 160 and y -49 to 217.

## What we learned

- The tiles and the scan share one coordinate system (the scan's local metres, z up). No shift is needed. `geodata/realitytwin-to-epsg3067.json` converts to map coordinates.
- Tile textures were the heavy part: 1.95 GB became 56 MB with KTX2 at 1024 px near the square and 512 px beyond 350 m.
- Buildings well inside the scan come from the scan. Those less than 20 m from its edge, or across it, come whole from the city's model, because the scan saw only the side towards the square. The scan's own copy of them is hidden from 5 m above the street (`src/twin.ts`).
- The ground around the square follows the Land Survey's 2 m elevation model (`geodata/terrain.json`, made by `tools/terrain.mjs`). On the square it agrees with the scan within a few centimetres, after one constant shift of the height. The model has no bridges, so `src/bridges.ts` draws them as flat decks from bank to bank, with the outlines from OpenStreetMap. Their thickness is a guess, and arches are missing. Two bridges have railings. The temporary one by the dam is whole in the raw scan, so `tools/bridge.mjs` cuts it out into `bridge.spz`. On the big bridge (Hämeensilta) the raw scan is too thin towards the far side, so a plain stone model stands on the line and at the height of the scanned railings. Three bridges opened in summer 2026, after the city's photo was taken, so they get a plain surface instead of the photo's water. One is that temporary bridge, there until 2028 according to OpenStreetMap. Only making the file again needs `NLS_API_KEY` in `.env.local`.
- The bus stop across the tram line is a model (`src/busstation.ts`), because the scan holds only its first roof. Number, size and place of the roofs are from the city's photo, the heights from the scan. The scan's blurred half of a bus is hidden, and three whole model buses stand there. The platforms, the buses and the colours are estimates. In the city's photo the roofs are painted over with the paving beside them (`clearRoofs`), only in the browser; the saved photo stays as it is.
- The ground lies 1.5 m lower under the scan to stay hidden, and comes up to street level where the scan ends. `ground.json` marks those cells in `seen`. A file made before that has no `seen`, and then the ground rises only at the edge of the box, which leaves a dip by the bus stop: run `node tools/ground.mjs` again.
- The street map is a MapLibre picture drawn once and laid on the ground, so the camera can still go down to street level. It needs internet access; without it the ground stays plain.
- Spark builds its level-of-detail data in the browser on every load. Building it beforehand would need Rust.

## Still to do

- **Cold Map**: built. **Cold Map** in the View panel lays it on the ground as an overlay (`src/coldmap.ts`), off by default:
  - The data comes from `GET /api/cold-map`. It loads again only when `cold_map_version` in the LiveState changes, and after the layout is saved.
  - Deep blue is the coldest spot, pale and warm the best sheltered. The colours stretch from the lowest to the highest value in the map, and the key under the checkbox shows both and the Ambient Weather they come from. Buildings and stalls stay clear.
  - Still missing: the organisers' 9 weather stations in the centre. We have their IDs but no way to read them outside Reality Twin (`docs/iot-sensors.md`). Without them the map is an estimate that nobody has checked.
- **Camera shots** for presenting: not built yet.

## Photos on the ground

- The page opens with the City of Tampere's aerial photo. "Ground" in the View panel swaps it for the street map, or a photo from Mapbox or Google. Each loads the first time it is picked, and switching back and forth loads nothing again. It also fills the holes in the scan. Untick "Scan" to see the photo of the square itself.
- The keys are in `frontend/.env.local`, which Git ignores (see `SETUP.md`). The dev server adds them to the requests (`vite.config.ts` and `tools/google.ts`), so they never reach the browser.
- Google: the first load is about 140 calls. Tiles then stay in the browser for a day, as Google's headers allow, so a reload costs none. Nothing is asked from Google when the page loads.
- `.google-calls.json` (gitignored) counts the calls. Above 1000 a day the dev server refuses more.
- Google's rules: tiles may not be saved (https://developers.google.com/maps/documentation/tile/policies). With a billing address in the EEA, satellite tiles are not available at all (https://developers.google.com/maps/comms/eea/map-tiles).
- City of Tampere: layer `georaster:tampere_2025_3878` of the open map service at https://georaster.tampere.fi/geoserver/ows, 0.125 m a pixel, no key. The name says 2025, but its description says May 2022. No licence is stated for it; the city's older photos are CC BY 4.0. `tools/city.ts` saves each piece in `data/derived/city-photo/` (about 8 MB) the first time and uses that copy from then on, so a reload asks the city nothing. To get the newest photo, delete that folder, or start the dev server with `$env:CITY_PHOTO = 'online'`: then the service comes first, and the copy is used only when it fails or takes over 10 seconds. With neither, the street map stays.
- Mapbox: without a credit card it refuses its tiles (error 429), so the viewer asks for two single pictures instead, of which 5000 a month are free (https://docs.mapbox.com/accounts/guides/signup/). It is sharp on the square but shows roadworks on Hämeenkatu. Where it matches clearly, it lies 0.5 to 1.5 m east of the scan. Its terms want the Mapbox logo on the page, which is still missing.
- The photos were not taken during the market, so they say nothing about where the huts stand.

## Opening hours from Google

- `tools/pull-places.mjs` saves one pull of the Warm Places and the businesses around them to `data/places/google-places.json`, for choosing Warm Places later. See `SETUP.md`, step 6.
- The viewer reads that file when the page loads. **All Warm Places** then shows its hours, and **Other businesses** shows the rest that have hours, at most 40 at a time, nearest to the middle of the view. Without the file, the Warm Places show the OpenStreetMap hours.
- The viewer itself never asks Google for places, so these hours are as old as the file. Keep this view on your own computer: Google's terms do not allow its place names and hours on another company's map (https://cloud.google.com/maps-platform/terms/maps-service-terms, section 15).

## Street lamps

- `geodata/lamps.json` has the place of every light, made from the raw scan by `tools/lamps.mjs`: 8 lamps with four lights, 15 with two, 7 small ones and the 15 tram masts. A mast has one street light on a 1 m arm over the tracks, 10 m up. The arms are in the scan, and a night video of Hämeenkatu shows the lights on. The heads of one lamp agree within about 5 cm in height, and the four-light lamps all have the same size.
- 10 of the 45 lamps are not in `geodata/poles.geojson`. They glow, but cannot hold a sensor or be lit by the backend.
- Of the 52 Poles, only 35 carry a light. 6 are flagpoles, 2 are trees, 2 show nothing clear and 7 are unsure (`not_lamps` in the file). The backend still treats all 52 as lights, so an alarm can light a flagpole.
- Lamps glow at night, more with the Night slider. The other Poles only show a light when the backend lights them.

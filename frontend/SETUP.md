# Set up the viewer on your own computer

This covers the 3D viewer and what it needs from the backend. How the viewer works is in [NOTES.md](NOTES.md).

You need three things that are not in Git: the programs below, the 3D files and, for the aerial photos, your own keys.

## 1. Install the programs

- **Node.js 22.13 or newer**, for the viewer: https://nodejs.org/en/download
- **uv**, for the backend: https://docs.astral.sh/uv/getting-started/installation/. It gets the right Python by itself.

## 2. Get the code

```powershell
git clone https://github.com/Psybernetic7/y-vahti.git
cd y-vahti
git switch feature/web-viewer
```

The viewer is on the branch `feature/web-viewer` until it is merged into `main`.

## 3. Put the 3D files in place

Git ignores the whole `data/` folder. Make it yourself at the top of the repo, next to `frontend/` and `backend/`:

```text
y-vahti/
  data/
    derived/
      viewer/                     what the viewer loads (about 245 MB)
        ground.json               height of the ground
        bridge.spz                the scan of the bridge by the dam, 1.5 MB
        square-fast.spz           the scan of the square, 51 MB
        square.spz                the full scan, 138 MB, only for ?scan=full
        keskustori_tile1.glb      the city buildings, 11 to 16 MB each
        keskustori_tile2.glb
        keskustori_tile3.glb
        keskustori_tile4.glb
      city-photo/                 copy of the city's aerial photo, 8 MB; the viewer makes it itself
    places/
      google-places.json          opening hours and businesses from Google, see step 6
    raw/
      realitytwin/                the originals, only for making the files above again
        RT_Export.ply             1.45 GB
        keskustori_tile1.glb      to tile4, 377 to 541 MB each
    layout.json                   the placed sensors; the backend makes this file itself
```

**The quick way:** get the `viewer` folder from a teammate who already has it, and copy it to `data/derived/viewer/`. You don't need `data/raw/` just to run the viewer.

**The long way:** make the files from the originals, with the commands under "Make the 3D files" in [NOTES.md](NOTES.md). That also needs KTX-Software (https://github.com/KhronosGroup/KTX-Software/releases). [docs/realitytwin-export.md](../docs/realitytwin-export.md) tells how `RT_Export.ply` was exported. The tiles have the same names in both folders, but they are different files: the ones in `raw/` are far too big for the browser.

The Reality Twin files come from the organisers. Don't commit them or put them anywhere public.

## 4. Add the keys

Keys are only for the photos in the "Ground" menu and for step 6. Without them everything else works, including the city's own aerial photo, which needs no key.

Copy the example file, then fill in the keys you have:

```powershell
cd frontend
copy .env.example .env.local
notepad .env.local
```

The file must be `frontend/.env.local`. Write each key right after the `=`, without spaces or quotes.

| Name | What it is for | Where to get it |
| --- | --- | --- |
| `MAPBOX_TOKEN` | "Photo: Mapbox" | The public token (`pk...`) at https://console.mapbox.com/account/access-tokens/ |
| `GOOGLE_MAPS_KEY` | "Photo: Google", and the opening hours in step 6 | https://console.cloud.google.com/google/maps-apis/credentials, with **Map Tiles API** and **Places API (New)** turned on |

- Git ignores `.env.local`. Never commit it, and don't send keys in a chat.
- Don't put `VITE_` in front of a name: Vite can put such values in the code that the browser gets.
- Google can cost money. The viewer calls it only when you pick its photo, and stops at a daily limit (`LIMIT` in `tools/google.ts`). The limit is counted per computer, so with a shared key also set one in Google's console: https://console.cloud.google.com/project/_/google/maps-apis/quotas

## 5. Start it

Use two PowerShell windows, and leave both open.

The backend, from `backend/`:

```powershell
uv run uvicorn yovahti.app:app --reload
```

The viewer, from `frontend/`:

```powershell
npm ci
npm run dev
```

Then open http://127.0.0.1:5173. `npm ci` is needed only the first time, and again when `package-lock.json` has changed. Its warning about install scripts does no harm here. Stop either one with Ctrl+C.

## 6. Opening hours from Google (optional)

`data/places/google-places.json` lists our Warm Places and the businesses around them, with their opening hours on Google. It is for deciding which ones we want as Warm Places. The viewer shows its hours under "All Warm Places" and "Other businesses", on every ground. Without the file everything still works, with the hours from OpenStreetMap. The backend doesn't read it: it uses `geodata/warm-places.geojson`, which comes from OpenStreetMap.

To make it, or to get fresh hours, run this from `frontend/` with `GOOGLE_MAPS_KEY` filled in:

```powershell
node tools/pull-places.mjs
```

- One run is 14 Google calls, so at most two runs fit in a day.
- For each place, set `use_as_warm_place` to `true` or `false`. A new run keeps those answers for the places it finds again.
- Our places that Google does not know have a name but no `place_id`. You can fill in their `hours` by hand, written like `"Mo-Fr 10:00-22:00; Sa-Su 12:00-20:00"` or `"24/7"`. A new run leaves them as they are. Reload the page to see the change.
- `hours` is for reading, `periods` is the same for programs, and `our_hours` is what OpenStreetMap says. `null` means that Google gives no hours.
- Keep the file on your own computer: Git ignores it, so don't commit or send it. Google's terms allow keeping the `place_id` for good and coordinates for 30 days, but not names or opening hours (https://developers.google.com/maps/documentation/places/web-service/policies). Delete it when you have decided, at the latest on its `delete_by` date. Each person makes their own with their own key.

## If something is wrong

| What you see | What to do |
| --- | --- |
| "Could not load the 3D model" | A file is missing in `data/derived/viewer/`. Compare with step 3. |
| "Connecting…" does not go away, or there are no huts | The backend is not running on http://127.0.0.1:8000. For another address, set `YOVAHTI_BACKEND` before `npm run dev`. |
| "The aerial photo needs a working key" or "Google needs GOOGLE_MAPS_KEY" | The key is missing or wrong in `frontend/.env.local`. |
| "Today's limit of … Google calls is reached" | It starts again at midnight. |
| "Port 5173 is already in use" | The viewer is already running in another window. |
| "Other businesses" can't be ticked | `data/places/google-places.json` is missing. See step 6. |
| The ground is plain and dark | The street map needs internet access. |

# Reality Twin export: Keskustori

How we got the Keskustori data out of SolidComp's Reality Twin 3.04 desktop app, and what it contains. Written by an agent on a teammate's Windows PC on 2026-12-15. The exported file lives at `data/raw/realitytwin/RT_Export.ply` (gitignored, 1.45 GB); screenshots in `data/raw/realitytwin/screenshots/`.


## Summary

- SUCCESS: the full Keskustori scene was exported as a Gaussian-splat PLY:
  C:\yovahti-export\RT_Export.ply  (1,450,122,363 bytes, 21,325,320 splats, full resolution)
- Coordinates in the export are LOCAL metres (Z-up). The app has NO georeference for this site
  (the Measure tool only offers "Local"). The CRS must be requested from the organisers.
- No IoT/sensor data found in the project, although the app supports it.

## 1. Files Found

```text
App folder: D:\RealityTwin_3_04
  RealityTwin.exe (677,368 B), GameAssembly.dll (118.6 MB), UnityPlayer.dll (39.1 MB)
  Build: version 3.0.4, built 2026-12-14, Unity 6000.6.12f1, IL2CPP, git c6e219120f
  Plugins: CesiumForUnityNative.dll (Cesium/3D Tiles), draco, ufbx, OpenCascade (STEP/IGES), pdfium, tesseract, webrtc
  StreamingAssets\datapath.txt = "D:\uncshare2" (folder does not exist on this PC)
  StreamingAssets\SiteMap\config.json: background tiles from https://tile.openstreetmap.org/{z}/{x}/{y}.png (not called)

C:\Users\senji\AppData\LocalLow\SolidComp\RealityTwin\
  Player.log            0 bytes (empty; no Player-prev.log)
  data_01.dat           884 bytes (base64-like blob, probably settings/session; not touched)
  RTPerf\session-latest.txt   performance log only (no dataset names/URLs)
  GaussianSplatCache\   ~470 .bin files, ~40 MB (proprietary streamed splat tiles; not decoded)
C:\Users\senji\AppData\Local\RealityTwin\.singleton.v1.lock (0 bytes)
C:\Users\senji\AppData\Local\Temp\SolidComp\RealityTwin\ (empty)
```

No dataset names, server/API URLs, CRS info or IoT endpoints in any log. Data is streamed from SolidComp's cloud.

## 2. Sidebar Panels (Top To Bottom)

- Import/export (arrows): import models (FBX, GLB, IFC, STEP, IGES, OBJ, STL, PCF, DWG), process large data,
  export MODELS to GLB/FBX/STL (per help text). Not used.
- Ruler (Measure): distances with start/end points and dX/dY/dZ. Coordinate system dropdown offers ONLY "Local".
- Stacked layers (Object browser): tree of site data, filters by data type/tag access/time.
- 3D cube (Clipping): clip box/plane, Keep Inside/Outside, Save / Share / Clip & Share... / Export...
  -> Export... writes a PLY of the splats inside the box. THIS IS THE EXPORT THAT WORKS.
- Location pin (Tags): tags with types in categories General, Safety, Area, Assets, Engineering, Maintenance,
  Navigation, Measurements, Data (incl. "Iot Sensor" type). Tags placed by local X/Y/Z. 14 tags in the project.
- Pencil (edit mode / scenarios), Book (training & step-by-step instructions), Node graph (process view),
  Checklist (Operations Management: issues, work tasks, work orders, LOTO, notifications), Gear (settings:
  model detail, max dataset count, etc.). Not explored in detail; none offered scan export.
- Top bar: View filters, notifications bell, project selection, sharing.
- Shared folder "editormodels": Scaffolding, Misc, Vehicles, Safety = generic prop library for site planning,
  not Keskustori survey data.

## 3. Export

Available: YES, via Clipping box -> Export...
Scene content per View filters: Gaussian splats (2), panoramas, images, 14 tags, 0 map data.
No point cloud / mesh / CAD rows, so the splats are the only 3D data.
Exported file: C:\yovahti-export\RT_Export.ply (1.45 GB)
    Format: binary_little_endian PLY, standard 3D Gaussian Splatting layout, 17 float32 per vertex (68 bytes):
    x y z | nx ny nz (all 0) | f_dc_0..2 (SH DC colour) | opacity (logit) | scale_0..2 (log) | rot_0..3 (quaternion w,x,y,z)
  Header comments: "RealityTwin clip-box export; world coordinates, Z-up (X = unity.x, Y = unity.z, Z = unity.y)"
                   "rt_asset_pose 0 0 0 0 0.7071068 0.7071068 0 -1 1 1"  (likely pos, quaternion, scale; note scale -1 => possible mirroring)
  Bounds (m): X -214.73..313.82, Y -66.87..373.16, Z -114.48..-47.09  => extent 528.6 x 440.0 x 67.4 m
  Content (top-down render verified): Keskustori, surrounding blocks with rooftops, streets, Tammerkoski river with bridges, park.
  Scene is rotated ~20 deg relative to file axes.
  Resolution: export reads stored tiles, independent of on-screen zoom. Same 26x26 m patch: 117,943 splats in a
  close-up export vs 117,736 in the full export (~171 splats/m2) => full detail.
  An earlier 26x26 m test export (8.0 MB) was overwritten by the full export (same file name).

Python (numpy) reader:
```python
import numpy as np
f = open("RT_Export.ply","rb")
while f.readline().strip() != b"end_header": pass
d = np.fromfile(f, dtype="<f4").reshape(-1,17)
xyz = d[:,0:3]
rgb = np.clip((0.5 + 0.28209479*d[:,6:9])*255, 0, 255).astype(np.uint8)
alpha = 1/(1+np.exp(-d[:,9]))
scale = np.exp(d[:,10:13]); rot = d[:,13:17]
# plain point cloud: keep xyz, rgb where alpha > 0.5 (save via laspy / open3d)
```

## 4. Coordinate System / Georeference

- Export: local metres, Z-up, no CRS metadata. Values are far from EPSG:3067 (~E 327000 / N 6822000)
  or EPSG:3878 (~E 23 4xx xxx) magnitudes.
- Measure tool: only "Local" offered => no global coordinate system configured for this site.
- App supports an admin-only "Map location" (lat/lon/height/rotation of scene origin) and Cesium WGS84/ECEF
  georeferencing; only EPSG code present in the program is EPSG:4326. We cannot see whether a map location is set.
- Possible mirroring (scale -1 in rt_asset_pose): verify orientation against a map with 2-3 known landmarks.

## 5. Iot / Sensor Findings

- The app has a full IoT module (code: RTIotPanel, IotTagSensor, IotHistoryQuery, AmbientTemperatureSensor,
  HumiditySensor, thresholds/alarms, IotCsvExport). Sensors are tags of type "Iot Sensor"; data flows via the
  SolidComp backend (RtBackendIotProvider), not directly from devices.
- View filters -> LIVE DATA has Notifications, Alarms, Sensors (all on).
- Notifications: only 2, both folder-share messages from an organiser account ("editormodels", "scstream"). No alarms.
- No sensor tags or values observed. Conclusion: no IoT data connected to this project (not 100% confirmed;
  the Tag filters panel shows categories without counts).

## 6. Not Determined

- Real-world CRS / georeference of the scene (ask organisers; or whether an admin "Map location" is set).
- Whether the data is mirrored (rt_asset_pose scale -1) - verify against a map.
- Exact types of the 14 existing tags (whether any is an Iot Sensor).
- Origin of the source scan (original PLY/LAS/E57 upload) and capture date.
- Server URLs / API endpoints (none appeared in local files; Player.log empty).

## Questions For Organisers

1. What CRS / transform maps the scene's local coordinates to a real CRS (EPSG:3067 or 3878)? Origin + rotation?
2. Can we get the original source scan (LAS/E57/PLY) for Keskustori?
3. Is any IoT / sensor (temperature, wind, humidity) feed available for Keskustori, and from which API?

## Attached Screenshots (C:\Yovahti-Export\Screenshots\)

- view_filter.png            View filters: scene data types, 14 tags, LIVE DATA toggles
- tag-main-panel.png         "New tag" wizard, tag type picker (shows "Iot Sensor" type; not the existing tag list)
- iot-sensor-panel.png       "New tag" wizard step 2: placement by local X/Y/Z
- notifications-overview.png Notifications: 2 folder-share messages, no alarms
- tag-filters.png            Tag filters: tag categories (no counts)

## Update: georeference fitted (2026-12-15)

The open questions about the coordinate system and mirroring are answered: see `geodata/realitytwin-to-epsg3067.json` and ADR 0002. The scan is not mirrored; it is rotated −2.8° from EPSG:3067 grid north (the "~20°" above is the street grid's angle, not the scan's). Height = z + 178.7 m gives N2000. The trees are in autumn colour, so the scan predates the Christmas market and contains no stalls.

Pole candidates detected in the scan are in `geodata/poles.geojson` (52 isolated vertical structures 5–12 m tall, unverified; includes tram overhead-line masts). The organisers later supplied IoT sensor IDs for use in Reality Twin tags: see `docs/iot-sensors.md`.

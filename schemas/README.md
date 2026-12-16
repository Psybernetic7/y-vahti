# Message contract

The JSON messages between Sensor Units, the backend and the frontend. The source of truth is `backend/src/yovahti/contracts.py`; the `*.schema.json` files here are generated from it and `examples/` holds one valid message of each kind. Terms follow `GLOSSARY.md`.

| Message | Direction | Transport | Schema |
|---|---|---|---|
| A. Sensor event | Sensor Unit → backend | `POST /api/sensor/event` | `sensor-event.schema.json` |
| B. Live state | backend → frontend & Pole hardware | WebSocket `/ws/live`, full state every tick | `live-state.schema.json` |
| C. Operator action | frontend → backend | `POST /api/operator/action` | `operator-action.schema.json` |
| D. Demo: add a scenario's scripted people | frontend → backend | `POST /api/demo/scenario` | `demo-scenario.schema.json` |
| D. Demo: clock speed | frontend → backend | `POST /api/demo/speed` | `demo-speed.schema.json` |
| D. Demo: Ambient Weather | frontend → backend | `POST /api/demo/weather` | `demo-weather.schema.json` |
| F. Cold Map | backend → frontend | `GET /api/cold-map` | `cold-map.schema.json` |

Also: `GET /api/demo/scenarios` lists scenario names, `POST /api/demo/reset` clears every Track and scripted person and sets speed back to 1 and restores the start-up Ambient Weather, and `GET /api/poles` returns the Poles as GeoJSON for the map.

Ambient Weather: live state carries `ambient_temp_c`, `wind_ms`, `wind_dir_deg`, `weather_mode` (`fixed` or `live`) and `weather_observed_at` (the observation time; null in fixed mode, and in live mode until the first valid reading). It also carries `cold_map_version`, an integer that changes whenever the Cold Map does (new layout, new wind direction, new temperature or wind speed); an Incident's `local_wind_chill_c` is the Cold Map value at the Track, and equals the Ambient wind chill outside the map or inside an obstacle. `POST /api/demo/weather` sets fixed weather; omitted values take the default demo cold (−15.2 °C, 6.4 m/s, from 200°). `mode: live` (with no values, else 422) reads Tampere's weather from FMI open data now and every 10 minutes after; a failed request keeps the last valid reading, and until there is one the weather stays as it was. Switching to `fixed` stops the requests. The start-up mode comes from the `YOVAHTI_WEATHER_MODE` environment variable (default `fixed`).

Cold Map grid: `GET /api/cold-map` returns 1 m cells in EPSG:3067 (metres, not lon/lat, so convert with your projection library). `origin_e_m`/`origin_n_m` is the south-west corner; row 0 is the southern edge and column 0 the western edge, so the cell at `(row, col)` is `wind_chill_c[row * cols + col]` and its south-west corner is `(origin_e_m + col * cell_size_m, origin_n_m + row * cell_size_m)`. `wind_chill_c` holds `rows` × `cols` values in °C, null inside a building or stall. `weather` is the Ambient Weather the values are worked out from. Fetch it again only when LiveState's `cold_map_version` differs from the `version` you hold.

Positions are WGS84 `lon`/`lat`. Live state is a full snapshot: replace your state with it, never merge.

To change the contract, edit `contracts.py`, then from `backend/` run `uv run python -m yovahti.export_schemas` and `uv run pytest`. The tests fail if the committed schemas are out of date.

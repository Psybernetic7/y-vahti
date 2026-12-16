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
| D. Demo: cold-snap forecast | frontend → backend | `POST /api/demo/cold-snap` | none (no body) |
| F. Cold Map | backend → frontend | `GET /api/cold-map` | `cold-map.schema.json` |
| G. Cold Map forecast | backend → frontend | `GET /api/cold-map/forecast?hours=N` | `cold-map-forecast.schema.json` |
| H. Ice banner | backend → frontend | `GET /api/ice` | `ice-banner.schema.json` |

Also: `GET /api/demo/scenarios` lists scenario names, `POST /api/demo/reset` clears every Track and scripted person and sets speed back to 1 and restores the start-up Ambient Weather, and `GET /api/poles` returns the Poles as GeoJSON for the map.

Ambient Weather: live state carries `ambient_temp_c`, `wind_ms`, `wind_dir_deg`, `weather_mode` (`fixed` or `live`) and `weather_observed_at` (the observation time; null in fixed mode, and in live mode until the first valid reading). It also carries `cold_map_version`, an integer that changes whenever the Cold Map does (new layout, new wind direction, new temperature or wind speed); an Incident's `local_wind_chill_c` is the Cold Map value at the Track, and equals the Ambient wind chill outside the map or inside an obstacle. `POST /api/demo/weather` sets fixed weather; omitted values take the default demo cold (−15.2 °C, 6.4 m/s, from 200°). `mode: live` (with no values, else 422) reads Tampere's weather from FMI open data now and every 10 minutes after; a failed request keeps the last valid reading, and until there is one the weather stays as it was. Switching to `fixed` stops the requests. The start-up mode comes from the `YOVAHTI_WEATHER_MODE` environment variable (default `fixed`).

Cold Map grid: `GET /api/cold-map` returns 1 m cells in EPSG:3067 (metres, not lon/lat, so convert with your projection library). `origin_e_m`/`origin_n_m` is the south-west corner; row 0 is the southern edge and column 0 the western edge, so the cell at `(row, col)` is `wind_chill_c[row * cols + col]` and its south-west corner is `(origin_e_m + col * cell_size_m, origin_n_m + row * cell_size_m)`. `wind_chill_c` holds `rows` × `cols` values in °C, null inside a building or stall. `weather` is the Ambient Weather the values are worked out from. Fetch it again only when LiveState's `cold_map_version` differs from the `version` you hold.

Cold Map forecast: `GET /api/cold-map/forecast` returns the coming `hours` (default 12, 1 to 72, else 422) from the forecast hour nearest the engine clock, square-wide (`hours`) and per zone (`zones`, from `geodata/market-zones.geojson`; empty without that file). Each hour carries the forecast Ambient Weather after the corrections, the worst and median wind chill, the alarm band (an index into `assumptions.bands`), the patrol response time needed, and `flagged` when that is below `assumptions.patrol_response_min`. A band gets colder at once but milder only 1 °C past its edge, so flags don't flicker. `first_flagged_at` is the first flagged hour, or null. Everything in `assumptions` is a placeholder while `confirmed` is false: show it as "assumed, not confirmed". The forecast comes from FMI only in live weather mode: in fixed mode, or before the first forecast arrives, both forecast requests answer 404. `GET /api/cold-map?at=<time with zone>` returns the Cold Map grid for the forecast hour within 30 minutes of `at` (404 if there is none, 422 without a time zone), in the same shape as the live grid; its `weather` is the corrected forecast and its `version` is the live one. Without `at` the endpoint is unchanged.

Ice banner: `GET /api/ice` always answers 200. `active` is true while an FMI pedestrian weather warning for Pirkanmaa (geocode FI-11) is in effect, or our rule finds the forecast air falling through +1 °C after rain or three mild hours within the next 12 hours, or the Rautaharkko road station shows ice or a wet surface at or below 0 °C. The road station can raise the banner but never clears it. Once the reasons end, the banner holds for 3 hours. `reasons` are plain sentences in Helsinki time; `sources` gives each source's `state` (`active`, `clear` or `unknown`), its key `values` and `fetched_at`. A source not read yet, or older than its limit (2 h for the warnings feed, 30 min for the road station, 3 h for the forecast), is `unknown` and raises nothing. The backend reads the warnings feed every 30 minutes and the road station every 10 minutes, in live weather mode only.

Cold snap: `POST /api/demo/cold-snap` (202, `{"starts_at": …}`) runs a scripted forecast from the engine clock's now: two mild wet hours, then a fall to −20 °C by hour 12 as the wind turns west and rises to 9 m/s. It works in either weather mode and replaces FMI's forecast for `GET /api/cold-map/forecast`, `GET /api/cold-map?at=` and the ice banner's rule. The forecast then has `scenario: true` and a source naming it a scenario. LiveState's `forecast_scenario` is true while it runs. `POST /api/demo/reset` ends it, along with the ice banner's hold.

Positions are WGS84 `lon`/`lat`. Live state is a full snapshot: replace your state with it, never merge.

To change the contract, edit `contracts.py`, then from `backend/` run `uv run python -m yovahti.export_schemas` and `uv run pytest`. The tests fail if the committed schemas are out of date.

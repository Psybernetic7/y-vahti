# Message contract

The JSON messages between Sensor Units, the backend and the frontend. The source of truth is `backend/src/yovahti/contracts.py`; the `*.schema.json` files here are generated from it and `examples/` holds one valid message of each kind. Terms follow `GLOSSARY.md`.

| Message | Direction | Transport | Schema |
|---|---|---|---|
| A. Sensor event | Sensor Unit → backend | `POST /api/sensor/event` | `sensor-event.schema.json` |
| B. Live state | backend → frontend & Pole hardware | WebSocket `/ws/live`, full state every tick | `live-state.schema.json` |
| C. Operator action | frontend → backend | `POST /api/operator/action` | `operator-action.schema.json` |
| D. Demo: add a scripted person | frontend → backend | `POST /api/demo/scenario` | `demo-scenario.schema.json` |
| D. Demo: clock speed | frontend → backend | `POST /api/demo/speed` | `demo-speed.schema.json` |
| D. Demo: Ambient Weather | frontend → backend | `POST /api/demo/weather` | `demo-weather.schema.json` |

Also: `GET /api/demo/scenarios` lists scenario names, `POST /api/demo/reset` clears every Track and scripted person and sets speed back to 1 and restores the start-up Ambient Weather, and `GET /api/poles` returns the Poles as GeoJSON for the map.

Ambient Weather: live state carries `ambient_temp_c`, `wind_ms`, `wind_dir_deg`, `weather_mode` (`fixed` or `live`) and `weather_observed_at` (the observation time, null in fixed mode). It also carries `cold_map_version`, an integer that changes whenever the Cold Map does (new layout, new wind direction, new temperature or wind speed); an Incident's `local_wind_chill_c` is the Cold Map value at the Track, and equals the Ambient wind chill outside the map or inside an obstacle. `POST /api/demo/weather` sets fixed weather; omitted values take the default demo cold (−15.2 °C, 6.4 m/s, from 200°). `mode: live` is reserved and answers 501 for now. The start-up mode comes from the `YOVAHTI_WEATHER_MODE` environment variable (default `fixed`).

Positions are WGS84 `lon`/`lat`. Live state is a full snapshot: replace your state with it, never merge.

To change the contract, edit `contracts.py`, then from `backend/` run `uv run python -m yovahti.export_schemas` and `uv run pytest`. The tests fail if the committed schemas are out of date.

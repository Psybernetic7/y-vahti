# Message contract

The JSON messages between Sensor Units, the backend and the frontend. The source of truth is `backend/src/yovahti/contracts.py`; the `*.schema.json` files here are generated from it and `examples/` holds one valid message of each kind. Terms follow `GLOSSARY.md`.

| Message | Direction | Transport | Schema |
|---|---|---|---|
| A. Sensor event | Sensor Unit → backend | `POST /api/sensor/event` | `sensor-event.schema.json` |
| B. Live state | backend → frontend & Pole hardware | WebSocket `/ws/live`, full state every tick | `live-state.schema.json` |
| C. Operator action | frontend → backend | `POST /api/operator/action` | `operator-action.schema.json` |
| D. Demo: add a scripted person | frontend → backend | `POST /api/demo/scenario` | `demo-scenario.schema.json` |
| D. Demo: clock speed | frontend → backend | `POST /api/demo/speed` | `demo-speed.schema.json` |

Also: `GET /api/demo/scenarios` lists scenario names, `POST /api/demo/reset` clears every Track and scripted person and sets speed back to 1, and `GET /api/poles` returns the Poles as GeoJSON for the map.

Positions are WGS84 `lon`/`lat`. Live state is a full snapshot: replace your state with it, never merge.

To change the contract, edit `contracts.py`, then from `backend/` run `uv run python -m yovahti.export_schemas` and `uv run pytest`. The tests fail if the committed schemas are out of date.

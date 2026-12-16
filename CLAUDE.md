# Yövahti

Privacy-first night-watch system for the Tampere Joulutori Innovation Challenge 2026. See `YOVAHTI_BRIEF.md` for the full brief.

## Layout and commands

- Checks, all run by CI (`.github/workflows/check.yml`): from `backend/`, `uv run ruff check .`, `uv run ruff format .`, `uv run pyright` (typechecks `src/`) and `uv run pytest`; from `frontend/`, `npm run check`.
- `backend/`: FastAPI service (Python, uv). From `backend/`: `uv run uvicorn yovahti.app:app --reload`, `uv run python -m yovahti.fake_sensor collapse` to POST a scenario's sensor events like the ESP32 would, and `uv run python -m yovahti.watch --reset --scenario collapse --speed 60` to print a running backend's LiveState one line per tick.
- `schemas/`: the shared message contract, generated from `backend/src/yovahti/contracts.py` (see `schemas/README.md`), with one example of each message and request body in `schemas/examples/`.
- `geodata/`: small committed reference data: the Reality Twin → EPSG:3067 transform, Pole positions detected in the scan, and the organisers' IoT sensor IDs (`docs/iot-sensors.md`).
- `data/`: large or organiser-supplied data, gitignored. The raw scan is `data/raw/realitytwin/RT_Export.ply`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for Psybernetic7/y-vahti, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

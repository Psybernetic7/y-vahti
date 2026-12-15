# Yövahti

Privacy-first night-watch system for the Tampere Joulutori Innovation Challenge 2026. See `YOVAHTI_BRIEF.md` for the full brief.

## Layout and commands

- `backend/`: FastAPI service (Python, uv). From `backend/`: `uv run pytest`, `uv run uvicorn yovahti.app:app --reload`.
- `schemas/`: the shared message contract, generated from `backend/src/yovahti/contracts.py` (see `schemas/README.md`).
- `geodata/`: small committed reference data, e.g. the Reality Twin → EPSG:3067 transform.
- `data/`: large or organiser-supplied data, gitignored. The raw scan is `data/raw/realitytwin/RT_Export.ply`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for Psybernetic7/y-vahti, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

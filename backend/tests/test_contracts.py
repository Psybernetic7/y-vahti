import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from yovahti.app import app
from yovahti.contracts import CONTRACTS
from yovahti.export_schemas import SCHEMAS_DIR, render


@pytest.mark.parametrize("name", CONTRACTS)
def test_example_matches_contract(name):
    example = json.loads((SCHEMAS_DIR / "examples" / f"{name}.json").read_text(encoding="utf-8"))
    CONTRACTS[name].model_validate(example)


@pytest.mark.parametrize("name", CONTRACTS)
def test_committed_schema_is_up_to_date(name):
    committed = (SCHEMAS_DIR / f"{name}.schema.json").read_text(encoding="utf-8")
    assert committed == render(name), "run: uv run python -m yovahti.export_schemas"


def test_pulse_faster_than_2hz_is_rejected():
    from pydantic import ValidationError

    from yovahti.contracts import LightCommand

    with pytest.raises(ValidationError):
        LightCommand(pole_id="POLE_01", brightness=90, color="warm_amber", mode="pulse_guide", pulse_hz=5)


def test_api_round_trip():
    event = json.loads((SCHEMAS_DIR / "examples" / "sensor-event.json").read_text(encoding="utf-8"))
    with TestClient(app) as client:
        assert client.post("/api/sensor/event", json=event).json() == {"accepted": 1}
        assert client.post("/api/sensor/event", json={**event, "detections": [{"lon": 0}]}).status_code == 422
        unknown = {"track_id": "trk_none", "decision": "confirm"}
        assert client.post("/api/operator/action", json=unknown).status_code == 404
        with client.websocket_connect("/ws/live") as ws:
            state = ws.receive_json()
            assert {"timestamp", "active_incidents", "light_commands"} <= state.keys()

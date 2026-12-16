"""Print a running backend's LiveState as one line per tick: the read-only partner of fake_sensor.

    uv run python -m yovahti.watch                                   # watch until Ctrl+C
    uv run python -m yovahti.watch --reset --scenario shelter_contrast --speed 60 --ticks 30

Each line: engine time, weather mode (with the observation time when live), Ambient Weather, Cold Map
version, then each Incident's Track, nearest Pole, Stage, score, Concern, local wind chill and Guided Route.
"""

import argparse
import json
import urllib.request
from typing import Any

from websockets.sync.client import connect  # comes with uvicorn[standard]

from yovahti.contracts import ScenarioName


def summary(state: dict[str, Any]) -> str:
    """One line for one LiveState, as the JSON clients receive it."""
    mode = state["weather_mode"]
    if state.get("weather_observed_at"):
        mode += f" ({state['weather_observed_at'][11:16]})"
    parts = [
        f"{state['timestamp'][11:19]} {mode} {state['ambient_temp_c']:g}°C {state['wind_ms']:g}m/s"
        f" from {state['wind_dir_deg']:g}° map v{state['cold_map_version']}"
    ]
    for i in state["active_incidents"]:
        line = f"{i['track_id']} {i['nearest_pole_id']} {i['stage']} {i['freeze_risk_score']:.0f} {i['concern']}"
        if i.get("local_wind_chill_c") is not None:
            line += f" {i['local_wind_chill_c']:g}°C"
        if i.get("guided_route"):
            line += f" → {i['guided_route']['warm_place_name']}"
        parts.append(line)
    if not state["active_incidents"]:
        parts.append("no incidents")
    return " | ".join(parts)


def post(url: str, body: dict[str, Any] | None = None) -> None:
    data = json.dumps(body or {}).encode()
    req = urllib.request.Request(url, data=data, method="POST", headers={"content-type": "application/json"})
    urllib.request.urlopen(req, timeout=5).close()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="http://localhost:8000")
    ap.add_argument("--reset", action="store_true", help="demo reset first: no scenarios, start-up weather, speed 1")
    ap.add_argument("--scenario", choices=[s.value for s in ScenarioName], help="start this demo scenario")
    ap.add_argument("--speed", type=float, help="set the demo clock speed")
    ap.add_argument("--ticks", type=int, help="stop after this many lines")
    args = ap.parse_args()

    if args.reset:
        post(f"{args.url}/api/demo/reset")
    if args.scenario:
        post(f"{args.url}/api/demo/scenario", {"name": args.scenario})
    if args.speed:
        post(f"{args.url}/api/demo/speed", {"speed": args.speed})
    with connect(args.url.replace("http", "ws", 1) + "/ws/live") as ws:
        for n, message in enumerate(ws, start=1):
            print(summary(json.loads(message)), flush=True)
            if args.ticks and n >= args.ticks:
                break


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass

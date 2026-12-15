"""Play a scenario in real time and POST its sensor events to a running backend, the way the ESP32 will.

    uv run python -m yovahti.fake_sensor collapse --url http://localhost:8000
"""

import argparse
import time
import urllib.request
from datetime import UTC, datetime

from yovahti.contracts import ScenarioName
from yovahti.poles import load_poles
from yovahti.scenarios import ScenarioSource


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("scenario", choices=[s.value for s in ScenarioName])
    ap.add_argument("--url", default="http://localhost:8000")
    args = ap.parse_args()

    source = ScenarioSource(load_poles())
    source.start(ScenarioName(args.scenario), datetime.now(UTC))
    while source.actors:
        for _, event in source.events_until(datetime.now(UTC)):
            req = urllib.request.Request(
                f"{args.url}/api/sensor/event",
                data=event.model_dump_json().encode(),
                headers={"content-type": "application/json"},
            )
            urllib.request.urlopen(req, timeout=5).close()
            print(event.timestamp.strftime("%H:%M:%S"), event.pole_id, event.detections[0].posture.value)
        time.sleep(1)
    print("scenario finished: the person left the square")


if __name__ == "__main__":
    main()

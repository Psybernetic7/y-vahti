import json
import math
from dataclasses import dataclass
from pathlib import Path

POLES_FILE = Path(__file__).resolve().parents[3] / "geodata" / "poles.geojson"


@dataclass(frozen=True)
class Pole:
    pole_id: str
    e: float  # EPSG:3067
    n: float


def load_poles(path: Path = POLES_FILE) -> list[Pole]:
    features = json.loads(path.read_text(encoding="utf-8"))["features"]
    return [Pole(f["properties"]["pole_id"], f["properties"]["e"], f["properties"]["n"]) for f in features]


def nearest_pole(poles: list[Pole], e: float, n: float, max_m: float = math.inf) -> Pole | None:
    best = min(poles, key=lambda p: math.hypot(p.e - e, p.n - n), default=None)
    if best is None or math.hypot(best.e - e, best.n - n) > max_m:
        return None
    return best

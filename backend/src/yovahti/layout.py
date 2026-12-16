"""The SiteLayout (market stalls and placed Sensor Units) on disk."""

import json
import logging
import os
from pathlib import Path

from yovahti.coldmap import Obstacle, market_obstacles
from yovahti.contracts import SiteLayout
from yovahti.poles import Pole

LAYOUT_FILE = Path(__file__).resolve().parents[3] / "data" / "layout.json"
MARKET_FILE = Path(__file__).resolve().parents[3] / "geodata" / "market-2026.json"


def load_market_mounts(path: Path = MARKET_FILE) -> list[str]:
    """IDs of the Christmas market's entrance gates and fences, which can hold a Sensor Unit."""
    market = json.loads(path.read_text(encoding="utf-8"))
    return [item["id"] for item in market["scenery"] + market["fences"] if "id" in item]


MARKET_MOUNTS = load_market_mounts()


def load_market_scenery(path: Path = MARKET_FILE) -> list[Obstacle]:
    """What shelters the wind on the Christmas market besides its stalls: cabins, saunas, attractions, fences."""
    return market_obstacles(json.loads(path.read_text(encoding="utf-8")))


def check_layout(layout: SiteLayout, poles: list[Pole]) -> None:
    """Raise ValueError on duplicate IDs, or a Sensor Unit mounted on something that isn't there."""
    pole_ids = [p.pole_id for p in poles]
    stall_ids = [s.stall_id for s in layout.stalls]
    mounts = pole_ids + stall_ids + MARKET_MOUNTS  # a mount_id must mean one thing, so a stall can't reuse a Pole's ID
    for ids in (mounts, [u.unit_id for u in layout.sensor_units]):
        duplicates = sorted({i for i in ids if ids.count(i) > 1})
        if duplicates:
            raise ValueError(f"Duplicate IDs: {', '.join(duplicates)}")
    for unit in layout.sensor_units:
        if unit.mount_id not in mounts:
            raise ValueError(
                f"{unit.unit_id}: mount_id {unit.mount_id} is not a Pole, a stall in this layout, "
                "or a market gate or fence"
            )


def market_layout(path: Path = MARKET_FILE) -> SiteLayout:
    """The Christmas market's stalls with no Sensor Units: what the square looks like before anyone edits it."""
    return SiteLayout(stalls=json.loads(path.read_text(encoding="utf-8"))["stalls"])


def load_layout(path: Path, poles: list[Pole]) -> SiteLayout:
    """The saved layout, or the market's stalls if there is none or it can't be used. Starting from the
    stalls means the Cold Map has their shelter even before the viewer has opened and saved a layout."""
    try:
        layout = SiteLayout.model_validate_json(path.read_bytes())
        check_layout(layout, poles)
        return layout
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as error:
        logging.getLogger(__name__).warning("Ignoring unusable %s: %s", path, error)
    return market_layout()


def save_layout(layout: SiteLayout, path: Path) -> None:
    """Write to a temporary file and swap it in, so a crash can't leave half a layout."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(layout.model_dump_json(indent=2), encoding="utf-8")
    os.replace(tmp, path)

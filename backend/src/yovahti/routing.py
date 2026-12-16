"""Plans Guided Routes: from a Pole, over the other Poles, to the cheapest open Warm Place.

Pure geometry and search: no clock, no Tracks. The engine decides when to plan.
"""

import heapq
import itertools
import json
import math
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from pyproj import Transformer

from yovahti.poles import Pole
from yovahti.warm_places import WarmPlace, is_open

BUILDINGS_FILE = Path(__file__).resolve().parents[3] / "geodata" / "buildings.geojson"

_to_3067 = Transformer.from_crs(4326, 3067, always_xy=True)

Point = tuple[float, float]  # (e, n), EPSG:3067


class Building:
    """A footprint: an outer ring and any courtyards, each ring closed. height_m is None when the map has none."""

    def __init__(self, rings: list[list[Point]], height_m: float | None = None) -> None:
        self.height_m = height_m
        self.edges = [edge for ring in rings for edge in itertools.pairwise(ring)]
        es, ns = zip(*rings[0], strict=True)
        self.box = (min(es), min(ns), max(es), max(ns))

    def contains(self, p: Point) -> bool:
        inside = False
        for a, b in self.edges:
            if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]:
                inside = not inside
        return inside

    def blocks(self, p: Point, q: Point) -> bool:
        """Whether walking straight from p to q goes through the building."""
        e0, n0, e1, n1 = self.box
        if max(p[0], q[0]) < e0 or min(p[0], q[0]) > e1 or max(p[1], q[1]) < n0 or min(p[1], q[1]) > n1:
            return False
        return self.contains(p) or self.contains(q) or any(_cross(p, q, a, b) for a, b in self.edges)


def _cross(p: Point, q: Point, a: Point, b: Point) -> bool:
    def side(o: Point, d: Point, x: Point) -> float:
        return (d[0] - o[0]) * (x[1] - o[1]) - (d[1] - o[1]) * (x[0] - o[0])

    return side(p, q, a) * side(p, q, b) <= 0 and side(a, b, p) * side(a, b, q) <= 0


def load_buildings(path: Path = BUILDINGS_FILE) -> list[Building]:
    features = json.loads(path.read_text(encoding="utf-8"))["features"]
    return [
        Building(
            [[_to_3067.transform(lon, lat) for lon, lat in ring] for ring in f["geometry"]["coordinates"]],
            f["properties"].get("height_m"),
        )
        for f in features
    ]


def _cost(d: float) -> float:
    """Grows faster than length, so several short hops beat one long one: the next light should be
    close and easy to see."""
    return d * (1 + d / 30)


@dataclass(frozen=True)
class Route:
    place: WarmPlace
    pole_ids: tuple[str, ...]  # in walking order


class RoutePlanner:
    def __init__(
        self,
        poles: list[Pole],
        places: list[WarmPlace],
        buildings: list[Building],
        max_hop_m: float = 70.0,  # the shortest round length that joins every Pole that can be joined
        indoor_m: float = 15.0,  # a Warm Place's point may be this far inside its own building
        keep_ratio: float = 1.25,  # change Warm Place only if staying costs more than this many times the best
    ) -> None:
        self.poles = {p.pole_id: p for p in poles}
        self.buildings = buildings
        self.max_hop_m = max_hop_m
        self.indoor_m = indoor_m
        self.keep_ratio = keep_ratio
        self.hops: dict[str, dict[str, float]] = {p.pole_id: {} for p in poles}  # Pole -> next Pole -> cost
        for i, a in enumerate(poles):
            for b in poles[i + 1 :]:
                cost = self._hop_cost((a.e, a.n), (b.e, b.n))
                if cost is not None:
                    self.hops[a.pole_id][b.pole_id] = self.hops[b.pole_id][a.pole_id] = cost
        self.final_legs = {place: self._final_legs(place) for place in places}  # Warm Place -> last Pole -> cost

    def plan(self, start_pole_id: str, now: datetime, keep: WarmPlace | None = None) -> Route | None:
        """The cheapest route to a Warm Place open at `now`, or None. `keep` is where the Track is
        being guided already: it is kept unless another is clearly cheaper."""
        if start_pole_id not in self.hops:
            return None
        cost, previous = self._search(start_pole_id)
        ends: dict[WarmPlace, tuple[float, str]] = {}
        for place, legs in self.final_legs.items():
            reachable = [(cost[pole_id] + leg, pole_id) for pole_id, leg in legs.items() if pole_id in cost]
            if reachable and is_open(place, now):
                ends[place] = min(reachable)
        if not ends:
            return None
        best = min(ends, key=lambda place: ends[place][0])
        if keep in ends and ends[keep][0] <= self.keep_ratio * ends[best][0]:
            best = keep
        pole_ids = [ends[best][1]]
        while pole_ids[-1] != start_pole_id:
            pole_ids.append(previous[pole_ids[-1]])
        return Route(best, tuple(reversed(pole_ids)))

    def _search(self, start: str) -> tuple[dict[str, float], dict[str, str]]:
        """Dijkstra: the cost of reaching each Pole, and the Pole before it on the way."""
        cost, previous = {start: 0.0}, {}
        queue = [(0.0, start)]
        while queue:
            c, here = heapq.heappop(queue)
            if c > cost[here]:
                continue
            for there, hop in self.hops[here].items():
                if c + hop < cost.get(there, math.inf):
                    cost[there], previous[there] = c + hop, here
                    heapq.heappush(queue, (c + hop, there))
        return cost, previous

    def _hop_cost(self, p: Point, q: Point) -> float | None:
        """None if the hop is too long or goes through a building."""
        d = math.dist(p, q)
        if d > self.max_hop_m or any(b.blocks(p, q) for b in self.buildings):
            return None
        return _cost(d)

    def _final_legs(self, place: WarmPlace) -> dict[str, float]:
        at = (place.e, place.n)
        own = [b for b in self.buildings if b.contains(at)]
        others = [b for b in self.buildings if b not in own]
        legs = {}
        for pole in self.poles.values():
            start, d = (pole.e, pole.n), math.dist((pole.e, pole.n), at)
            if d > self.max_hop_m or any(b.blocks(start, at) for b in others):
                continue
            # Only the last indoor_m may be inside the Warm Place's own building, so the leg does not
            # arrive through the back of the block.
            f = max(1 - self.indoor_m / d, 0.0) if d else 0.0
            door = (start[0] + (at[0] - start[0]) * f, start[1] + (at[1] - start[1]) * f)
            if not any(b.blocks(start, door) for b in own):
                legs[pole.pole_id] = _cost(d)
        return legs

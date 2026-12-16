"""The Cold Map: the wind chill at every square metre, from how obstacles shelter a spot from the wind.

Shelter only. For each cell we look upwind for the nearest obstacle that still reaches the cell:
directly behind it the wind is 30% of Ambient, recovering linearly to 100% at 10 times its height.
With nothing upwind within reach the cell gets the full Ambient wind, and it never gets more.
The map keeps those shelter factors only, so a new temperature or wind speed rescales it for free;
a new wind direction needs a rebuild. Pure geometry: no clock, no I/O (ADR 0001).
"""

import itertools
import math
from dataclasses import dataclass

import numpy as np
from pyproj import Transformer

from yovahti.contracts import Stall
from yovahti.weather import Weather, wind_chill_c

Point = tuple[float, float]  # (e, n), EPSG:3067

CELL_M = 1.0
MARGIN_M = 30.0  # the grid covers the Poles' bounding box plus this much on every side
BUILDING_HEIGHT_M = 18.0  # OSM footprints have no heights
BEHIND_FACTOR = 0.3  # wind directly behind an obstacle, as a fraction of Ambient
RECOVERY_HEIGHTS = 10.0  # the wind is back to Ambient this many obstacle heights downwind
REBUILD_DEG = 10.0  # a wind direction change beyond this needs a new map

_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)
_to_3067 = Transformer.from_crs(4326, 3067, always_xy=True)


@dataclass(frozen=True)
class Obstacle:
    edges: list[tuple[Point, Point]]  # every ring of the footprint; courtyards are holes
    height_m: float


def grid_north_deg(e: float, n: float) -> float:
    """Where true north points on the EPSG:3067 grid there, in degrees clockwise from grid north (about 2.8° here)."""
    lon, lat = _to_wgs.transform(e, n)
    e2, n2 = _to_3067.transform(lon, lat + 1e-4)
    return math.degrees(math.atan2(e2 - e, n2 - n))


def _ring(corners: list[Point]) -> list[tuple[Point, Point]]:
    return list(zip(corners, corners[1:] + corners[:1], strict=True))


def _box(lon: float, lat: float, heading_deg: float, width_m: float, depth_m: float) -> list[Point]:
    """Corners of a box centred on lon/lat whose front faces heading_deg (from true north)."""
    e, n = _to_3067.transform(lon, lat)
    g = math.radians(heading_deg + grid_north_deg(e, n))
    right, front = (math.cos(g), -math.sin(g)), (math.sin(g), math.cos(g))
    w, d = width_m / 2, depth_m / 2
    return [
        (e + sx * w * right[0] + sy * d * front[0], n + sx * w * right[1] + sy * d * front[1])
        for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))
    ]


def stall_obstacle(stall: Stall) -> Obstacle:
    corners = _box(stall.lon, stall.lat, stall.heading_deg, stall.width_m, stall.depth_m)
    return Obstacle(_ring(corners), stall.height_m)


# How each kind of market scenery (geodata/market-2026.json) holds back the wind: its shape, and the share
# of its width and height that acts as a solid block. Kinds not listed (the gates) let the wind through.
SCENERY_SHELTER: dict[str, tuple[str, float, float]] = {
    "cabin": ("box", 1.0, 1.0),
    "sauna": ("box", 1.0, 1.0),
    "stage": ("box", 1.0, 1.0),  # small, red, open at the front
    "gift": ("box", 1.0, 1.0),
    "sleigh": ("box", 1.0, 1.0),
    "igloo": ("round", 1.0, 1.0),
    "ball": ("round", 1.0, 1.0),
    "tree": ("round", 0.5, 2 / 3),  # a cone: the dense middle, up to where it gets thin
    "spruce": ("round", 0.5, 2 / 3),
    "carousel": ("round", 0.4, 0.5),  # open sides: only the centre and the horses slow the wind
    "light_tree": ("round", 0.45, 0.4),  # light strings on a frame: mostly see-through
}
FENCE_SHELTER = {"printed"}  # fence kinds with a solid cover; picket fences let the wind through
FENCE_THICKNESS_M = CELL_M  # at least a cell, so a fence leaves no gaps on the grid
ROUND_SIDES = 16


def scenery_obstacle(item: dict) -> Obstacle | None:
    """The shelter of one market scenery item, or None if its kind lets the wind through."""
    if item["kind"] not in SCENERY_SHELTER:
        return None
    shape, width_share, height_share = SCENERY_SHELTER[item["kind"]]
    w = item["width_m"] * width_share
    if shape == "box":
        corners = _box(item["lon"], item["lat"], item["heading_deg"], w, item.get("depth_m", item["width_m"]))
    else:
        e, n = _to_3067.transform(item["lon"], item["lat"])
        corners = [
            (e + w / 2 * math.cos(a), n + w / 2 * math.sin(a))
            for a in (2 * math.pi * k / ROUND_SIDES for k in range(ROUND_SIDES))
        ]
    return Obstacle(_ring(corners), item["height_m"] * height_share)


def fence_obstacles(fence: dict) -> list[Obstacle]:
    """A solid fence as one thin wall per straight piece; none for a see-through fence."""
    if fence["kind"] not in FENCE_SHELTER:
        return []
    walls = []
    for line in fence["lines"]:
        points = [_to_3067.transform(lon, lat) for lon, lat in line]
        for (ae, an), (be, bn) in itertools.pairwise(points):
            length = math.hypot(be - ae, bn - an)
            if length == 0:
                continue
            # Half the thickness to either side of the line
            oe, on = -(bn - an) / length * FENCE_THICKNESS_M / 2, (be - ae) / length * FENCE_THICKNESS_M / 2
            corners = [(ae + oe, an + on), (be + oe, bn + on), (be - oe, bn - on), (ae - oe, an - on)]
            walls.append(Obstacle(_ring(corners), fence["height_m"]))
    return walls


def market_obstacles(market: dict) -> list[Obstacle]:
    """The fixed shelter of the Christmas market around its stalls: cabins, saunas, attractions, fences."""
    scenery = [o for o in map(scenery_obstacle, market["scenery"]) if o is not None]
    return scenery + [wall for fence in market["fences"] for wall in fence_obstacles(fence)]


def wind_dir_moved(a: float, b: float) -> bool:
    """Whether two wind directions differ by more than the rebuild threshold."""
    return abs((a - b + 180) % 360 - 180) > REBUILD_DEG


class ColdMap:
    """Shelter factors on a 1 m grid in EPSG:3067 over `bounds` (e_min, n_min, e_max, n_max) plus a margin."""

    def __init__(self, bounds: tuple[float, float, float, float], obstacles: list[Obstacle], wind_dir_deg: float):
        e_min, n_min, e_max, n_max = bounds
        self.origin = (math.floor(e_min - MARGIN_M), math.floor(n_min - MARGIN_M))  # south-west corner
        self.cols = math.ceil(e_max + MARGIN_M) - self.origin[0]
        self.rows = math.ceil(n_max + MARGIN_M) - self.origin[1]
        self.wind_dir_deg = wind_dir_deg % 360
        self.factor = self._shelter(obstacles)  # [row, col]; NaN inside an obstacle

    def wind_chill_c(self, e: float, n: float, weather: Weather) -> float:
        """Wind chill at a spot; Ambient outside the grid or inside an obstacle."""
        col, row = math.floor((e - self.origin[0]) / CELL_M), math.floor((n - self.origin[1]) / CELL_M)
        factor = self.factor[row, col] if 0 <= row < self.rows and 0 <= col < self.cols else math.nan
        return wind_chill_c(weather.temp_c, weather.wind_ms * (1.0 if math.isnan(factor) else float(factor)))

    def wind_chill_values(self, weather: Weather) -> list[float | None]:
        """Every cell's wind chill to 0.1 °C, row-major from the south-west corner; None inside an obstacle."""
        grid = np.vectorize(wind_chill_c, otypes=[float])(weather.temp_c, weather.wind_ms * self.factor)
        grid[np.isnan(self.factor)] = np.nan  # above 10 °C wind_chill_c ignores the wind, and with it the NaN
        return [None if math.isnan(v) else v for v in np.round(grid, 1).ravel().tolist()]

    def _shelter(self, obstacles: list[Obstacle]) -> np.ndarray:
        # Obstacles upwind of the grid shelter it too: look as far out as the tallest building can reach
        margin = math.ceil(RECOVERY_HEIGHTS * max((o.height_m for o in obstacles), default=0.0) / CELL_M)
        margin = min(margin, math.ceil(RECOVERY_HEIGHTS * BUILDING_HEIGHT_M / CELL_M))
        reach = self._rasterise(obstacles, margin)  # metres of shelter reach per raster cell, 0 = none
        factor = np.ones((self.rows, self.cols))
        inside = reach[margin : margin + self.rows, margin : margin + self.cols] > 0
        if margin:
            e_mid, n_mid = self.origin[0] + self.cols / 2, self.origin[1] + self.rows / 2
            upwind = math.radians(self.wind_dir_deg + grid_north_deg(e_mid, n_mid))
            ux, uy = math.sin(upwind), math.cos(upwind)
            rows, cols = np.nonzero(~inside)
            x0, y0 = cols + margin + 0.5, rows + margin + 0.5  # cell centres in raster cells
            for k in range(1, margin + 1):
                if not len(rows):
                    break
                r = reach[(y0 + k * uy).astype(int), (x0 + k * ux).astype(int)]
                hit = r >= k
                factor[rows[hit], cols[hit]] = BEHIND_FACTOR + (1 - BEHIND_FACTOR) * (k - 0.5) / r[hit]
                rows, cols, x0, y0 = rows[~hit], cols[~hit], x0[~hit], y0[~hit]
        factor[inside] = np.nan
        return factor

    def _rasterise(self, obstacles: list[Obstacle], margin: int) -> np.ndarray:
        """Each obstacle's shelter reach (10 heights) in the cells it covers, over the grid plus `margin` cells."""
        height, width = self.rows + 2 * margin, self.cols + 2 * margin
        x0, y0 = self.origin[0] - margin, self.origin[1] - margin
        reach = np.zeros((height, width))
        for o in obstacles:
            a = np.array(o.edges, dtype=float).reshape(-1, 4) - [x0, y0, x0, y0]  # raster cells
            lo = max(math.floor(a[:, [1, 3]].min()), 0)
            hi = min(math.ceil(a[:, [1, 3]].max()), height)
            if lo >= hi:
                continue
            ys = np.arange(lo, hi) + 0.5
            ax, ay, bx, by = (a[:, i : i + 1] for i in range(4))
            edge, row = np.nonzero((ay > ys) != (by > ys))  # edges crossing each row's centre line
            x = ax[edge, 0] + (ys[row] - ay[edge, 0]) * (bx[edge, 0] - ax[edge, 0]) / (by[edge, 0] - ay[edge, 0])
            # Even-odd fill: a cell is inside once an odd number of crossings lie to its left
            flips = np.zeros((hi - lo, width + 1), dtype=np.int8)
            np.add.at(flips, (row, np.clip(np.floor(x - 0.5).astype(int) + 1, 0, width)), 1)
            covered = np.cumsum(flips, axis=1)[:, :width] % 2 == 1
            reach[lo:hi] = np.where(
                covered, np.maximum(reach[lo:hi], RECOVERY_HEIGHTS * o.height_m / CELL_M), reach[lo:hi]
            )
        return reach

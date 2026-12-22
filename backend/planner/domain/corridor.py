"""The grid of weather points behind the heatmap: a band of land around all the routes."""

from dataclasses import dataclass
from math import cos, floor, radians

from planner.domain.geometry import MILES_PER_DEGREE, Path, Point

SPACINGS = (6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 70, 80, 100)
BAND = 0.7  # half the width of the drawn band, as a share of the spacing

# Each node is one lookup against the weather service's free allowance of 600 a minute.
MAX_NODES = 150
MAX_NODES_LONG_TRIP = 250
LONG_TRIP_MILES = 1200


@dataclass(frozen=True)
class Corridor:
    """Nodes sit at (south + row * lat_step, west + col * lon_step)."""

    south: float
    west: float
    lat_step: float
    lon_step: float
    rows: int
    cols: int
    half_width_miles: float
    nodes: list[tuple[int, int]]  # (row, col)

    def point(self, node: tuple[int, int]) -> Point:
        return self.south + node[0] * self.lat_step, self.west + node[1] * self.lon_step


def build_corridor(paths: list[Path]) -> Corridor:
    """The finest grid that covers every route within the lookup allowance."""
    long_trip = min(path.total_miles for path in paths) > LONG_TRIP_MILES
    allowance = MAX_NODES_LONG_TRIP if long_trip else MAX_NODES
    for spacing in SPACINGS:
        corridor = _grid(paths, spacing)
        if len(corridor.nodes) <= allowance:
            break
    return corridor


def _grid(paths: list[Path], spacing: float) -> Corridor:
    line = [point for path in paths for point in path.every(spacing / 4)]
    lats, lons = [lat for lat, _ in line], [lon for _, lon in line]
    middle = round((min(lats) + max(lats)) / 10) * 5
    lat_step = spacing / MILES_PER_DEGREE
    lon_step = lat_step / cos(radians(middle))
    # Every trip uses the same fixed grid lines, so nearby trips reuse cached weather.
    south = (floor(min(lats) / lat_step) - 2) * lat_step
    west = (floor(min(lons) / lon_step) - 2) * lon_step
    rows = floor((max(lats) - south) / lat_step) + 3
    cols = floor((max(lons) - west) / lon_step) + 3

    # The browser blends the four nodes around each pixel, so every grid cell that the band
    # touches needs all four of its corners. The margin covers the road between two samples.
    reach = BAND + 0.13
    nodes = set()
    for lat, lon in line:
        y, x = (lat - south) / lat_step, (lon - west) / lon_step
        for dy in (-reach, 0, reach):
            for dx in (-reach, 0, reach):
                row, col = floor(y + dy), floor(x + dx)
                nodes |= {(row, col), (row, col + 1), (row + 1, col), (row + 1, col + 1)}
    return Corridor(south, west, lat_step, lon_step, rows, cols, BAND * spacing, sorted(nodes))

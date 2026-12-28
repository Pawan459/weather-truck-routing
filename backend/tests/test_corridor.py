from math import floor

from planner.domain.corridor import BAND, MAX_NODES, _box, _grid, build_corridor
from planner.domain.geometry import Path
from planner.services.weather import place_key


def route(*points, miles):
    count = len(points) - 1
    return Path(list(points), [miles * i / count for i in range(count + 1)], list(range(count + 1)))


TRIP = [
    route((39.7, -105), (40.5, -108), (40.8, -111.9), miles=400),
    route((39.7, -105), (39.0, -109), (40.8, -111.9), miles=430),
]


def test_every_cell_the_band_touches_has_weather_at_all_four_corners():
    grid = build_corridor(TRIP)
    nodes = set(grid.nodes)
    for path in TRIP:
        for lat, lon in path.every(3):
            y, x = (lat - grid.south) / grid.lat_step, (lon - grid.west) / grid.lon_step
            for dy in (-BAND, 0, BAND):
                for dx in (-BAND, 0, BAND):
                    row, col = floor(y + dy), floor(x + dx)
                    corners = {(row + r, col + c) for r in (0, 1) for c in (0, 1)}
                    assert corners <= nodes


def test_nodes_stay_inside_the_grid_and_the_allowance():
    grid = build_corridor(TRIP)
    assert len(grid.nodes) <= MAX_NODES
    assert all(0 <= row < grid.rows and 0 <= col < grid.cols for row, col in grid.nodes)


def test_trips_share_grid_lines_so_they_share_cached_weather():
    nearby = [route((39.75, -105.05), (40.5, -108), (40.8, -111.9), miles=400), TRIP[1]]
    a, b = _grid(TRIP, _box(TRIP), 20), _grid(nearby, _box(nearby), 20)
    places_a = {place_key(a.point(node)) for node in a.nodes}
    places_b = {place_key(b.point(node)) for node in b.nodes}
    assert len(places_a & places_b) > 0.9 * len(places_a)

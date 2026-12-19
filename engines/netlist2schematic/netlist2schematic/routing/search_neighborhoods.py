"""Conservative spatial prefilter for one immutable A* occupancy snapshot.

Each cell contains the obstacles which could matter anywhere in that cell
or within a half-cell of its boundary. A query uses exactly one bucket (no
double-counted crossings). Longer edges and extreme coordinates fall back to
the full scene. Only the existing geometric predicates decide legality.
"""
from collections import defaultdict
from math import floor, isfinite

FLAG = 'NETLIST2SCHEMATIC_RSI_SEARCH_INDEX'
MODE = 'local'
_CELL = 32
_MAX_REFERENCES = 100_000
_MAX_COORD = 1e12


class _Bucket:
    __slots__ = ('body_rects', 'cap_rects', 'fixed_segments', 'all_pins', 'topologies')

    def __init__(self):
        self.body_rects = []
        self.cap_rects = []
        self.fixed_segments = defaultdict(list)
        self.all_pins = defaultdict(list)
        self.topologies = {}

    def topology(self, owner, full):
        if owner not in self.topologies:
            # A perpendicular projection can be beyond the current edge.
            # Preserve ALL structural points when judging crossing clearance.
            self.topologies[owner] = dict(structure_points=full['structure_points'],
                                          junction_points=[], runs=[])
        return self.topologies[owner]


class _TooLarge(Exception):
    pass


class Neighborhoods:
    def __init__(self, scene, prepared):
        self._cells = {}
        self._empty = _Bucket()
        self._remaining = _MAX_REFERENCES
        spacing = scene.options.center_spacing
        quiet = scene.options.cross_clearance
        for component, rect in scene.body_rects:
            for cell in self._cover(rect[:2], rect[2:], 0):
                cell.body_rects.append((component, rect))
        for owner, rect in scene.cap_rects:
            for cell in self._cover(rect[:2], rect[2:], 0):
                cell.cap_rects.append((owner, rect))
        for owner, segments in scene.fixed_segments.items():
            for a, b in segments:
                for cell in self._cover(a, b, spacing):
                    cell.fixed_segments[owner].append((a, b))
        for owner, points in scene.all_pins.items():
            for point in points:
                for cell in self._cover(point, point, quiet):
                    cell.all_pins[owner].append(point)
        for owner, topology in prepared.topologies.items():
            for point in topology['junction_points']:
                for cell in self._cover(point, point, quiet):
                    cell.topology(owner, topology)['junction_points'].append(point)
            for a, b in topology['runs']:
                for cell in self._cover(a, b, max(spacing, quiet)):
                    cell.topology(owner, topology)['runs'].append((a, b))

    def _cover(self, a, b, clearance):
        # One extra unit covers inclusive rectangle edges and rounding.
        pad = clearance + _CELL / 2 + 1
        if not all(isfinite(x) and abs(x) <= _MAX_COORD for x in (*a, *b, pad)):
            raise _TooLarge
        x0, y0 = floor((min(a[0], b[0])-pad)/_CELL), floor((min(a[1], b[1])-pad)/_CELL)
        x1, y1 = floor((max(a[0], b[0])+pad)/_CELL), floor((max(a[1], b[1])+pad)/_CELL)
        self._remaining -= (x1-x0+1)*(y1-y0+1)
        if self._remaining < 0:
            raise _TooLarge
        for i in range(x0, x1+1):
            for j in range(y0, y1+1):
                key = i, j
                if key not in self._cells:
                    self._cells[key] = _Bucket()
                yield self._cells[key]

    def query(self, a, b):
        if abs(a[0]-b[0]) > _CELL or abs(a[1]-b[1]) > _CELL:
            return None
        x, y = (a[0]+b[0])/2, (a[1]+b[1])/2
        if not (abs(x) <= _MAX_COORD and abs(y) <= _MAX_COORD):
            return None
        return self._cells.get((floor(x/_CELL), floor(y/_CELL)), self._empty)


def build(scene, prepared):
    try:
        return Neighborhoods(scene, prepared)
    except _TooLarge:
        return None

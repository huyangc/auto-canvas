"""Detect pass-through runs beyond an outer row of source/emitter taps.

A common terminal can be a signal on a regulator. Its drawn spine helps
reading but does not make it an electrical power net.
"""
from collections import defaultdict
from math import inf

from netlist2schematic.routing.interior import Interior


def spines(scene):
    """Represent a geometrically unambiguous rim by its row of outward exits."""
    edges = defaultdict(list)
    extent = {-1: -inf, 1: -inf}
    for net, pins in scene.pins.items():
        for pin in pins:
            dy = pin.direction[1]
            if not dy or pin.pin not in ("S", "E"):
                continue
            x, y = pin.escape
            extent[dy] = max(extent[dy], dy*y)
            edges[net, dy, y].append(x)
    # Two aligned taps alone can be the inside of a differential pair.
    gap = 6 * scene.options.cross_clearance
    return tuple((net, dy, y, min(xs), max(xs))
                 for (net, dy, y), xs in edges.items()
                 if len(set(xs)) >= 3 and dy*y == extent[dy] and max(xs)-min(xs) >= gap)


def corridor(rims):
    """Use ordinary channels for other poses. Include a net's own pins."""
    top = min((y for _, side, y, _, _ in rims if side < 0), default=-inf)
    bottom = max((y for _, side, y, _, _ in rims if side > 0), default=inf)
    if not rims or top >= bottom:
        return None
    return Interior(top, bottom, -inf, inf, columns_first=True)


def spill(rims, sketch):
    """Count overlapping horizontal signal span outside each source spine.

    Split segments are additive. Do not charge an extension needed to
    reach an actual off-board terminal, or a line in a separate subcircuit.
    """
    scene = sketch.pose.scene
    lengths = defaultdict(float)
    for row, side, level, left, right in rims:
        for net, lines in sketch.paths:
            pins = scene.pins.get(net, ())
            if net == row or len(pins) < 2:
                continue
            limit = max(side*level, *(side*p.escape[1] for p in pins))
            for (a, y), (b, v) in lines:
                if y == v and side*y > limit:
                    lengths[row, net, side] += max(0, min(right, max(a, b))-max(left, min(a, b)))
    return lengths


def escapes(rims, baseline, trial):
    tolerance = 6 * trial.pose.scene.options.cross_clearance
    return any(length >= baseline.get(k, 0) + tolerance
               for k, length in spill(rims, trial).items())

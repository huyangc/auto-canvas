"""Equivalent finite-coordinate distance kernels for the routing hot path.

The reference min/max formulas remain in routing_rules and in final analysis.
These functions compute the same L-infinity distance between axis-aligned
bounds, without repeated builtin calls. They do not decide whether a crossing,
pin approach, fixed exit, or body intersection is legal.
"""

VERSION = 'direct-clearance-distance-v1'
FLAG = 'NETLIST2SCHEMATIC_RSI_CLEARANCE'
MODE = 'direct'


def point_segment_distance(point, a, b):
    low, high = (a[0], b[0]) if a[0] <= b[0] else (b[0], a[0])
    dx = low-point[0] if point[0] < low else point[0]-high if point[0] > high else 0
    low, high = (a[1], b[1]) if a[1] <= b[1] else (b[1], a[1])
    dy = low-point[1] if point[1] < low else point[1]-high if point[1] > high else 0
    return dx if dx >= dy else dy


def segment_distance(a, b, c, d):
    low, high = (a[0], b[0]) if a[0] <= b[0] else (b[0], a[0])
    other_low, other_high = (c[0], d[0]) if c[0] <= d[0] else (d[0], c[0])
    dx = low-other_high if other_high < low else other_low-high if high < other_low else 0
    low, high = (a[1], b[1]) if a[1] <= b[1] else (b[1], a[1])
    other_low, other_high = (c[1], d[1]) if c[1] <= d[1] else (d[1], c[1])
    dy = low-other_high if other_high < low else other_low-high if high < other_low else 0
    return dx if dx >= dy else dy

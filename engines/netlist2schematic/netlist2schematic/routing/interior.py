"""Geometry and travel prices for independent track searches.

The unrestricted solver remains admissible. The interior solver knows only
immutable terminal geometry and supply leads. The two solvers build trees independently
and share only mandatory port and module connections.
"""
from dataclasses import dataclass
from math import inf

from netlist2schematic.common.retained_strategies import strategy_mode

FLAG = 'NETLIST2SCHEMATIC_RSI_INTERIOR_ROUTING'
MODE = 'channels'


@dataclass(frozen=True)
class Interior:
    upper: float
    lower: float
    left: float
    right: float

    def limits(self, pins):
        # Never charge a net for reaching its own off-rail terminals.
        ys = [pin.escape[1] for pin in pins]
        return min(self.upper, min(ys)), max(self.lower, max(ys))

    def prices(self, pins, axes, clearance, target=None):
        low, high = self.limits(pins)
        xs, ys = axes
        # A long horizontal return beyond the power terminals is expensive.
        # Also price lateral escapes and backtracking beyond the terminal box,
        # so a solver cannot benefit from pushing the same loop to one side.
        horizontal = tuple(1.0 if low <= y <= high else 1.65 for y in ys)
        if target is not None:
            # One proposed trunk. A* can still leave the band or skip it
            # entirely if a legal tree cannot be grown there.
            horizontal = tuple(8.0 if q > 1 else (1.0 if y == target else 1.55)
                               for q, y in zip(horizontal, ys))
        vertical = tuple(1.0 if self.left <= x <= self.right else 1.325 for x in xs)
        extra = []
        for k, axis in enumerate(axes):
            tips = [p.escape[k] for p in pins]
            a, b = min(tips) - clearance, max(tips) + clearance
            extra.append(tuple(0.0 if a <= v <= b else 0.18 for v in axis))
        return horizontal, vertical, extra[0], extra[1]

    def distance(self, routes, scene):
        """Total chargeable travel, independent of collinear subdivisions."""
        outside = sides = 0
        for net, runs in routes:
            if len(scene.pins.get(net, ())) < 2:
                continue
            low, high = self.limits(scene.pins[net])
            for (x, y), (u, v) in runs:
                if y == v and not low <= y <= high:
                    outside += abs(x - u)
                if x == u and not self.left <= x <= self.right:
                    sides += abs(y - v)
        return outside, sides


def enabled():
    return strategy_mode(FLAG) == MODE


def plan(par, scene):
    if not scene.power_nets or scene.power_connections is not None:
        return None
    o = scene.options
    if o.grid_step != 2 or o.center_spacing < 6:
        return None
    xs = [p.escape[0] for pins in scene.pins.values() for p in pins]
    if not xs:
        return None
    top, bottom, ground = inf, -inf, -inf
    for net in scene.power_nets:
        symbol = par.power_marker_sym(net)
        if symbol == 'vee-port':
            continue
        for _, tip in scene.fixed_segments.get(net, ()):
            if symbol == 'vdd-port':
                top = min(top, tip[1])
            elif net.casefold().rstrip('!') == 'vss':
                bottom = max(bottom, tip[1])
            else:
                ground = max(ground, tip[1])
    for record in scene.negative_connections:
        bottom = max(bottom, record['anchor'][1])
    if bottom == -inf:
        bottom = ground
    top = -inf if top == inf else top
    bottom = inf if bottom == -inf else bottom
    if top >= bottom or (top == -inf and bottom == inf):
        return None
    lane = 3 * o.center_spacing
    return Interior(top, bottom, min(xs) - lane, max(xs) + lane)

"""Derive travel prices from the terminals, supply leads and device envelopes.

The compressed graph and channel grid build trees independently and share
only mandatory port and module connections. Both can use external exits.
"""
from dataclasses import dataclass
from itertools import pairwise
from math import inf
from statistics import median

from netlist2schematic.common.retained_strategies import strategy_mode
from netlist2schematic.routing.routing_rules import (
    check_deadline, on_segment, segment_distance, segment_hits_rect,
)

FLAG = 'NETLIST2SCHEMATIC_RSI_INTERIOR_ROUTING'
MODE = 'channels'


@dataclass(frozen=True)
class Interior:
    upper: float
    lower: float
    left: float
    right: float
    links: tuple = ()
    columns_first: bool = False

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
        outside_rate = 3.5 if self.columns_first else 1.65
        horizontal = tuple(1.0 if low <= y <= high else outside_rate for y in ys)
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

    def obstructed(self, routes, scene, deadline):
        """Adjacent equal-height supply contacts losing their clear approach.

        Predict only the innermost track, without claiming a shared rail exists.
        The ordinary power and lettering validators decide actual publication.
        """
        spacing = scene.options.center_spacing
        loss = 0
        for a, b in self.links:
            check_deadline(deadline, 'interior_supply_links')
            loss += any(segment_distance(a, b, p, q) < spacing
                        for net, runs in routes if net not in scene.power_nets for p, q in runs)
        return loss

    def exposure(self, routes, scene):
        """Count avoidable runs separately for each signal and each side."""
        sides, spans = 0, {}
        for net, runs in routes:
            if len(scene.pins.get(net, ())) < 2:
                continue
            low, high = self.limits(scene.pins[net])
            for (x, y), (u, v) in runs:
                if y == v and not low <= y <= high:
                    key = net, (-1 if y < low else 1)
                    spans[key] = spans.get(key, 0) + abs(x - u)
                if x == u and not self.left <= x <= self.right:
                    sides += abs(y - v)
        return (sum(spans.values()), sides), spans

    def distance(self, routes, scene):
        return self.exposure(routes, scene)[0]


def far_tracks(routes, scene):
    """Depth of long runs beyond each signal's own terminal rectangle.

    A circuit can lack a supply on one side, or its lowest ground can
    belong to an unrelated local block. A low rail exposure on its own
    does not rule out a large loop around the other side of that block.
    Count the total reach on each straight line, independent of cuts at
    junctions. Input comes from a validated, non-duplicated net tree.
    """
    depths = {}
    for net, runs in routes:
        pins = scene.pins.get(net, ())
        if len(pins) < 2:
            continue
        for axis in (0, 1):
            tips = [p[axis] for pin in pins for p in (pin.point, pin.escape)]
            lo, hi = min(tips), max(tips)
            lengths = {}
            for a, b in runs:
                u = a[axis]
                if u == b[axis] and not lo <= u <= hi:
                    lengths[u] = lengths.get(u, 0) + abs(a[1 - axis] - b[1 - axis])
            depths[net, axis] = max((max(lo - u, u - hi) for u, size in lengths.items()
                                    if size >= 6 * scene.options.cross_clearance), default=0)
    return depths


def deepened(before, after, clearance):
    """Protect the net even where its new return falls inside global rails."""
    return any(depth >= 8 * clearance and depth > before.get(k, 0) + clearance
               for k, depth in after.items())


def moved_return(before, after, tolerance):
    """Do not buy a lower total by sending another signal around the frame."""
    return any(length > before.get(key, 0) + tolerance for key, length in after.items())


def enabled():
    return strategy_mode(FLAG) == MODE


def lateral_access(scene, band, deadline=None):
    """Identify adjacent exits that can go around one symbol on either side.

    A short branch by a supply can break a common rail just to avoid a
    single crossing. Price leaving the band once per excursion, so that
    the search cannot avoid that price by choosing a narrower outer jog.
    Longer trunks compete separately on the channel grid.
    """
    offers = {}
    for net, pins in scene.pins.items():
        check_deadline(deadline, 'lateral_access')
        if len(pins) < 2:
            continue
        low, high = band.limits(pins)
        groups = {}
        for pin in pins:
            x, y = pin.escape
            if pin.direction[0] and min(y - low, high - y) <= 5 * scene.options.cross_clearance:
                groups.setdefault(y, set()).add(x)
        gaps = []
        for y, xs in groups.items():
            for left, right in pairwise(sorted(xs)):
                check_deadline(deadline, 'lateral_access')
                bodies = [r for _, r in scene.body_rects
                          if left < r[2] and right > r[0] and r[1] <= y <= r[3]]
                if len(bodies) != 1 or right - left > 2 * (bodies[0][2] - bodies[0][0]):
                    continue
                gaps.append((left, right, y))
        # A fanout buys access to its row once. Charging the entire
        # crossing premium at every terminal can split a single bias trunk
        # into a zigzag through several independent stacks.
        for left, right, y in gaps:
            for start, target in ((left, right), (right, left)):
                offers.setdefault((net, (start, y)), []).append(((target, y), low, high, len(gaps)))
    return offers


def approach(offers, net, start, tree, crossing, bend):
    """Share the price of one crossing and a short jog across potential passages."""
    for other, low, high, count in offers.get((net, start), ()):
        if any(on_segment(other, a, b) for a, b in tree):
            return low, high, (crossing + 3 * bend) / count
    return None


def _links(rows, top, bottom, scene, deadline):
    # Only vertical, like-named boundary taps can share a straight supply.
    sizes = [max(c - a, d - b) for _, (a, b, c, d) in scene.body_rects]
    if not sizes:
        return
    reach = 6 * median(sizes)
    for (net, side, y), xs in rows.items():
        if y != (top if side < 0 else bottom):
            continue
        lane = y + side * 2 * scene.options.grid_step
        for left, right in pairwise(sorted(set(xs))):
            check_deadline(deadline, 'supply_windows')
            if not scene.options.center_spacing <= right - left <= reach:
                continue
            a, b = (left, lane), (right, lane)
            if not any(segment_hits_rect(a, b, box) for _, box in scene.body_rects):
                yield a, b


def _supply_contacts(par, scene, rows, deadline):
    """Use terminal coordinates, never the elbows of a routed supply lead."""
    if scene.power_connections is not None:
        # Explicit paths are already normalized by build_scene. They don't
        # qualify as interchangeable vertical taps for shared rail planning.
        for record in scene.power_connections:
            check_deadline(deadline, 'directional_signal_limits')
            yield record['net'], record['symbol'], record['anchor'][1]
        return
    for net in sorted(scene.power_nets):
        check_deadline(deadline, 'signal_limits')
        symbol = par.power_marker_sym(net)
        if symbol == 'vee-port':
            continue
        side = -1 if symbol == 'vdd-port' else 1 if net.casefold().rstrip('!') == 'vss' else 0
        for start, tip in scene.fixed_segments.get(net, ()):
            if side and start[0] == tip[0] and (tip[1] - start[1]) * side > 0:
                rows.setdefault((net, side, tip[1]), []).append(tip[0])
            yield net, symbol, tip[1]
    for record in scene.negative_connections:
        yield record['net'], 'vee-port', record['anchor'][1]


def plan(par, scene, deadline=None):
    if not scene.power_nets:
        return None
    o = scene.options
    if o.grid_step != 2 or o.center_spacing < 6:
        return None
    xs = [p.escape[0] for pins in scene.pins.values() for p in pins]
    if not xs:
        return None
    top, bottom, ground = inf, -inf, -inf
    rows = {}
    for net, symbol, y in _supply_contacts(par, scene, rows, deadline):
        if symbol == 'vdd-port':
            top = min(top, y)
        elif symbol == 'vee-port' or net.casefold().rstrip('!') == 'vss':
            bottom = max(bottom, y)
        else:
            ground = max(ground, y)
    if bottom == -inf:
        bottom = ground
    top = -inf if top == inf else top
    bottom = inf if bottom == -inf else bottom
    if top >= bottom or (top == -inf and bottom == inf):
        return None
    lane = 3 * o.center_spacing
    return Interior(top, bottom, min(xs) - lane, max(xs) + lane,
                    tuple(_links(rows, top, bottom, scene, deadline)))

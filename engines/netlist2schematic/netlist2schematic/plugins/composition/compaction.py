"""A separable compaction of both routed trees and their physical symbols.

A conductor normal to the direction of movement is one variable all the
way through a T. A terminal always carries its symbol. Shortest paths on
available slack ensure obstacles move first when a channel is tightened.
No optimization trial is trusted before complete independent verification.
"""

from collections import defaultdict
from heapq import heapify, heappop, heappush
from math import floor, hypot
from statistics import mean

from netlist2schematic.routing.routing_rules import (
    build_scene,
    canonical_topology,
    check_deadline,
)
from netlist2schematic.routing.sa_routing import (
    RoutingValidationError,
    validate_final_routes,
)

from .geometry import placement, snap

VERSION = "channel-slack-1"


def spine(pl, m, i):
    if i in m.gates:
        return pl.pin_world(i, "D" if "D" in m.nodes[i] else "C")[0]
    return pl.pos_of(i)[0]


class Slack:
    """Difference bounds for the translation of pins, segments and symbols.

    For each ordered edge i→j, the rightward movement of i minus that of
    j must not exceed the free space. Given an ideal displacement schedule,
    propagate available *leftward* travel, repeat in reverse, and average.
    Equal track coordinates are kept equal by two zero-weight constraints.
    """

    def __init__(self, axis):
        self.axis = axis
        self.distances = defaultdict(dict)
        self.values = defaultdict(list)
        self.features = []

    def allow(self, i, j, maxdiff):
        if i == j:
            return
        mass = self.distances[i]
        mass[j] = min(max(0, floor(maxdiff / 2) * 2), mass.get(j, float("inf")))

    def tie(self, i, j):
        self.allow(i, j, 0)
        self.allow(j, i, 0)

    def box(self, kind, ref, n, rect):
        k = self.axis
        self.features.append((rect[k], rect[k + 2], rect[1 - k], rect[3 - k], kind, n, ref, ref))

    def rail(self, kind, a, b, n, ia, ib):
        k = self.axis
        l, r = a[k], b[k]
        if l > r:
            l, r = r, l
            ia, ib = ib, ia
        u, v = sorted((a[1 - k], b[1 - k]))
        self.features.append((l, r, u, v, kind, n, ia, ib))

    def limit(self, deadline, spacing=12, pad=8):
        features = sorted(self.features, key=lambda c: c[0])
        for pos, (a, b, c, d, kind, n, l, r) in enumerate(features):
            if pos % 16 == 0:
                check_deadline(deadline, "track_slack")
            for j in range(pos + 1, len(features)):
                g, h, u, v, other, m, p, q = features[j]
                dy = max(c - v, u - d)
                line = kind == "line" and other == "line"
                distance = spacing if line else pad
                if line and n == m:
                    distance = 4
                if dy >= distance:
                    continue
                if b <= g:
                    self.allow(r, p, g - b - distance)
                # A crossing must stay in the same two straight spans.
                elif line and n != m and dy <= 0 and g == h and a < g < b:
                    self.allow(l, p, g - a - spacing)
                    self.allow(p, r, b - g - spacing)

    def solve(self, contraction):
        coords = {k: mean(v) for k, v in self.values.items()}
        lo, hi = min(coords.values()), max(coords.values())

        def approach(rev):
            a = self.distances
            if rev:
                a = defaultdict(dict)
                for i, ns in self.distances.items():
                    for k, d in ns.items():
                        a[k][i] = d
            values = {k: contraction * ((hi - v) if rev else (v - lo)) for k, v in coords.items()}
            todo = [(v, i, k) for i, (k, v) in enumerate(values.items())]
            heapify(todo)
            seq = len(todo)
            while todo:
                v, _, i = heappop(todo)
                if values[i] < v:
                    continue
                for j, slack in a.get(i, {}).items():
                    if values[j] > v + slack:
                        values[j] = v + slack
                        heappush(todo, (v + slack, seq, j))
                        seq += 1
            return values

        left, right = approach(False), approach(True)
        delta = {i: snap((right[i] - left[i]) / 2) for i in coords}
        return delta


def tension(m, pl, nets, index, scene, segments, axis, deadline):
    c = Slack(axis)
    options = scene.options
    groups = {}
    for i, b in scene.body_rects:
        x = spine(pl, m, i) if axis == 0 else pl.pos_of(i)[1]
        c.values[i].append(x)
        if x in groups:
            c.tie(groups[x], i)
        groups[x] = i
        c.box("body", i, "", b)
    # A device reserves horizontal room for one nearby name. Where the
    # old track was already tighter, constrain further contraction only.
    for i in range(len(m.comps)):
        loc = pl.pos_of(i)
        for j in range(i):
            target = pl.pos_of(j)
            if abs(loc[1 - axis] - target[1 - axis]) > 68:
                continue
            reserve = (105 if i in m.gates or j in m.gates else 90) if axis == 0 else 94
            diff = loc[axis] - target[axis]
            c.allow(*((j, i) if diff > 0 else (i, j)), abs(diff) - reserve)
    for i, (net, rect) in zip(scene.marker_components, scene.marker_rects):
        c.box("mark", i, net, rect)
    for net in scene.power_nets:
        for pin in nets[net]:
            i = index[pin[0]]
            p = tuple(pl.pin_world(i, pin[1]))
            for a, b in scene.fixed_segments[net]:
                if p == a or p == b:
                    c.rail("line", a, b, net, i, i)
    # Keep a consistent order of actual device columns and occupied tiers,
    # including where distinct symbols are vertically staggered.
    columns = sorted(groups)
    for l, r in zip(columns, columns[1:]):
        c.allow(groups[l], groups[r], r - l - 12)
    for net, pins in scene.pins.items():
        for p in pins:
            key = (net, p.point)
            c.tie(key, p.component)
            c.values[key].append(p.point[axis])
            c.rail("line", p.point, p.escape, net, p.component, p.component)
    for net, parts in segments:
        for a, b in parts:
            ka = (net, a)
            kb = (net, b)
            c.values[ka].append(a[axis])
            c.values[kb].append(b[axis])
            if a[axis] == b[axis]:
                c.tie(ka, kb)
            else:
                lhs, rhs = (a, b) if a[axis] < b[axis] else (b, a)
                margins = [
                    max(
                        [
                            0,
                            *[
                                abs(p.escape[axis] - p.point[axis])
                                for p in scene.pins[net]
                                if p.point == pos
                            ],
                        ]
                    )
                    for pos in (lhs, rhs)
                ]
                c.allow((net, lhs), (net, rhs), rhs[axis] - lhs[axis] - max(8, sum(margins)))
            c.rail("line", a, b, net, ka, kb)
    c.limit(deadline, max(options.cross_clearance, options.center_spacing + 3))
    return c


def tighten(par, m, pl, nets, index, session, options, deadline, rates=(0.235, 0.14)):
    # Specialized input. Never re-interpret a layout with relocated power symbols.
    if any(v.get("fixed") for v in m.comps) or getattr(pl, "power_connections", None) is not None:
        return
    if options.grid_step != 2 or "vee-port" in {par.power_marker_sym(n) for n in m.rails}:
        return
    check_deadline(deadline, "track_slack")
    parts = session[0]
    # Only accepted candidates from the track router enter this stage.
    if not parts or not m.comps:
        return
    scene = build_scene(par, nets, pl, index, options, deadline)
    canonical = [
        (n, canonical_topology(r, scene.all_pins[n], deadline=deadline)["segments"])
        for n, r in parts
    ]
    if sum(map(lambda s: len(s[1]), canonical)) > 400:
        return
    for rate in rates:
        trial = pl
        traces = canonical
        for axis in (0, 1):
            frame = scene if not axis else build_scene(par, nets, trial, index, options, deadline)
            c = tension(m, trial, nets, index, frame, traces, axis, deadline)
            delta = c.solve(rate)

            def move(key, point):
                a, b = point
                return (a + delta[key], b) if axis == 0 else (a, b + delta[key])

            loc = {i: (*move(i, trial.pos_of(i)), o) for i, o in enumerate(trial.orient)}
            trial = placement(par, m.comps, loc)
            traces = [
                (n, [(move((n, p), p), move((n, q), q)) for p, q in seq]) for n, seq in traces
            ]
        if len(trial.comp_at) != len(m.comps):
            continue
        try:
            normalized = validate_final_routes(
                par, nets, trial, index, traces, options=options, deadline=deadline
            )
        except RoutingValidationError:
            continue
        if normalized[1]["wirelength"] < session[1]["wirelength"] * 0.99 and all(
            normalized[1][k] <= session[1][k] for k in ("bends", "crossings")
        ):
            normalized[2]["router"] = VERSION
            yield trial, normalized


def label_risk(pl, index, labels):
    """Report reader ambiguities on actual rendered text, not estimated slots."""
    centers = {name: pl.pos_of(i) for name, i in index.items()}
    names = set()
    ambiguous = far = 0
    for item in labels:
        if item["kind"] != "component":
            continue
        name = item["component"]
        if name not in centers or name in names:
            return None
        names.add(name)
        x1, y1, x2, y2 = item["bounds"]
        x, y = (x1 + x2) / 2, (y1 + y2) / 2
        own = hypot(x - centers[name][0], y - centers[name][1])
        nearest = min(hypot(x - a, y - b) for a, b in centers.values())
        ambiguous += int(own > nearest + 3)
        far += int(own > 65)
    if names != centers.keys():
        return None
    return dict(names=len(names), ambiguous=ambiguous, far=far)

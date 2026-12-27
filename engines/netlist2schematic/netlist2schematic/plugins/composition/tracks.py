"""Rectilinear routing on two heading planes with explicit turn and crossing masks.

A point can be usable for straight travel but unavailable for a turn or branch.
All proposed trees go through the independent native validator before selection.
"""

import itertools
from bisect import bisect_left, bisect_right
from heapq import heappop, heappush
from time import perf_counter

from netlist2schematic.routing.interior import approach, lateral_access
from netlist2schematic.routing.supply_ink import mark_gaps
from netlist2schematic.routing.routing_rules import (
    canonical_topology,
    check_deadline,
    on_segment,
)
from netlist2schematic.routing.sa_routing import (
    RoutingValidationError,
    validate_final_routes,
)


def _turn_bounds(offsets, sides, axis, bend_cost):
    """Lower bound on orthogonal travel plus unavoidable turns for this heading.

    With no orthogonal displacement, an incompatible goal axis still costs
    one turn. Outside the goal strip we must turn into the strip and may
    also need to turn back. The final axis mismatch is charged at a goal.
    """
    straight = 0 if axis in sides else bend_cost
    across = bend_cost if 1 - axis in sides else 2 * bend_cost
    return [d + (across if d else straight) for d in offsets]


class Tracks:
    def __init__(self, scene, *, interior=None, landings=False, preferred=None, transverse=False):
        self.interior = interior
        self.preferred = preferred
        self.transverse = transverse
        self.access = None
        self.costs = {}
        self.scene = scene
        # Each step is smaller than the diameter of any clearance obstacle.
        # Include the exact terminal axes and the first point outside the halo.
        self.axes = []
        for k in (0, 1):
            coords = {v[k] for ps in scene.pins.values() for p in ps for v in p.stub}
            lo, hi = int(scene.bounds[k]) - 60, int(scene.bounds[k + 2]) + 60
            if hi - lo > 10 * scene.options.max_nodes:
                self.n = scene.options.max_nodes + 1
                return
            coords.update(range(lo // 10 * 10, hi + 10, 10))
            for v in list(coords - set(range(lo // 10 * 10, hi + 10, 10))):
                coords.update((v - 12, v + 12))
            if landings:
                clearance = scene.options.cross_clearance
                for ps in scene.pins.values():
                    for p in ps:
                        coords.update((p.escape[k] - clearance, p.escape[k] + clearance))
                for _, box in scene.body_rects:
                    g = scene.options.grid_step
                    coords.update((box[k] - g, box[k + 2] + g))
            if k and preferred:
                coords.add(preferred.y)
            self.axes.append(sorted(coords))
        self._build_planes(scene)

    def _build_planes(self, scene):
        """Share exact obstacles and landing geometry with local tree repair."""
        self.x, self.y = self.axes
        self.w = len(self.x)
        self.n = self.w * len(self.y)
        if self.n > scene.options.max_nodes:
            return
        self.lookup = [{x: i for i, x in enumerate(axis)} for axis in self.axes]
        self.bodies = bytearray(self.n)
        for _, box in scene.body_rects:
            self.paint(self.bodies, box, 0, closed=True)
        caps = getattr(scene, 'cap_rects', ())
        for _, box in caps:
            self.paint(self.bodies, box, 0, closed=True)
        self.ink_edges = mark_gaps(self.x, self.y, caps)

    def paint(self, plane, box, radius, closed=False):
        left, right = (bisect_left, bisect_right) if closed else (bisect_right, bisect_left)
        x = left(self.x, box[0] - radius)
        end = right(self.x, box[2] + radius)
        if end <= x:
            return
        row = b"\x01" * (end - x)
        for j in range(left(self.y, box[1] - radius), right(self.y, box[3] + radius)):
            p = self.w * j + x
            plane[p : p + len(row)] = row

    def position(self, p):
        return self.lookup[0][p[0]] + self.w * self.lookup[1][p[1]]

    def point(self, i):
        return self.x[i % self.w], self.y[i // self.w]

    def masks(self, net, trees):
        o = self.scene.options
        fixed = self.bodies.copy()
        for other, runs in self.scene.fixed_segments.items():
            if other != net:
                for a, b in runs:
                    self.paint(fixed, bounds(a, b), o.center_spacing)
        for other, points in self.scene.all_pins.items():
            if other != net:
                for p in points:
                    self.paint(fixed, p + p, o.cross_clearance)
        for topo in trees.values():
            for p in topo["structure_points"]:
                self.paint(fixed, p + p, o.cross_clearance)
        blocked = [fixed.copy(), fixed.copy()]
        no_turn = fixed
        toll = [bytearray(self.n), bytearray(self.n)]
        for topo in trees.values():
            for a, b in topo["runs"]:
                axis = int(a[0] == b[0])
                box = bounds(a, b)
                self.paint(blocked[axis], box, o.center_spacing)
                self.paint(no_turn, box, o.cross_clearance)
                self.paint(toll[1 - axis], box, 0, closed=True)
        return blocked, no_turn, toll

    def join(self, pin, tree, masks, deadline):
        # Opposing fixed stubs may meet inside the no-turn zone. This
        # joins the same net without adding copper or changing either stub.
        # The complete tree still has to pass the independent validator.
        if any(on_segment(pin.escape, a, b) for a, b in tree):
            return []
        blocked, no_turn, toll = masks
        w, n, o = self.w, self.n, self.scene.options
        start = self.position(pin.escape)
        goals = {}
        for a, b in tree:
            axis = int(a[0] == b[0])
            u, v = sorted((self.position(a), self.position(b)))
            for p in range(u, v + 1, w if axis else 1):
                if not no_turn[p]:
                    goals[p] = axis
        if not goals:
            return None
        if start in goals:
            return []
        begin = start + int(pin.direction[1] != 0) * n
        if blocked[begin // n][start]:
            return None
        xl, xr = min(i % w for i in goals), max(i % w for i in goals)
        yt, yb = min(i // w for i in goals), max(i // w for i in goals)
        hx = [max(self.x[xl] - x, x - self.x[xr], 0) for x in self.x]
        hy = [max(self.y[yt] - y, y - self.y[yb], 0) for y in self.y]
        sides = set(goals.values())
        bend, crossing = o.bend_cost, o.crossing_cost
        rates = band = None
        if getattr(self, "interior", None):
            if pin.net not in self.costs:
                lane = max(o.center_spacing * 3, o.cross_clearance * 2)
                preferred = self.preferred
                target = preferred.y if preferred and preferred.net == pin.net else None
                self.costs[pin.net] = self.interior.prices(
                    self.scene.pins[pin.net], self.axes, lane, target
                )
            rates = self.costs[pin.net]
            # Explore a different trade-off, charged in the same units.
            # Orthogonal distance remains an admissible lower bound.
            bend = o.bend_cost * (4 / 3)
            crossing = o.crossing_cost * (2 / 3)
            if self.transverse:
                # A long lateral connection crosses many independent stacks.
                # Price crossings midway between ordinary and interior rates.
                crossing = (o.crossing_cost + crossing) * .5
            elif self.interior.columns_first:
                # Keep long runways usable for branches in other columns.
                bend, crossing = o.bend_cost * 1.25, o.crossing_cost * .75
            if self.access is None:
                self.access = lateral_access(self.scene, self.interior, deadline)
            band = approach(self.access, pin.net, pin.escape, tree, crossing, bend)
        horizontal = _turn_bounds(hy, sides, 0, bend)
        vertical = _turn_bounds(hx, sides, 1, bend)
        queue = [(0, 0, begin)]
        dist, parent = {begin: 0}, {}
        best, target = float("inf"), None
        operations = 0
        while queue:
            estimate, cost, code = heappop(queue)
            if estimate >= best:
                break
            if cost != dist[code]:
                continue
            operations += 1
            if operations % 256 == 0:
                check_deadline(deadline, "composition_track_search")
            if operations > o.max_expansions:
                return None
            axis, i = divmod(code, n)
            if i in goals:
                final = cost + (goals[i] != axis) * bend
                if final < best:
                    best, target = final, code
                continue
            y, x = divmod(i, w)
            for k in (axis, 1 - axis):
                turning = axis != k
                if turning and (no_turn[i] or blocked[k][i]):
                    continue
                base = cost + (bend if turning else 0)
                coord, pos, step = (self.y, y, w) if k else (self.x, x, 1)
                for delta in (-1, 1):
                    if code == begin and delta * pin.direction[k] < 0:
                        continue
                    q = pos + delta
                    if q < 0 or q >= len(coord):
                        continue
                    j = i + delta * step
                    if blocked[k][j] or (self.ink_edges and (i, j) in self.ink_edges):
                        continue
                    length = abs(coord[q] - coord[pos])
                    if rates:
                        # Price each undirected step identically from either end.
                        extra = rates[2 + k]
                        length *= rates[k][x if k else y] + .5 * (extra[pos] + extra[q])
                    value = base + length + crossing * toll[k][j]
                    if (band and k and band[0] <= coord[pos] <= band[1]
                            and not band[0] <= coord[q] <= band[1]):
                        value += band[2]
                    state = j + k * n
                    if value >= dist.get(state, 1e30):
                        continue
                    dist[state], parent[state] = value, code
                    bound = hy[q] + vertical[x] if k else hx[q] + horizontal[y]
                    heappush(queue, (value + bound, value, state))
        if target is None:
            return None
        path = []
        while True:
            p = self.point(target % n)
            if len(path) > 1 and any(p[k] == path[-1][k] == path[-2][k] for k in (0, 1)):
                path.pop()
            path.append(p)
            if target == begin:
                return list(itertools.pairwise(path))
            target = parent[target]

    def route(self, order, deadline, *, seeds=None, root=None):
        complete = {
            net: canonical_topology(lines, self.scene.all_pins[net], deadline=deadline)
            for net, lines in (seeds or {}).items()
        }
        for net in order:
            check_deadline(deadline, "composition_track_net")
            pins = sorted(self.scene.pins[net], key=lambda p: p.point)
            # Prioritize shared vertical signal spines over control stubs.
            pins = sorted(pins, key=lambda p: -sum(other.point[0] == p.point[0] for other in pins))
            if root is not None:
                pins.sort(key=lambda p: p.point != root)
            tree = [pins.pop(0).stub]
            if pins:
                masks = self.masks(net, complete)
                while pins:
                    pin = min(pins, key=lambda p: min(distance(p.escape, a, b) for a, b in tree))
                    pins.remove(pin)
                    path = self.join(pin, tree, masks, deadline)
                    if path is None:
                        return None, net
                    tree.append(pin.stub)
                    tree.extend(path)
            topo = canonical_topology(tree, self.scene.all_pins[net], deadline=deadline)
            # Avoid introducing a ring or a nonterminal leaf when branches meet.
            adj = topo["adjacency"]
            if len(topo["segments"]) >= len(adj) or any(
                len(v) == 1 and p not in topo["pin_points"]
                for p, v in adj.items()
                if len(self.scene.pins[net]) > 1
            ):
                return None, net
            complete[net] = topo
        return [(key, t["segments"]) for key, t in complete.items()], None


def bounds(a, b):
    return min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])


def distance(p, a, b):
    l, t, r, d = bounds(a, b)
    return max(l - p[0], p[0] - r, 0) + max(t - p[1], p[1] - d, 0)


def solve(par, nets, pl, index, scene, deadline, long_first=False):
    started = perf_counter()
    opts = scene.options
    if opts.grid_step != 2 or opts.center_spacing < 6 or not scene.pins:
        return None
    tracks = Tracks(scene)
    if tracks.n > opts.max_nodes:
        return None

    order = track_order(scene, long_first)
    for _ in range(2):
        paths, failed = tracks.route(order, deadline)
        if paths is not None:
            try:
                routes, metrics, validation = validate_final_routes(
                    par, nets, pl, index, paths, options=opts, deadline=deadline
                )
            except RoutingValidationError:
                return None
            validation["router"] = "column-tracks-v1"
            validation["routing_seconds"] = round(perf_counter() - started, 6)
            return routes, metrics, validation
        if order[0] == failed:
            break
        order.remove(failed)
        order.insert(0, failed)
    return None


def track_order(scene, long_first, seeds=()):
    def key(net):
        pins = scene.pins[net]
        span = sum(max(p.point[k] for p in pins) - min(p.point[k] for p in pins) for k in (0, 1))
        return (
            (-len(pins), -span) if long_first else (span / max(1, len(pins) - 1), -len(pins)),
            sorted(p.point for p in pins),
        )

    return sorted((net for net in scene.pins if net not in seeds), key=key)

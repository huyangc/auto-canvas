"""A small, bounded grid for reconnecting existing parts of one signal tree.

The composition router already distinguishes a straight crossing from a
legal turn. Reuse its masks. Here each source and target can occupy many
grid points along an existing wire, rather than a single terminal.
"""
from __future__ import annotations

from heapq import heappop, heappush
from itertools import pairwise
from math import ceil, floor

from netlist2schematic.plugins.composition.tracks import Tracks
from netlist2schematic.routing.routing_rules import _inflate, check_deadline, segment_hits_rect


class InteriorGrid(Tracks):
    def __init__(self, scene, net, limits, routes, points, deadline):
        self.scene = scene
        self.axes = []
        self.n = 0
        o = scene.options
        # Include exact contact and crossing coordinates. The uniform fill
        # prevents jumping over a spacing obstacle between successive nodes.
        spacing = o.center_spacing
        padding = 10 * o.cross_clearance
        for axis in (0, 1):
            coords = {point[axis] for point in points}
            lo, hi = min(coords) - padding, max(coords) + padding
            if axis == 1:
                lo = max(lo, limits.get(-1, lo))
                hi = min(hi, limits.get(1, hi))
            if hi <= lo or hi - lo > min(o.max_nodes, 1000) * spacing:
                return
            for _, rect in scene.body_rects:
                coords.update((rect[axis] - o.grid_step, rect[axis + 2] + o.grid_step))
            for data in (routes, scene.fixed_segments):
                for other, segments in data.items():
                    check_deadline(deadline, 'supply_corridor_axes')
                    if other == net:
                        continue
                    for a, b in segments:
                        if a[axis] == b[axis]:
                            v = a[axis]
                            coords.update((v, v - spacing, v + spacing,
                                          v - o.cross_clearance, v + o.cross_clearance))
            coords.update(i * spacing for i in range(ceil(lo / spacing), floor(hi / spacing) + 1))
            self.axes.append(sorted(v for v in coords if lo <= v <= hi))
        if not all(self.axes) or len(self.axes[0]) * len(self.axes[1]) > min(o.max_nodes, 70_000):
            return
        self._build_planes(scene)
        # Ordinary routing permits a signal in the generous marker halo.
        # A new shortcut must still miss the symbol's actual ink.
        self.glyphs = [_inflate(box, o.wire_width / 2 - o.halo)
                       for _, box in scene.marker_rects]
        for box in self.glyphs:
            self.paint(self.bodies, box, 0, closed=True)

    def contacts(self, segments, points, no_turn):
        """Connect on real retained lines, including inside a straight run."""
        result = set()
        for a, b in segments:
            if any(p[1] < self.y[0] or p[1] > self.y[-1] for p in (a, b)):
                continue
            vertical = a[0] == b[0]
            start, end = sorted((self.position(a), self.position(b)))
            result.update(i for i in range(start, end + 1, self.w if vertical else 1)
                          if not no_turn[i])
        for p in points:
            if self.y[0] <= p[1] <= self.y[-1]:
                i = self.position(p)
                if not no_turn[i]:
                    result.add(i)
        return result

    def _trace(self, state, parents):
        chain = []
        while True:
            p = self.point(state % self.n)
            if len(chain) > 1 and any(chain[-2][k] == chain[-1][k] == p[k] for k in (0, 1)):
                chain.pop()
            chain.append(p)
            if state not in parents:
                return list(pairwise(chain))
            state = parents[state]

    def link(self, starts, goals, masks, ceiling, deadline):
        """Join the nearest disconnected piece, charging bends and crossings."""
        blocked, no_turn, toll = masks
        n, w, o = self.n, self.w, self.scene.options
        gx = [p % w for p in goals]
        gy = [p // w for p in goals]
        x1, x2 = self.x[min(gx)], self.x[max(gx)]
        y1, y2 = self.y[min(gy)], self.y[max(gy)]
        hx = [max(x1 - x, x - x2, 0) for x in self.x]
        hy = [max(y1 - y, y - y2, 0) for y in self.y]
        queue, distance, parents = [], {}, {}
        for i in sorted(starts):
            for k in (0, 1):
                if not blocked[k][i]:
                    state = i + k * n
                    distance[state] = 0
                    heappush(queue, (hx[i % w] + hy[i // w], 0, state))
        # This local queue may try a clean crossing at lower cost than the
        # primary router. The caller enforces final density and length limits.
        crossing_cost = max(o.bend_cost, o.crossing_cost / 3)
        limit = min(o.max_expansions, 14_000)
        steps = 0
        while queue:
            estimate, cost, state = heappop(queue)
            if distance[state] != cost:
                continue
            steps += 1
            if steps % 128 == 0:
                check_deadline(deadline, 'supply_corridor_search')
            if steps > limit or estimate > ceiling:
                return None
            axis, i = divmod(state, n)
            if i in goals:
                return self._trace(state, parents), goals[i]
            y, x = divmod(i, w)
            for k in (axis, 1 - axis):
                turning = k != axis
                if turning and (no_turn[i] or blocked[k][i]):
                    continue
                base = cost + o.bend_cost * turning
                coords, pos, step = (self.y, y, w) if k else (self.x, x, 1)
                for delta in (-1, 1):
                    q = pos + delta
                    if q < 0 or q >= len(coords):
                        continue
                    j = i + delta * step
                    if blocked[k][j] or j in starts:
                        continue
                    value = base + abs(coords[q] - coords[pos]) + crossing_cost * toll[k][j]
                    other = j + k * n
                    if value >= distance.get(other, 1e30):
                        continue
                    bound = value + (hy[q] + hx[x] if k else hx[q] + hy[y])
                    if bound > ceiling:
                        continue
                    distance[other], parents[other] = value, state
                    heappush(queue, (bound, value, other))
        return None


def reconnect(scene, net, routes, limits, forest, islands, occupancy, crossings, ceiling, deadline):
    points = {p for island in islands for p in island}
    board = InteriorGrid(scene, net, limits, routes, points, deadline)
    if not board.n:
        return None
    masks = board.masks(net, {name: top for name, top in occupancy.items() if name != net})
    for first, second, point in crossings:
        if net not in (first, second):
            for blocked in masks[0]:
                board.paint(blocked, point + point, 2 * scene.options.cross_clearance)
    groups = [board.contacts([(a, b) for a, b in forest if a in island], island, masks[1])
              for island in islands]
    if not all(groups):
        return None
    groups.sort(key=len)
    starts = groups.pop()
    joined = list(forest)
    while groups:
        check_deadline(deadline, 'supply_corridor_search')
        goals = {point: index for index, group in enumerate(groups) for point in group}
        result = board.link(starts, goals, masks, ceiling, deadline)
        if result is None:
            return None
        path, target = result
        if any(segment_hits_rect(a, b, box) for a, b in path for box in board.glyphs):
            return None
        joined.extend(path)
        starts.update(groups.pop(target))
        starts.update(board.contacts(path, (), masks[1]))
    return joined

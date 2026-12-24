"""Choose a common rail for neighbouring branches of a *signal* tree.

A free chain optimizer stops at a junction. Here several incident chains are
replaced simultaneously. The graph outside the cut, including all fixed pin
stubs, stays in the drawing. Neither symbols nor other signals move.
"""
from collections import defaultdict
from time import perf_counter

from netlist2schematic.postprocess.simplify_routes import _anchors, _covered, _covers_fixed
from netlist2schematic.routing.routing_rules import (
    build_scene, canonical_topology, check_deadline, intersection,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes


def _edge(a, b):
    return (a, b) if a < b else (b, a)


def _join_segments(terminals, axis, offset):
    feet = []
    for point in terminals:
        foot = (offset, point[1]) if axis == 0 else (point[0], offset)
        if foot != point:
            yield _edge(point, foot)
        feet.append(foot)
    if min(feet) != max(feet):
        yield min(feet), max(feet)


def _stars(tree, anchors, fixed, deadline):
    """Cut at stubs, then consider one fork, two adjacent forks and entire fans."""
    free = defaultdict(set)
    for a, b in tree['segments']:
        if not _covered((a, b), fixed):
            free[a].add(b)
            free[b].add(a)
    branches = {p for p in free if p not in anchors and len(free[p]) > 2}
    hubs = sorted(branches | {p for p in anchors if len(free.get(p, ())) >= 2})
    arms = defaultdict(dict)
    for p in hubs:
        for first in sorted(free[p]):
            check_deadline(deadline, 'fan_paths')
            last, point = p, first
            edges = {_edge(last, point)}
            while point not in anchors and len(free[point]) == 2:
                nxt, = free[point] - {last}
                last, point = point, nxt
                edges.add(_edge(last, point))
            arms[p][point] = edges
    seen = set()
    grouped = set()
    for first in hubs:
        cluster = {first}
        groups = [{first}]
        for other in sorted(arms[first]):
            if other in branches and (first not in branches or first < other):
                groups.append({first, other})
        if first in branches and first not in grouped:
            queue = [first]
            while queue:
                for other in arms[queue.pop()]:
                    if other in branches and other not in cluster:
                        cluster.add(other)
                        queue.append(other)
            grouped.update(cluster)
            if len(cluster) > 2:
                groups.append(cluster)
        for group in groups:
            tips = group & anchors
            removed = set()
            for p in group:
                for end, wire in arms[p].items():
                    if end not in group:
                        tips.add(end)
                    removed.update(wire)
            key = frozenset(removed)
            if 3 <= len(tips) <= 12 and key not in seen:
                seen.add(key)
                yield sorted(tips), removed


def _measure(t):
    bends = 0
    for p, neighbours in t["adjacency"].items():
        if len(neighbours) == 2:
            a, b = neighbours
            bends += (p[0] == a[0]) != (p[0] == b[0])
    length = sum(b[0]-a[0]+b[1]-a[1] for a, b in t['runs'])
    return length, bends


def _crossings(net, runs, other):
    return {(name, pt) for a, b in runs for name, t in other.topologies.items() if name != net
            for c, d in t['runs'] if (pt := intersection(a, b, c, d)) is not None}


def _proposals(scene, net, segments, occupied, deadline):
    anchors = _anchors(scene, net)
    tree = canonical_topology(segments, anchors, deadline)
    if (len(tree['segments']) != len(tree['adjacency'])-1 or len(tree['segments']) > 96
            or not _covers_fixed(scene, net, segments, deadline)):
        return
    old = occupied.topologies[net]
    before, turns = _measure(old)
    if not turns:
        return
    fixed = canonical_topology(scene.fixed_segments.get(net, ()), deadline=deadline)['runs']
    old_x = _crossings(net, old["runs"], occupied)
    seen = {tuple(old['runs'])}
    clear = {edge: True for edge in old["runs"]}
    for tips, removed in _stars(tree, anchors, fixed, deadline):
        kept = [edge for edge in tree["segments"] if edge not in removed]
        cost = sum(b[0]-a[0]+b[1]-a[1] for a, b in removed)
        for axis in (0, 1):
            tracks = {p[axis] for seg in removed for p in seg}
            for track in sorted(tracks):
                check_deadline(deadline, 'fan_tracks')
                added = list(_join_segments(tips, axis, track))
                if any(b[0]-a[0]+b[1]-a[1] > cost for a, b in added):
                    continue
                t = canonical_topology(kept+added, scene.all_pins[net], deadline)
                key = tuple(t['runs'])
                if not key or key in seen:
                    continue
                seen.add(key)
                length, bends = _measure(t)
                if length > before or bends > turns:
                    continue
                if len(t['segments']) != len(t['adjacency'])-1:
                    continue
                if any(len(v) == 1 and p not in t['pin_points'] for p, v in t['adjacency'].items()):
                    continue
                if not _covers_fixed(scene, net, t['runs'], deadline):
                    continue
                if any(len(t["adjacency"][p]) > max(3, len(old["adjacency"].get(p, ())))
                       for p in t['junction_points']):
                    continue
                if any(a not in old['structure_points'] or b not in old['structure_points']
                       for a, b in t['segments']
                       if b[0]-a[0]+b[1]-a[1] < scene.options.cross_clearance):
                    continue
                if not _clear(scene, net, key, occupied, clear):
                    continue
                new_x = _crossings(net, key, occupied)
                freed = len(old_x)-len(new_x)
                gain = (before-length) + 50*(turns-bends) + 150*freed
                if freed >= 0 and gain >= 36:
                    yield gain, key


def _clear(scene, net, runs, occupied, cache):
    for a, b in runs:
        if (a, b) not in cache:
            cache[a,b] = scene.edge_check(net, a, b, occupied)[0]
        if not cache[a,b]:
            return False
    return True


def refine(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step != 2 or not routed[1]["bends"]
            or not any(len(pins) >= 3 for pins in c.nets.values())):
        return
    scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline)
    guides = set()
    if getattr(pl, "passive_module_guides", None):
        from netlist2schematic.plugins.passive_skeleton.module_connections import guide_routes
        guides.update(guide_routes(pl, scene, internal_only=True))
    nets = [n for n, pins in scene.pins.items() if len(pins) >= 3 and n not in guides]
    if not nets:
        return
    budget = 12
    for _ in range(3):
        old_paths, old, _ = routed
        occupancy = scene.prepare_occupied(dict(old_paths))
        options = []
        for n in nets:
            tree = occupancy.topologies.get(n)
            if tree is None or not tree["junction_points"]:
                continue
            for gain, runs in _proposals(scene, n, tree['segments'], occupancy, deadline):
                options.append((-gain, runs, n))
        for _, routes, name in sorted(options):
            if not budget or perf_counter() >= deadline:
                return
            budget -= 1
            paths = [(n, routes if n == name else edges) for n, edges in old_paths]
            try:
                test = validate_final_routes(c.par, c.nets, pl, c.index, paths, c.options, deadline)
            except RoutingValidationError:
                continue
            revised = test[1]
            if (all(revised[k] <= old[k] for k in ("wirelength", "crossings", "bends"))
                    and any(revised[k] < old[k] for k in ("wirelength", "crossings", "bends"))):
                routed = test
                yield name, test
                break
        else:
            break

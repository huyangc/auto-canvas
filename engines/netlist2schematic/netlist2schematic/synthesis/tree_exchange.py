"""Reconnect two parts of a signal tree through a free line of sight.

For a terminal or an interior link, keep both subtrees intact and optimize
their attachment points together. A tree with local device links is never
allowed to lose those links. Only the completed scene is a candidate.
"""
from itertools import product

from netlist2schematic.postprocess.simplify_routes import _anchors, _covered
from netlist2schematic.postprocess.route_tradeoff import crossing_identities, crossing_spacing
from netlist2schematic.routing import interior
from netlist2schematic.routing.routing_rules import (
    build_scene, canonical_topology, check_deadline, merge_runs,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes
from .control_trees import _simple, _distinct, _local_paths, _priority
from .trace_lanes import _measure, _crossings, _edge


def _length(a, b):
    return abs(a[0]-b[0])+abs(a[1]-b[1])


def _cuts(tree, anchors, fixed):
    """Each unprotected arc in an acyclic graph induces one bipartition."""
    adj = tree["adjacency"]
    stops = {v for v in adj if len(adj[v]) != 2 or v in anchors}
    edges = set(tree["segments"])
    seen = set()
    for p in sorted(stops):
        for nxt in sorted(adj[p]):
            if _edge(p, nxt) in seen:
                continue
            cut = {_edge(p, nxt)}
            prev, q = p, nxt
            while q not in stops:
                step, = adj[q] - {prev}
                cut.add(_edge(q, step))
                prev, q = q, step
            seen.update(cut)
            if any(_covered(e, fixed) for e in cut):
                continue
            reach, todo = {p}, [p]
            while todo:
                u = todo.pop()
                for v in adj[u]:
                    if v not in reach and _edge(u, v) not in cut:
                        todo.append(v)
                        reach.add(v)
            if q in reach:
                continue
            left = [e for e in edges-cut if e[0] in reach]
            right = [e for e in edges-cut if e[0] not in reach]
            cost = sum(_length(*s) for s in cut)
            if left and right:
                yield cost+48*(len(cut)-1), cost, p, q, merge_runs(left), merge_runs(right)


def _line(axis, t, h):
    return (h, t) if axis else (t, h)


def _projection(s, t, p, q):
    # Two parallel rails may have a common open interval many symbols away
    # from either original junction. Prefer actual junction coordinates.
    a, b = s
    u, v = t
    axis = int(a[0] == b[0])
    if u[1-axis] == v[1-axis] and a[1-axis] != u[1-axis]:
        low = max(a[axis], u[axis])
        high = min(b[axis], v[axis])
        if low <= high:
            for z in (p[axis], q[axis], low, high, low+20, high-20, 2*round((high+low)/4)):
                if low <= z <= high:
                    yield _line(axis, z, a[1-axis]), _line(axis, z, u[1-axis])
    for first, second in ((s, t), (t, s)):
        k = int(second[0][0] == second[1][0])
        for pt in first:
            foot = _line(k, max(second[0][k], min(second[1][k], pt[k])), second[0][1-k])
            if pt != foot:
                yield pt, foot


def _channels(a, b, levels, limit):
    for axis in (0, 1):
        k = 1-axis
        if a[k] == b[k]:
            continue
        lo, hi = sorted((a[axis], b[axis]))
        slack = (limit - _length(a, b))/2
        near = [lo, hi, 2*round((lo+hi)/4)]
        for h in (12, 20, 32):
            near.extend([lo-h, hi+h, lo+h, hi-h])
        for t in (*near, *levels[axis]):
            if t in (lo, hi) or not lo-slack <= t <= hi+slack:
                continue
            u = _line(axis, t, a[k])
            v = _line(axis, t, b[k])
            yield tuple(sorted((_edge(a, u), _edge(u, v), _edge(v, b))))


def _links(left, right, p, q, limit, levels, doglegs):
    found = set()
    possible = set()
    for s, t in product(left, right):
        for a, b in (*_projection(s, t, p, q), *product(s, t)):
            if a == b or _length(a, b) > limit:
                continue
            possible.add(_edge(a, b))
            if a[0] == b[0] or a[1] == b[1]:
                found.add((_edge(a, b),))
            else:
                for elbow in ((a[0], b[1]), (b[0], a[1])):
                    found.add(tuple(sorted((_edge(a, elbow), _edge(elbow, b)))))
    if doglegs:
        for a, b in sorted(possible, key=lambda pair: (_length(*pair), pair))[:2]:
            found.update(_channels(a, b, levels, limit))
        found.update(_channels(p, q, levels, limit))
    return sorted(found, key=lambda lines: (
        sum(_length(*edge) for edge in lines) + 42*(len(lines)-1), lines))


def _benefit(wire, bends, crossings):
    if bends < 0 or wire < -36 or crossings < 0:
        return False
    return bool((bends and wire >= -18*(bends-1)) or crossings or wire >= 72)


def _moves(scene, net, occupied, band, deadline):
    original = occupied.topologies[net]
    old = original["runs"]
    locked = tuple(_local_paths(scene.pins[net], original))
    fixed = tuple(scene.fixed_segments.get(net, ())) + locked
    anchors = _anchors(scene, net) | {u for edge in locked for u in edge}
    tree = canonical_topology(old, anchors, deadline)
    if len(tree["segments"]) != len(tree["adjacency"]) - 1 or len(tree["segments"]) > 64:
        return
    length, bends = _measure(original)
    old_x = _crossings(net, old, occupied)
    exposure = band.distance([(net, old)], scene) if band else ()
    depth = interior.far_tracks([(net, old)], scene)
    clearance = scene.options.cross_clearance
    distinct = {tuple(old)}
    clears = {}
    levels = tuple({p[axis] for edge in old for p in edge} for axis in (0, 1))
    ranked = sorted(_cuts(tree, anchors, fixed), key=lambda item: (-item[0], item[2], item[3]))
    for rank, cost, p, q, left, right in ranked[:8]:
        check_deadline(deadline, "exchange_cut")
        if cost < 2*clearance:
            continue
        for links in _links(left, right, p, q, cost + 36, levels, rank - cost >= 96)[:100]:
            check_deadline(deadline, "exchange_join")
            legal = True
            for seg in links:
                if seg not in clears:
                    clears[seg] = scene.edge_check(net, *seg, occupied)[0]
                if not clears[seg]:
                    legal = False
                    break
            if not legal:
                continue
            runs = tuple(merge_runs((*left, *right, *links), deadline))
            if runs in distinct:
                continue
            distinct.add(runs)
            t = canonical_topology(runs, scene.all_pins[net], deadline)
            wire, turns = _measure(t)
            if turns > bends or wire > length+36:
                continue
            if not _simple(scene, net, t, original, deadline):
                continue
            if any(not _covered(edge, runs) for edge in locked):
                continue
            release = len(old_x)-len(_crossings(net, runs, occupied))
            if not _benefit(length-wire, bends-turns, release):
                continue
            if not _distinct(original, t, scene.cap_rects, clearance):
                continue
            if any(a not in original["structure_points"] or b not in original["structure_points"]
                   for a, b in t["segments"] if _length(a, b) < clearance):
                continue
            if interior.deepened(depth, interior.far_tracks([(net, runs)], scene), clearance):
                continue
            if band and any(x > y for x, y in zip(band.distance([(net, runs)], scene), exposure)):
                continue
            yield (wire-length + 62*(turns-bends)-134*release, runs)


def refine(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step != 2 or not routed[1]["bends"]
            or getattr(pl, "power_connections", None) is not None):
        return
    scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline)
    protected = set()
    if getattr(pl, "passive_module_guides", None):
        from netlist2schematic.plugins.passive_skeleton.module_connections import guide_routes
        protected.update(guide_routes(pl, scene, internal_only=True))
    occupied = scene.prepare_occupied(dict(routed[0]))
    reach = [(-_priority(occupied.topologies[n], pts), sorted(pin.point for pin in pts), n)
             for n, pts in scene.pins.items() if 2 <= len(pts) <= 14
             and n not in protected and n in occupied.topologies]
    if not reach:
        return
    band = interior.plan(c.par, scene, deadline)
    for priority, _, net in sorted(reach)[:10]:
        if not priority:
            continue
        paths, before, _ = routed
        for _, runs in sorted(_moves(scene, net, occupied, band, deadline))[:10]:
            trial = [(n, runs if n == net else edges) for n, edges in paths]
            try:
                result = validate_final_routes(c.par, c.nets, pl, c.index,
                                               trial, c.options, deadline)
            except RoutingValidationError:
                continue
            after = result[1]
            if not _benefit(*(before[k]-after[k] for k in ("wirelength", "bends", "crossings"))):
                continue
            updated = scene.prepare_occupied(dict(result[0]))
            if after["crossings"] and not spaced(scene, occupied, updated, deadline):
                continue
            yield net, result
            routed = result
            occupied = updated
            break


def spaced(scene, before, after, deadline):
    old = crossing_identities(before.topologies, scene.power_nets, deadline)
    new = crossing_identities(after.topologies, scene.power_nets, deadline)
    return not crossing_spacing(old, new, 2*scene.options.cross_clearance, deadline)["conflict"]

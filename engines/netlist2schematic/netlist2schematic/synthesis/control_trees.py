"""Plan the turn and crossing count of a trunk before attaching local drops.

The first two contacts of a growing tree tend to own its trunk. A nearest
neighbour start commits to one end of a block, even when several contacts
can share a single straight segment. Explore the diameter, a geometric
median and aligned spans. Only change a route if tracing it gets simpler.
"""
from copy import copy
from dataclasses import replace
from itertools import combinations

from netlist2schematic.plugins.composition.tracks import Tracks, distance
from netlist2schematic.postprocess.simplify_routes import _covers_fixed
from netlist2schematic.routing import interior
from netlist2schematic.routing.routing_rules import build_scene, canonical_topology, check_deadline
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from .trace_lanes import _measure, _crossings


def _span(a, b):
    return sum(abs(x-y) for x, y in zip(a.escape, b.escape))


def _quality(pair):
    a, b = pair
    delta = tuple(q-p for p, q in zip(a.escape, b.escape))
    straight = sum(d == 0 for d in delta)
    faces = sum(any(d * v * s > 0 for d, v in zip(delta, pin.direction))
                for pin, s in ((a, 1), (b, -1)))
    return straight, faces, _span(a, b)


def _starts(taps):
    pins = sorted(taps, key=lambda p: p.point)
    pairs = list(combinations(pins, 2))
    reach = max(pairs, key=lambda ab: _span(*ab))
    line = max(pairs, key=_quality)
    hub = min(pins, key=lambda p: sum(_span(p, q) for q in pins))
    near = min((q for q in pins if q != hub), key=lambda q: _span(hub, q))
    # Reversal preserves the target geometry, but changes the first A*
    # departure and the place where subsequent drops can land.
    seen = set()
    for a, b in (line, reach, (hub, near), reach[::-1], line[::-1], (near, hub)):
        if (a.point, b.point) not in seen:
            seen.add((a.point, b.point))
            yield a, b


def _orders(taps):
    starts = list(_starts(taps))
    for a, b in starts:
        yield a, b, False
    # With two or more free branches, a nearby pin can take the only
    # straight continuation. Give the longest pending branch first access.
    if 4 <= len(taps) <= 8:
        for a, b in starts[:3]:
            yield a, b, True


def _grow(board, masks, pins, a, b, deadline, distant_first):
    tree = [a.stub]
    waiting = [q for q in pins if q != a and q != b]
    while True:
        check_deadline(deadline, "trunk_growth")
        path = board.join(b, tree, masks, deadline)
        if path is None:
            return None
        tree.append(b.stub)
        tree.extend(path)
        if not waiting:
            return tree
        def rank(pin):
            gap = min(distance(pin.escape, *seg) for seg in tree)
            return (-gap if distant_first else gap), pin.point

        b = min(waiting, key=rank)
        waiting.remove(b)


def _simple(scene, net, topo, old, deadline):
    adj = topo["adjacency"]
    return (len(topo["segments"]) == len(adj)-1
            and all(len(nodes) != 1 or p in topo["pin_points"] for p, nodes in adj.items())
            and all(len(adj[p]) <= max(3, len(old["adjacency"].get(p, ())))
                    for p in topo["junction_points"])
            and _covers_fixed(scene, net, topo['runs'], deadline))


def _priority(t, pins):
    length, bends = _measure(t)
    span = sum(max(p.point[k] for p in pins) - min(p.point[k] for p in pins) for k in (0, 1))
    return length - span + 38*bends if bends else 0


def _saves_step(before, after):
    """A shorter run alone is insufficient to displace a readable junction."""
    return (after["crossings"] <= before["crossings"]
            and after["bends"] <= before["bends"]
            and (after["crossings"] < before["crossings"] or after["bends"] < before["bends"]))


def _options(board, net, occupied, deadline):
    scene = board.scene
    old = occupied.topologies[net]
    length, bends = _measure(old)
    taps = scene.pins[net]
    old_x = _crossings(net, old["runs"], occupied)
    others = {k: t for k, t in occupied.topologies.items() if k != net}
    masks = board.masks(net, others)
    seen = {tuple(old['runs'])}
    clearance = scene.options.cross_clearance
    depth = interior.far_tracks([(net, old['runs'])], scene)
    for a, b, distant_first in _orders(taps):
        tree = _grow(board, masks, taps, a, b, deadline, distant_first)
        if tree is None:
            continue
        t = canonical_topology(tree, scene.all_pins[net], deadline)
        runs = tuple(t['runs'])
        if runs in seen:
            continue
        seen.add(runs)
        wire, turns = _measure(t)
        if turns > bends or not _simple(scene, net, t, old, deadline):
            continue
        released = len(old_x) - len(_crossings(net, runs, occupied))
        saved = bends - turns
        if (released < 0 or saved + released == 0
                or wire-length > clearance*(saved + 3*released)):
            continue
        if any(a not in old['structure_points'] or b not in old['structure_points']
               for a, b in t['segments']
               if b[0]-a[0]+b[1]-a[1] < scene.options.center_spacing):
            continue
        if interior.deepened(depth, interior.far_tracks([(net, runs)], scene), clearance):
            continue
        if board.interior:
            def outside(lines):
                return board.interior.exposure([(net, lines)], scene)[0]
            if any(x > y for x, y in zip(outside(runs), outside(old['runs']))):
                continue
        yield (-(saved + 2*released), -released, wire), runs


def refine(c, pl, routed, deadline):
    """Yield only complete, validated improvements; every trial uses the latest board."""
    if (not c.options or c.options.grid_step != 2 or not routed[1]["bends"]
            or not any(2 <= len(taps) <= 12 for taps in c.nets.values())):
        return
    scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline)
    protected = set()
    if getattr(pl, "passive_module_guides", None):
        from netlist2schematic.plugins.passive_skeleton.module_connections import guide_routes
        protected.update(guide_routes(pl, scene, internal_only=True))
    occupied = scene.prepare_occupied(dict(routed[0]))
    order = []
    for n, pins in scene.pins.items():
        if 2 <= len(pins) <= 12 and n not in protected and n in occupied.topologies:
            priority = _priority(occupied.topologies[n], pins)
            if priority:
                order.append((-priority, sorted(p.point for p in pins), n))
    if not order:
        return
    # The board only proposes geometry. Give it a longer straight-run
    # preference, keeping the physical rules and original scene unchanged.
    proposal = copy(scene)
    proposal.options = replace(c.options, bend_cost=max(c.options.bend_cost, 52.),
                               crossing_cost=min(c.options.crossing_cost, 102.))
    board = Tracks(proposal, interior=interior.plan(c.par, scene, deadline), landings=True)
    allowance = min(3*c.options.cross_clearance, .02*routed[1]["wirelength"])
    ceiling = routed[1]["wirelength"] + allowance
    if board.n > c.options.max_nodes:
        return
    for _, _, net in sorted(order)[:5]:
        check_deadline(deadline, "control_trunks")
        paths, before, _ = routed
        for _, runs in sorted(_options(board, net, occupied, deadline)):
            proposed = [(name, runs if name == net else segments) for name, segments in paths]
            try:
                result = validate_final_routes(c.par, c.nets, pl, c.index, proposed,
                                               c.options, deadline)
            except RoutingValidationError:
                continue
            after = result[1]
            if after["wirelength"] <= ceiling and _saves_step(before, after):
                yield net, result
                routed = result
                occupied = scene.prepare_occupied(dict(routed[0]))
                break

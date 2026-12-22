"""Try a long shared trunk before attaching the individual leaves.

On the same placement, give a signal a chance to enter from the other
end or to span its fanout first. All unrelated runs stay occupied. These
are disposable sketches, never a substitute for full electrical validation.
"""
from dataclasses import replace
from itertools import combinations
from time import perf_counter

from netlist2schematic.plugins.composition.tracks import Tracks, distance
from netlist2schematic.routing import interior
from netlist2schematic.routing.routing_rules import canonical_topology, check_deadline
from netlist2schematic.routing.sa_routing import measure_routes

from .search import FAILURES, assessment


def length(edges):
    return sum(abs(a[0] - b[0]) + abs(a[1] - b[1]) for a, b in edges)


def turns(topology):
    def corner(p, pair):
        a, b = pair
        return (a[0] == p[0]) != (b[0] == p[0])
    return sum(corner(p, pair) for p, pair in topology["adjacency"].items()
               if len(pair) == 2)


def priority(t, pins):
    """Charge detours only in excess of the span of this signal's pins."""
    span = sum(max(axis) - min(axis) for axis in zip(*(p.point for p in pins)))
    return length(t["runs"]) - span + 40 * turns(t)


def plans(pins):
    """Start with long, well aligned handoffs or enter from a natural hub."""
    points = sorted(pins, key=lambda p: (p.point, p.direction))

    def reach(a, b):
        return abs(a.escape[0] - b.escape[0]) + abs(a.escape[1] - b.escape[1])

    def quality(pair):
        a, b = pair
        return reach(a, b) + 60 * int(any(a.escape[j] == b.escape[j] for j in (0, 1)))

    outside = max(combinations(points, 2), key=quality)
    hub = min(points, key=lambda p: sum(reach(p, q) for q in points))
    ab = [outside, outside[::-1], (hub,), (points[-1],)]
    seen = set()
    for head in ab:
        # Do not repeat the same first edge on a small fan.
        after = [p for p in points if p not in head]
        initial = head if len(head) == 2 else (*head, min(after, key=lambda p: reach(p, head[0])))
        if initial not in seen:
            seen.add(initial)
            yield initial


def grow(board, root, pins, masks, deadline):
    pending = [p for p in pins if p not in root]
    tree = [root[0].stub]
    next_pin = root[1]
    while True:
        check_deadline(deadline, "trunk_attach")
        run = board.join(next_pin, tree, masks, deadline)
        if run is None:
            return None
        tree.append(next_pin.stub)
        tree.extend(run)
        if not pending:
            break
        next_pin = min(pending, key=lambda p: (
            min(distance(p.escape, a, b) for a, b in tree), p.point))
        pending.remove(next_pin)
    t = canonical_topology(tree, [p.point for p in pins], deadline=deadline)
    if len(t["segments"]) >= len(t["adjacency"]) or any(
            len(adj) == 1 and p not in t["pin_points"] for p, adj in t["adjacency"].items()):
        return None
    return t


def _grade(t, crossings, outside):
    return length(t["runs"]) + 48 * turns(t) + 150 * crossings + .48 * outside


def _evaluate(c, scene, band, net, t, others):
    runs = t["runs"]
    cross = sum(c.par.seg_cross(a, b, u, v) for a, b in runs for u, v in others)
    over, side = band.exposure([(net, runs)], scene)[0] if band else (0, 0)
    return _grade(t, cross, over + side), cross, over, side


def worthwhile(base, trial, old, new):
    """Require visible simplification, not just a different course."""
    saved = length(old["runs"]) - length(new["runs"])
    corners = turns(old) - turns(new)
    more = trial[1] - base[1]
    if trial[0] + 38 > base[0] or trial[2] > base[2] + 8 or trial[3] > base[3] + 24:
        return False
    if more > 0:
        return (more == 1 and saved >= 150 and saved >= length(old["runs"]) * .16
                and corners >= 0)
    return (saved >= -min(24, max(0, corners) * 10) and corners >= 0 and
            (saved >= 46 or corners > 0 or more < 0))


def _choices(c, draft, deadline, note):
    scene = draft.pose.scene
    pins = scene.pins
    locked = set()
    if getattr(draft.pose.placement, "passive_module_guides", None):
        from netlist2schematic.plugins.passive_skeleton.module_connections import guide_routes
        locked.update(guide_routes(draft.pose.placement, scene, internal_only=True))
    allowed = draft.metrics["crossings"] + 1
    selected = {}
    for net, edges in draft.paths:
        if net not in locked and 2 <= len(pins.get(net, ())) <= 16:
            topo = canonical_topology(edges, scene.all_pins[net], deadline=deadline)
            if turns(topo) >= 3 and priority(topo, pins[net]) >= 185:
                selected[net] = topo
    if not selected:
        return
    board = Tracks(scene, landings=True)
    if board.n > c.options.max_nodes:
        return
    band = interior.plan(c.par, scene, deadline)
    # Alter only the soft cost used while constructing this disposable tree.
    board.scene = replace(scene, options=replace(c.options, bend_cost=42., crossing_cost=105.))
    trees = {n: selected[n] if n in selected else canonical_topology(
        lines, scene.all_pins[n], deadline=deadline) for n, lines in draft.paths}
    order = sorted(selected, key=lambda n: (
        -priority(selected[n], pins[n]), sorted(p.point for p in pins[n])))
    for net in order[:4]:
        check_deadline(deadline, "shared_trunk")
        frozen = {n: t for n, t in trees.items() if n != net}
        masks = board.masks(net, frozen)
        others = [line for t in frozen.values() for line in t["runs"]]
        old = selected[net]
        ref = _evaluate(c, scene, band, net, old, others)
        best, price = old, ref[0]
        for root in plans(pins[net]):
            note["attempts"] += 1
            trial = grow(board, root, pins[net], masks, deadline)
            if trial is None or trial["runs"] == old["runs"]:
                continue
            cost = _evaluate(c, scene, band, net, trial, others)
            if price > cost[0] and worthwhile(ref, cost, old, trial):
                best, price = trial, cost[0]
        if best is old:
            continue
        proposal = [(n, best["segments"] if n == net else paths)
                    for n, paths in draft.paths]
        stats = measure_routes(c.par, proposal, draft.pose.placement, scene, deadline)
        if stats["crossings"] > allowed:
            continue
        alt = assessment(c, draft.pose, proposal, stats, deadline)
        if (alt.score + 24 < draft.score and alt.detail.get("blocked_rails", 0)
                <= draft.detail.get("blocked_rails", 0)):
            trees[net] = best
            note["changed"].append(net)
            draft = alt
            yield alt


def refine(c, draft, deadline, log):
    """Share the cap across retries, fall back to the untouched parent."""
    started = perf_counter()
    left = .5 - sum(v["seconds"] for v in log.get("shared_trunks", ()))
    if min(left, deadline - started) < .04:
        return draft
    note = dict(attempts=0, changed=[])
    log.setdefault("shared_trunks", []).append(note)
    best = draft
    try:
        for alt in _choices(c, draft, min(deadline, started + left), note):
            best = alt
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        note["reason"] = exc.diagnostics.get("reason", "incomplete")
    finally:
        note["seconds"] = round(perf_counter() - started, 6)
    return best

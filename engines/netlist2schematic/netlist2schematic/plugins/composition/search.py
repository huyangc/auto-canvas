"""Bounded search across column orders, shapes and legal routed alternatives."""

from time import perf_counter

from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import build_scene, static_shape_conflicts
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .criterion import describe
from .domains import assembly, global_cost
from .geometry import arrangements
from .reading import measure
from .tracks import solve


def estimate(m, pl, index, nets):
    total = 0
    for n, taps in nets.items():
        if n in m.rails:
            continue
        xx, yy = [], []
        for k, p in taps:
            i = index[k]
            x, y = pl.pin_world(i, p)
            u, v = pl.pin_dir(i, p), 18
            xx += [x, x + v * ((u == "east") - (u == "west"))]
            yy += [y, y + v * ((u == "south") - (u == "north"))]
        a, b = max(xx) - min(xx), max(yy) - min(yy)
        total += a + b + 0.2 * max(a, b) + 30 * (min(a, b) > 0)
    return total


def shape(pl):
    return tuple((*pl.pos_of(i), o) for i, o in enumerate(pl.orient))


def branch_asymmetry(m, pl):
    def axis(k):
        if k in m.gates:
            return pl.pin_world(k, "D" if "D" in m.nodes[k] else "C")[0]
        return pl.pos_of(k)[0]

    penalty = 0
    for i, j, kind in m.peers:
        if kind != "cross":
            continue
        sides = []
        for own in (i, j):
            net = m.nodes[own].get("D", m.nodes[own].get("C"))
            grouped = {}
            for k, p in m.taps[net]:
                if k != own and p not in ("G", "B"):
                    grouped.setdefault((m.types[k], p), []).append(k)
            sides.append(grouped)
        for key, left in sides[0].items():
            right = sides[1].get(key, ())
            if len(left) == len(right) == 1 and left != right:
                a, b = left[0], right[0]
                penalty += min(340, abs(axis(a) + axis(b) - axis(i) - axis(j)))
                penalty += min(128, abs(pl.pos_of(a)[1] - pl.pos_of(b)[1]))
                if (axis(a) - axis(b)) * (axis(i) - axis(j)) < 0:
                    penalty += 90
    return penalty


def packed(par, m, cutoff):
    from .fanouts import fanouts
    from .fold import squeeze

    if not m.gates:
        for pl in fanouts(par, m, cutoff):
            yield pl, False

    for pl in arrangements(par, m, cutoff):
        yield pl, False
        if perf_counter() < cutoff:
            yield squeeze(par, m, pl, 0.88, 0.89), True


def column_poses(par, m, nets, index, options, deadline, report, *, seen=None, shape_limit=None):
    """Rank statically legal placements without drawing a signal net."""
    if seen is None:
        seen = set()
    choices = []
    report.update(tried=0, completed=0, shapes=0, feasible=0)
    from netlist2schematic.routing.interior import enabled
    from .channel_reading import coupling_cost
    plan_lanes = enabled() and bool(m.gates)
    begun = perf_counter()
    cutoff = min(deadline, begun + (.75 if shape_limit is None else 1.45))
    if plan_lanes:
        # Leave a fraction of this same window for the actual wire plans.
        cutoff = min(cutoff, begun + (deadline - begun) * 0.65)
    for pl, compact in packed(par, m, cutoff):
        if shape_limit is not None and report["shapes"] >= shape_limit:
            break
        if perf_counter() >= deadline:
            return
        if plan_lanes and choices and perf_counter() >= cutoff:
            break
        key = shape(pl)
        if key in seen or len(pl.comp_at) != len(m.comps):
            continue
        seen.add(key)
        report["shapes"] += 1
        try:
            scene = build_scene(par, nets, pl, index, options, deadline=deadline)
            if static_shape_conflicts(scene, deadline=deadline):
                continue
        except (RoutingFailure, RoutingValidationError):
            continue
        assessed = measure(m, pl)
        val = estimate(m, pl, index, nets) + assessed["penalty"]
        from .corridors import parallel

        axes = {
            i: pl.pin_world(i, "D" if "D" in m.nodes[i] else "C")[0]
            if i in m.gates
            else pl.pos_of(i)[0]
            for i in m.vertical
        }
        val += global_cost(m, pl) + branch_asymmetry(m, pl)
        if getattr(pl, "gate_access", False) or getattr(pl, "folded_panel", False):
            val -= 600
        if getattr(pl, "paired_columns", False):
            val -= 540
        if getattr(pl, "corridor", False):
            val -= 280
        # Opposing unrelated stubs can seal a whole inter-column channel.
        entries = []
        for pins in scene.pins.values():
            for p in pins:
                if not p.direction[0]:
                    continue
                for q in entries:
                    if (
                        p.direction[0] == -q.direction[0]
                        and p.point[1] == q.point[1]
                        and abs(p.escape[0] - q.escape[0]) < 17
                    ):
                        val += 310
            entries.extend(pins)
        if not assembly(m, axes, {i: pl.pos_of(i)[1] for i in m.vertical}):
            val += 320
        val += 130 * parallel(m, axes, {i: pl.pos_of(i)[1] for i in m.vertical})
        choices.append((val, pl, scene, assessed, compact))
    report["feasible"] = len(choices)
    # Compare different families before spending all the time on one
    # ordering with several almost identical spacings.
    ordered = []
    counts = {}
    lanes = {True: 0, False: 0}
    by_order = []
    for val, pl, scene, assessed, compact in sorted(choices, key=lambda c: c[0]):
        key = (
            compact,
            tuple(sorted(index.values(), key=lambda i: pl.pos_of(i)[0])),
            tuple(pl.orient[k] for k in m.links),
        )
        count = counts.get(key, 0)
        by_order.append((val + 56 * count, pl, scene, assessed, compact))
        counts[key] = count + 1
    if plan_lanes:
        # At the same estimated cost, spend the first searches on poses
        # with shorter feedback runs to the actual output and control taps.
        from collections import Counter
        tied = Counter((row[0], row[4]) for row in by_order)
        by_order.sort(key=lambda row: coupling_cost(m, row[1])['coupling']
                      if tied[row[0], row[4]] > 1 else 0)
    for val, pl, scene, assessed, compact in sorted(by_order, key=lambda c: c[0]):
        ordered.append((lanes[compact], pl, scene, assessed))
        lanes[compact] += 2 if compact else 1
    return sorted(ordered, key=lambda c: c[0])


def contractions(par, m, seed):
    """Respace promising columns without changing transistor order."""
    from .compress import contracts
    from .fold import squeeze

    yield from contracts(par, m, seed)
    for x, y in ((0.95, 0.84), (0.87, 1), (0.96, 0.92)):
        yield squeeze(par, m, seed, x, y)


def search(par, m, nets, index, options, deadline, report, *, trials=24):
    seen = set()
    ordered = column_poses(par, m, nets, index, options, deadline, report, seen=seen)
    best = None
    for _, pl, scene, assessed in (ordered or [])[:trials]:
        if report["completed"] >= 9:
            break
        if perf_counter() >= deadline:
            return
        report["tried"] += 1
        try:
            result = solve(par, nets, pl, index, scene, deadline)
        except (RoutingFailure, RoutingValidationError):
            continue
        if result is not None:
            report["completed"] += 1
            score = describe(m, pl, result[1])["cost"]
            if getattr(pl, "paired_columns", False):
                score -= 280
            if getattr(pl, "folded_panel", False):
                score -= 320
            # Reward reflected branch pairs as a shape prior. Do not
            # conflate this with the independently reported reading score.
            if m.gates:
                score += branch_asymmetry(m, pl)
            if best is None or score < best[0]:
                best = (score, pl)
            yield score, pl, result, assessed
    if best is None:
        return
    seed = best[1]
    tight = list(contractions(par, m, seed))
    for pl in tight:
        if perf_counter() >= deadline or report["tried"] >= trials:
            return
        if shape(pl) in seen and not m.gates:
            continue
        if len(pl.comp_at) != len(m.comps):
            continue
        report["tried"] += 1
        try:
            scene = build_scene(par, nets, pl, index, options, deadline=deadline)
            if static_shape_conflicts(scene, deadline=deadline):
                continue
            result = solve(par, nets, pl, index, scene, deadline)
        except (RoutingFailure, RoutingValidationError):
            continue
        if result is None:
            continue
        report["completed"] += 1
        priority = describe(m, pl, result[1])["cost"] + branch_asymmetry(m, pl)
        priority -= 280 * getattr(seed, "paired_columns", False) + 320 * getattr(
            seed, "folded_panel", False
        )
        yield priority, pl, result, measure(m, pl)

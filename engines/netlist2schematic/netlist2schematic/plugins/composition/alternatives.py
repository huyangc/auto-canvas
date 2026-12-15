"""Search independent port projections within one deadline and one validation policy."""

from collections import Counter
from time import perf_counter

from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import build_scene, static_shape_conflicts
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .alcoves import alcoves
from .axis_reading import reading
from .bands import bands
from .bridges import bridges
from .bundles import bundles
from .cascades import cascades
from .channel_reading import stages
from .forests import forests
from .perimeter import perimeter
from .ports import stations
from .ribbons import ribbons
from .search import estimate, shape
from .towers import towers
from .tracks import solve


def proposal_sets(par, m, g, deadline):
    if not m.gates:
        return
    # Each family has its own structural evidence and no access to a
    # previously generated drawing. Rows and columns are not interchangeable.
    split = any(n not in m.rails and len(m.above[n]) + len(m.below[n]) >= 3 for n in m.depth)
    sources = []
    if stages(m):
        sources.append(bridges)
    if len(g.arms) > 1 and (split or len(g.joins) < len(g.arms) - 1):
        sources.append(forests)
    if len(m.vertical) > 1:
        sources.append(towers)
    if g.arms:
        sources.append(ribbons)
        if split:
            sources.append(bands)
    if any((k not in m.gates) for k in range(len(m.comps))):
        sources.append(stations)
    if len(m.vertical) != len(set(m.vertical.values())) or "voltage-source" in m.types:
        sources.append(bundles)
    if len(m.vertical) == len(m.comps):
        if g.centers and split:
            sources.append(alcoves)
        sources.extend((perimeter, cascades))
    for family in sources:
        end = min(deadline, perf_counter() + 0.17)
        yield family.__name__, family(par, m, g, end), end


def departures(scene):
    # A pair of opposite-facing terminals belonging to distinct nets needs
    # a channel for at least one bend. This is a priority, never a clearance.
    sides = []
    pressure = 0
    for pins in scene.pins.values():
        for p in pins:
            if not p.direction[0]:
                continue
            pressure += sum(
                q.direction[0] == -p.direction[0]
                and p.point[1] == q.point[1]
                and abs(p.escape[0] - q.escape[0]) < 17
                for q in sides
            )
        sides.extend(q for q in pins if q.direction[0])
    return pressure


def shortlist(ranked):
    """Give the cheapest unobstructed departure one try in the first wave.

    A small-pitch rendering may win every estimate and yet leave no room for
    diverging wires. Keep the estimate of the first choice and present an
    alternate escape beside it without increasing the number of routes.
    """
    ordered = sorted(ranked, key=lambda q: q[0])
    if ordered and ordered[0][3]:
        free = next((i for i, item in enumerate(ordered) if not item[3]), None)
        if free is not None and free > 1:
            ordered.insert(1, ordered.pop(free))
    return ordered


def inventory(par, m, nets, index, g, options, deadline, stats):
    seen = set()
    for name, projections, end in proposal_sets(par, m, g, deadline):
        info = dict(shapes=0, valid_shapes=0, tried=0, complete=0)
        stats[name] = info
        items = []
        for pl in projections:
            if perf_counter() >= end or len(items) >= 60:
                break
            key = shape(pl)
            if key in seen or len(pl.comp_at) != len(m.comps):
                continue
            seen.add(key)
            info["shapes"] += 1
            try:
                scene = build_scene(par, nets, pl, index, options, deadline=deadline)
                if static_shape_conflicts(scene, deadline=deadline):
                    continue
            except (RoutingFailure, RoutingValidationError):
                continue
            view = reading(m, pl, g)
            pressure = departures(scene)
            predicted = estimate(m, pl, index, nets) + 2.25 * view["penalty"] + 285 * pressure
            items.append((predicted, pl, scene, pressure))
        info["valid_shapes"] = len(items)
        count = Counter()
        ranked = []
        for value, pl, scene, pressure in sorted(items, key=lambda q: q[0]):
            order = tuple(sorted(range(len(m.names)), key=pl.pos_of))
            ranked.append((value + 75 * count[order], pl, scene, pressure))
            count[order] += 1
        for rank, (value, pl, scene, _) in enumerate(shortlist(ranked)[:10]):
            yield rank, name, value, pl, scene


def projections(par, m, nets, index, g, options, deadline, stats):
    cutoff = min(deadline, perf_counter() + 0.87)
    ordered = sorted(
        inventory(par, m, nets, index, g, options, cutoff, stats), key=lambda q: (q[0] // 2, q[2])
    )
    # Compare different arrangements before spending time on a second
    # spacing of the same one. Only the native validator can certify a route.
    best = float("inf")
    for rank, name, predicted, pl, scene in ordered[:27]:
        if perf_counter() >= deadline:
            return
        if rank >= 2 and predicted > best * 1.5 + 120:
            continue
        if sum(z["complete"] for z in stats.values()) >= 12:
            return
        stats[name]["tried"] += 1
        try:
            result = solve(par, nets, pl, index, scene, deadline)
        except (RoutingFailure, RoutingValidationError):
            continue
        if result is not None:
            stats[name]["complete"] += 1
            best = min(best, predicted)
            yield name, pl, result

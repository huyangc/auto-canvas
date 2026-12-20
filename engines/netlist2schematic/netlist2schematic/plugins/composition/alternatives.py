"""Search independent port projections within one deadline and one validation policy."""

from collections import Counter
from time import perf_counter

from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import build_scene, static_shape_conflicts
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .alcoves import alcoves
from .axis_reading import reading
from .bands import bands
from .bias_route import bias_route
from .bridges import bridges
from .bundles import bundles
from .cascades import cascades
from .channel_reading import stages
from .comparison import describe_stage
from .decks import broad, decks
from .driven_sections import driven_sections
from .forests import forests
from .perimeter import perimeter
from .ports import stations
from .replicas import replicas
from .retention import local_sets
from .ribbons import ribbons
from .search import estimate, shape
from .stage_cover import stage_cover
from .towers import build, towers
from .tracks import solve


def proposal_sets(par, m, g, deadline, *, bounded=False):
    if not m.gates:
        return
    # Each family has its own structural evidence and no access to a
    # previously generated drawing. Rows and columns are not interchangeable.
    split = any(n not in m.rails and len(m.above[n]) + len(m.below[n]) >= 3 for n in m.depth)
    sources = []
    if len(m.gates) == len(m.comps):
        sources.extend((stage_cover, driven_sections))
    if g.centers:
        sources.append(replicas)
    if broad(m, build(m, g)):
        sources.append(decks)
    if stages(m):
        sources.extend((bias_route, bridges))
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
        guard = (1. if family is decks else .48) if bounded else (.62 if family is decks else .17)
        end = min(deadline, perf_counter() + guard)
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

    # A recurrent pair of parallel lanes needs one pass per phase before
    # using a smaller pitch. The same packet cannot consume both slots.
    def phase(item):
        return getattr(item[1], "reserve_stage_phase", 2)

    return sorted(ordered, key=phase)


def peer_overlap(m, pl):
    """Provisional horizontal order only. Final preservation uses both drawings."""
    x = {}
    y = {}
    for i in m.gates:
        x[i], y[i] = pl.pos_of(i)
    overlap = 0
    for _, ids in local_sets(m):
        if len(ids) != 2:
            continue
        a, b = ids
        left, right = sorted((x[a], x[b]))
        if y[a] != y[b] or any(
            k not in ids and left < x[k] < right and y[k] == y[a] for k in m.gates
        ):
            overlap += 1
    return overlap


def inventory(par, m, nets, index, g, options, deadline, stats, *, bounded=False):
    seen = set()
    for name, projections, end in proposal_sets(par, m, g, deadline, bounded=bounded):
        info = dict(shapes=0, valid_shapes=0, tried=0, complete=0)
        stats[name] = info
        items = []
        # A finite number of distinct shapes is more repeatable than a slice
        # of a second. The wall-time cap still wins for very large designs.
        limit = 120 if name == "decks" else 64
        for pl in projections:
            if bounded and info["shapes"] >= limit:
                break
            if perf_counter() >= end or len(items) >= (94 if name == "decks" else 60):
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
            if name == "decks":
                overlap = peer_overlap(m, pl)
                # Compare both entry directions when there is a compensated receiver.
                # Penalize an occupied local interval before spending a routing attempt.
                predicted += 2300 * overlap
                if m.links:
                    empty = dict(wirelength=0, crossings=0, bends=0)
                    predicted += 950 * describe_stage(m, pl, empty)["stage_errors"]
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


def port_poses(par, m, nets, index, g, options, deadline, stats, *, bounded=False):
    """Diversity order for the physically legal, unrouted port families."""
    cutoff = min(deadline, perf_counter() + (2.75 if bounded else .87))
    ordered = sorted(
        inventory(par, m, nets, index, g, options, cutoff, stats, bounded=bounded),
        key=lambda q: (q[0] // 2, q[2])
    )
    # Compare different arrangements before spending time on a second
    # spacing of the same one. Only the native validator can certify a route.
    # For a complete feedback stage the electrical cover is the only
    # proposal that follows all register phases. Give it a fair first pass.
    presets = {"stage_cover": 0, "bias_route": 0, "driven_sections": 1, "replicas": 0, "decks": 1}
    ordered.sort(
        key=lambda row: (
            0 if row[0] < 2 and row[1] in presets else 1,
            presets.get(row[1], 2) if row[0] < 2 else 2,
        )
    )
    return ordered


def projections(par, m, nets, index, g, options, deadline, stats):
    ordered = port_poses(par, m, nets, index, g, options, deadline, stats)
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

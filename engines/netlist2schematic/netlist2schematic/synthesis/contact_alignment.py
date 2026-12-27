"""Align the two ends of a jog by solving displacement constraints.

A short horizontal jog can disappear by translating an entire vertical
contact, including every terminal on it. A neighbouring column follows
only after the gap between them runs out. The other axis is analogous.
"""
from collections import defaultdict
from heapq import heappop, heappush, nsmallest
from itertools import combinations, count

from netlist2schematic.plugins.composition import geometry, topology
from netlist2schematic.plugins.composition.compaction import Slack, spine
from netlist2schematic.routing import interior
from netlist2schematic.routing.routing_rules import build_scene, check_deadline
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from . import branch_frames, control_trees, tree_exchange
from .contact_columns import _clear_markers
from .search import static_pose


def _push(edges, start, end, amount):
    """Least motion satisfying d[v] >= d[u] - slack[u,v].

    All slack is nonnegative. The largest pending displacement is final
    when visited. A zero-slack cycle behaves as one rigid contact.
    """
    serial = count()
    shifts = {start: amount}
    heap = [(-amount, next(serial), start)]
    while heap:
        value, _, item = heappop(heap)
        if -value != shifts[item]:
            continue
        for other, slack in edges.get(item, {}).items():
            needed = -value - slack
            if needed <= shifts.get(other, 0):
                continue
            if other == end:
                return None
            shifts[other] = needed
            heappush(heap, (-needed, next(serial), other))
    return shifts


def _alignments(g, m, pl):
    """Tie electrical columns, matching rows and centred multi-host taps."""
    groups = defaultdict(list)
    for i, kind in enumerate(m.types):
        k = "active" if i in m.gates else kind
        level = spine(pl, m, i) if not g.axis else pl.pos_of(i)[1]
        groups[k, level].append(i)
    for ids in groups.values():
        for i in ids[1:]:
            g.tie(ids[0], i)
    if g.axis:
        return
    for i, j, role in m.peers:
        if role in ("cross", "fork") and pl.pos_of(i)[1] == pl.pos_of(j)[1]:
            g.tie(i, j)
    for net, taps in m.taps.items():
        if net in m.rails:
            continue
        hosts = [i for i, pin in taps if pin in ("S", "E")]
        if len(hosts) < 2:
            continue
        # A cross-coupled pair can have a dedicated tail without being
        # classified as a differential pair. Preserve the common centre.
        for i, pin in taps:
            if pin not in ("S", "E", "G", "B"):
                for j in hosts:
                    g.tie(i, j)


def _graph(m, pl, scene, parts, axis, deadline):
    g = Slack(axis)
    _alignments(g, m, pl)
    for net, tr in parts.items():
        check_deadline(deadline, "align_constraints")
        for p in scene.pins[net]:
            g.tie((net, p.point), p.component)
        for a, b in tr["segments"]:
            if a[axis] == b[axis]:
                g.tie((net, a), (net, b))
            else:
                # A jog can vanish, but it cannot invert or swallow a stub.
                margin = sum(abs(p.escape[axis]-p.point[axis])
                             for p in scene.pins[net] if p.point in (a, b))
                g.allow((net, a), (net, b), b[axis]-a[axis]-margin)
    for i, j in combinations(range(len(m.comps)), 2):
        a, b = pl.pos_of(i), pl.pos_of(j)
        if abs(a[1-axis]-b[1-axis]) > 64:
            continue
        lead, follower = (i, j) if a[axis] < b[axis] else (j, i)
        gap = abs(a[axis]-b[axis])
        if not gap:
            continue
        reserve = 84 if i in m.gates or j in m.gates else 72
        g.allow(lead, follower, gap-reserve)
    forward, reverse = g.distances, defaultdict(dict)
    for i, arcs in forward.items():
        for j, slack in arcs.items():
            reverse[j][i] = slack
    return forward, reverse


def _targets(parts, clearance):
    for n, tr in parts.items():
        for p, q in tr["segments"]:
            if p in tr["pin_points"] or q in tr["pin_points"]:
                continue
            axis = int(p[0] == q[0])
            gap = q[axis] - p[axis]
            if not 0 < gap <= 8*clearance or gap % 2:
                continue
            corners = sum(len(tr["adjacency"][v]) == 2 for v in (p, q))
            if corners:
                yield -corners, gap, axis, p, q, n


def _moves(c, m, pl, scene, parts, deadline):
    slots = {i: (*pl.pos_of(i), o) for i, o in enumerate(pl.orient)}
    seen = set()
    graphs = {}
    for _, gap, axis, p, q, n in sorted(_targets(parts, scene.options.cross_clearance)):
        check_deadline(deadline, "align_motion")
        if axis not in graphs:
            graphs[axis] = _graph(m, pl, scene, parts, axis, deadline)
        for polarity, edges in enumerate(graphs[axis]):
            a, b = (q, p) if polarity else (p, q)
            shifts = _push(edges, (n, a), (n, b), gap)
            if not shifts:
                continue
            key = axis, polarity, frozenset(shifts.items())
            if key in seen:
                continue
            seen.add(key)
            moved = {i for i in slots if i in shifts}
            if not moved:
                continue

            def shift(ref, xy):
                d = shifts.get(ref, 0) * (-1 if polarity else 1)
                x, y = xy
                return (x, y+d) if axis else (x+d, y)

            locations = {i: (*shift(i, s[:2]), s[2]) for i, s in slots.items()}
            trial = geometry.placement(c.par, m.comps, locations)
            if len(trial.comp_at) != len(locations) or not branch_frames.preserves_axes(m, pl, trial):
                continue
            paths, saved = [], 0
            for net, tr in parts.items():
                lines = []
                for u, v in tr["segments"]:
                    x, y = shift((net, u), u), shift((net, v), v)
                    saved += v[axis]-u[axis] - abs(y[axis]-x[axis])
                    if x != y:
                        lines.append((x, y))
                paths.append((net, lines))
            if saved >= 0:
                yield saved, sum(shifts[i] for i in moved), moved, trial, paths


def _frame(par, scene, paths, deadline):
    band = interior.plan(par, scene, deadline)
    cost, spans = band.exposure(paths, scene) if band else ((0, 0), {})
    return cost, spans, interior.far_tracks(paths, scene)


def _centred_loads(m, mates, before, after, clearance):
    """Keep paired loads centred on their local feed or across the core.

    A load can be on the right row yet lose the mirror axis when just
    one arm slides. Use a whole-core reference only for supply pairs.
    """
    for i, j in mates:
        if before.pos_of(i)[1] != before.pos_of(j)[1]:
            continue
        shared = set(m.nodes[i].values()).intersection(m.nodes[j].values())
        if not shared:
            continue

        def offset(pl, targets):
            xs = [spine(pl, m, k) for k in targets]
            return abs(spine(pl, m, i) + spine(pl, m, j) - min(xs) - max(xs)) / 2

        for net in shared:
            if net in m.rails:
                targets = list(m.gates)
                if len(targets) < 2:
                    continue
            else:
                targets = [k for k, p in m.taps[net] if k not in (i, j)]
                if len(targets) != 1:
                    continue
            old = offset(before, targets)
            if old <= 1.5*clearance and offset(after, targets) > old+clearance/2:
                return False
    return True


def _best(c, m, pl, routed, deadline):
    scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline)
    paths, before, _ = routed
    occ = scene.prepare_occupied(dict(paths))
    options = _moves(c, m, pl, scene, occ.topologies, deadline)
    mates = branch_frames.companion_pairs(m)
    frame, spans, reach = _frame(c.par, scene, paths, deadline)
    clearance = scene.options.cross_clearance
    best = None
    high = 0
    for _, motion, moved, trial, wires in nsmallest(14, options, key=lambda job: (-job[0], job[1])):
        if (branch_frames.split_pair(mates, pl, trial, moved)
                or not _centred_loads(m, mates, pl, trial, clearance)):
            continue
        fresh = static_pose(c, "contact_chains", trial, {}, deadline)
        if not fresh or not _clear_markers(fresh.scene, deadline):
            continue
        try:
            data = validate_final_routes(c.par, c.nets, trial, c.index, wires, c.options, deadline)
        except RoutingValidationError:
            continue
        runs, after, _ = data
        wire, bends, crosses = (before[k]-after[k] for k in ("wirelength", "bends", "crossings"))
        if bends < 1 or wire < 0 or crosses < 0:
            continue
        rank = 72*bends + 124*crosses + wire - .32*motion
        if rank <= high:
            continue
        cost, outside, depth = _frame(c.par, fresh.scene, runs, deadline)
        if (any(a > b for a, b in zip(cost, frame))
                or interior.moved_return(spans, outside, clearance)
                or interior.deepened(reach, depth, clearance)):
            continue
        board = fresh.scene.prepare_occupied(dict(runs))
        if any(not control_trees._simple(fresh.scene, n, tr, occ.topologies[n], deadline)
               for n, tr in board.topologies.items() if len(fresh.scene.pins[n]) > 1):
            continue
        if not tree_exchange.spaced(scene, occ, board, deadline):
            continue
        high = rank
        best = trial, data, {
            m.names[i]: [v-u for u, v in zip(pl.pos_of(i), trial.pos_of(i))]
            for i in sorted(moved)}
    return best


def refine(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step != 2 or any(p.get("fixed") for p in c.comps)
            or getattr(pl, "passive_module_guides", None)
            or getattr(pl, "power_connections", None) is not None or not routed[1]["bends"]):
        return
    m = c.incidence or topology.port_roles(c.par, c.comps)
    if not m:
        return
    for _ in range(2):
        best = _best(c, m, pl, routed, deadline)
        if not best:
            break
        pl, routed, _ = best
        yield best

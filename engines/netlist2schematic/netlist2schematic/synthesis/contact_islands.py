"""Translate entire contact strips, including dependent device pins and junctions."""
from collections import defaultdict
from time import perf_counter

from netlist2schematic.plugins.composition.compaction import spine
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import build_scene, canonical_topology, check_deadline
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from . import branch_frames


def _link(adj, a, b):
    adj[a].add(b)
    adj[b].add(a)


def _island(adj, start):
    group = {start}
    queue = [start]
    while queue:
        for v in adj.get(queue.pop(), ()):
            if v not in group:
                group.add(v)
                queue.append(v)
    return group


def _hold_centres(ties, m, pl):
    """Use the same x displacement for a centred trunk and both arms.

    A displacement crosses to another strip only through actual continuity or
    a verified fork. A shared supply alone must not glue every strip together.
    """
    for a, b, tail, _ in branch_frames.feeds(m, pl):
        _link(ties, a, tail)
        _link(ties, b, tail)
    for a, b, role in m.peers:
        if (role in ("fork", "cross") and pl.pos_of(a)[1] == pl.pos_of(b)[1]):
            _link(ties, a, b)


def _orders(c, m, pl, parts, axis, adjustable, targets, deadline):
    """Moving in x ties vertical tracks, plus all terminals of every incident symbol."""
    ties = defaultdict(set)
    ordered = {}
    for i in range(len(m.comps)):
        level = spine(pl, m, i) if axis == 0 else pl.pos_of(i)[1]
        if level in ordered:
            _link(ties, i, ordered[level])
        ordered[level] = i
    if axis == 0:
        _hold_centres(ties, m, pl)
    for net in parts:
        for cid, pin in c.nets[net]:
            i = c.index[cid]
            _link(ties, (net, tuple(pl.pin_world(i, pin))), i)
    for n, tree in parts.items():
        check_deadline(deadline, 'track_islands')
        for a, b in tree['segments']:
            if a[axis] == b[axis]:
                _link(ties, (n, a), (n, b))
    coords = sorted(ordered.items())
    for n, tree in parts.items():
        if n not in targets:
            continue
        adj = tree['adjacency']
        for a, b in tree['segments']:
            if a[axis] == b[axis] or a in tree['pin_points'] or b in tree['pin_points']:
                continue
            bends = int(len(adj[a]) == 2) + int(len(adj[b]) == 2)
            gap = abs(b[axis] - a[axis])
            if not bends or gap > 4 * c.options.cross_clearance or gap % 2:
                continue
            check_deadline(deadline, 'track_jogs')
            for p, q in ((a, b), (b, a)):
                moving = _island(ties, (n, p))
                if (n, q) in moving:
                    continue
                if any(isinstance(j, int) and j not in adjustable for j in moving):
                    continue
                step = q[axis] - p[axis]
                # Preserve the order of independent columns and tiers. Adjacent
                # columns may become one; validation checks the actual bodies.
                levels = [x + step * (i in moving) for x, i in coords]
                if levels != sorted(levels):
                    continue
                count = sum(i in moving for _, i in coords)
                if count and gap > 32:
                    continue
                yield (-bends, count, gap, axis, p, q, n), moving, step


def _slide(c, pl, parts, axis, moving, step):
    def shift(ref, p):
        if ref not in moving:
            return p
        x, y = p
        return (x + step, y) if axis == 0 else (x, y + step)

    positions = {i: (*shift(i, pl.pos_of(i)), o) for i, o in enumerate(pl.orient)}
    trial = placement(c.par, c.comps, positions)
    if len(trial.comp_at) != len(c.comps):
        return None
    paths = []
    for n, t in parts.items():
        lines = []
        for a, b in t['segments']:
            x, y = shift((n, a), a), shift((n, b), b)
            if x != y:
                lines.append((x, y))
        paths.append((n, lines))
    return trial, paths


def coalesce(c, pl, session, adjustable, targets, deadline):
    """Yield only verified improvements. A rejected transaction never mutates its parent."""
    m = c.incidence or port_roles(c.par, c.comps)
    if (not m or not c.options or c.options.grid_step != 2
            or not session[1]['bends']
            or getattr(pl, 'power_connections', None) is not None
            or getattr(pl, 'passive_module_guides', None)
            or any(v.get('fixed') for v in c.comps)):
        return
    remaining = 14
    for _ in range(3):
        scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline)
        parts = {n: canonical_topology(lines, scene.all_pins[n], deadline=deadline)
                 for n, lines in session[0]}
        jobs = [job for k in (0, 1) for job in _orders(
                c, m, pl, parts, k, adjustable, targets, deadline)]
        done = set()
        for priority, moving, step in sorted(jobs, key=lambda j: j[0]):
            check_deadline(deadline, 'track_slide')
            axis = priority[3]
            key = (axis, frozenset(moving), step)
            if key in done:
                continue
            done.add(key)
            proposal = _slide(c, pl, parts, axis, moving, step)
            if not proposal:
                continue
            other, paths = proposal
            if not branch_frames.preserves_axes(m, pl, other):
                continue
            if not remaining or perf_counter() >= deadline:
                return
            remaining -= 1
            try:
                candidate = validate_final_routes(c.par, c.nets, other, c.index, paths,
                                                  options=c.options, deadline=deadline)
            except RoutingValidationError:
                continue
            a, b = session[1], candidate[1]
            if (b['crossings'] > a['crossings'] or b['bends'] >= a['bends']
                    or b['wirelength'] > a['wirelength']):
                continue
            candidate[2]['router'] = 'joint-tracks-v2'
            pl, session = other, candidate
            yield pl, session
            break
        else:
            return

"""Fit a private RLC run and its leads into a shared orthogonal span.

Only the two terminal edges and private series nets are movable. The host
nets keep their trees, including every other port. Symbol bodies occupy
space on the span and separate different nets, they are never shorted.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import product

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import (
    canonical_topology, check_deadline, merge_runs, segment_hits_rect, segment_distance,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from .branch_frames import companion_pairs
from .bridge_lanes import RLC, _bounds, bridges
from .contact_columns import _clear_markers
from .search import static_pose


@dataclass(frozen=True)
class Port:
    contact: tuple
    tail: tuple
    fixed: tuple
    direction: tuple | None


def _distance(a, b):
    return abs(a[0]-b[0]) + abs(a[1]-b[1])


def _port(scene, trees, net, item):
    """Trim to the first fork or other terminal, never through either."""
    tree = trees[net]
    pins = {p.point: p for p in scene.pins[net]}
    start = [pt for pt, p in pins.items() if p.component == item]
    graph = tree["adjacency"]
    if len(start) != 1 or len(graph.get(start[0], ())) != 1:
        return None
    point = start[0]
    prev = None
    tail = []
    while True:
        new, = graph[point] - {prev}
        tail.append(tuple(sorted((point, new))))
        prev, point = point, new
        if point in pins or len(graph[point]) != 2:
            break
    retained = tuple(sorted(set(tree["segments"]) - set(tail)))
    return Port(point, tuple(tail), retained, pins[point].direction if point in pins else None)


def _sites(port, goal):
    """A former T tap may slide along its intact host rail."""
    yield port.contact
    if port.direction is not None:
        return
    options = set()
    for a, b in merge_runs(port.fixed):
        axis = int(a[0] == b[0])
        for t in (goal[axis], port.contact[axis], geometry.snap((a[axis]+b[axis])/2)):
            if a[axis]+16 <= t <= b[axis]-16:
                options.add(_at(axis, t, a[1-axis]))
    options.discard(port.contact)
    yield from sorted(options, key=lambda p: (_distance(p, goal), p))[:4]


def _at(axis, x, y):
    return (y, x) if axis else (x, y)


def _transverse(left, right, origins, deadline):
    """Drop a whole chain between two parallel host runs, moving both T taps.

    Projecting either old tap onto the opposite tree can miss the entire
    overlap. Search the common open interval directly instead.
    """
    if left.direction is not None or right.direction is not None:
        return
    spans = set()
    for (a, b), (u, v) in product(merge_runs(left.fixed), merge_runs(right.fixed)):
        check_deadline(deadline, "bridge_spans")
        axis = int(a[0] == b[0])
        if u[1-axis] != v[1-axis] or a[1-axis] == u[1-axis]:
            continue
        lo = max(a[axis], u[axis])+16
        hi = min(b[axis], v[axis])-16
        if hi < lo:
            continue
        for z in [geometry.snap((lo+hi)/2), *(q[axis] for q in origins), lo, hi]:
            if lo <= z <= hi:
                spans.add((_at(axis, z, a[1-axis]), _at(axis, z, u[1-axis])))
    yield from sorted(spans, key=lambda p: (_distance(*p), p))[:18]


def _paths(a, b, origins):
    """Straight or dogleg, with both orientations of a side channel."""
    if a == b:
        return
    if a[0] == b[0] or a[1] == b[1]:
        yield (a, b)
    for axis in (0, 1):
        k = 1-axis
        if a[axis] == b[axis]:
            continue
        if a[k] != b[k]:
            yield (a, _at(axis, b[axis], a[k]), b)
        lanes = [geometry.snap((a[k]+b[k])/2)]
        lanes.extend(p[k] for p in origins)
        for d in (56, 84):
            lanes.extend((min(a[k], b[k])-d, max(a[k], b[k])+d))
        for h in dict.fromkeys(lanes):
            if h not in (a[k], b[k]):
                yield (a, _at(axis, a[axis], h), _at(axis, b[axis], h), b)


def _faces(port, p, q):
    if port.direction is None:
        return True
    dx, dy = port.direction
    return (q[0]-p[0])*dx + (q[1]-p[1])*dy > 0


def _row(c, m, run, a, b):
    """Measure pin offsets after rotation, then distribute the free space."""
    axis = int(a[0] == b[0])
    sign = 1 if a[axis] < b[axis] else -1
    face = (("west", "east"), ("north", "south"))[axis][sign < 0]
    symbols = []
    for i, n, _ in run:
        kind = m.types[i]
        p, = (p for p, node in m.nodes[i].items() if node == n)
        q, = (q for q in m.nodes[i] if q != p)
        o = geometry.direction(c.par, kind, p, face)
        left, right = (c.par.pin_pos(kind, o, pin)[axis] for pin in (p, q))
        symbols.append((i, o, left, right))
    free = _distance(a, b) - sum(abs(r-l) for _, _, l, r in symbols)
    if free < 40 + 36*(len(run)-1):
        return
    margin = min(64, geometry.snap(free/(len(run)+1)))
    step = min(52, geometry.snap((free-40)/max(1, len(run)-1)))
    spare = free-step*(len(run)-1)
    for gap in dict.fromkeys((geometry.snap(spare/2), margin, spare-margin, 24, spare-24)):
        if gap < 18 or gap > spare-18:
            continue
        station = a[axis] + gap*sign
        positions, edges = {}, []
        for i, o, left, right in symbols:
            origin = station-left
            finish = origin+right
            level = a[1-axis]
            positions[i] = (*_at(axis, origin, level), o)
            edges.append((_at(axis, station, level), _at(axis, finish, level)))
            station = finish + step*sign
        yield positions, edges


def _proposals(c, m, pl, run, ports, deadline):
    left, right = ports
    origins = [pl.pos_of(i) for i, _, _ in run]
    choices = []
    pairs = tuple(product(_sites(left, right.contact), _sites(right, left.contact)))
    transverse = [s for s in _transverse(left, right, origins, deadline) if s not in pairs]
    for a, b in (*transverse, *pairs):
        for path in (_paths(a, b, origins) if (a, b) in pairs else ((a, b),)):
            check_deadline(deadline, "bridge_spans")
            if not _faces(left, a, path[1]) or not _faces(right, b, path[-2]):
                continue
            lines = list(zip(path, path[1:]))
            score = sum(_distance(*s) for s in lines) + 52*(len(lines)-1)
            if len(run) > 1 and len(lines) == 3 and a[0] == b[0]:
                # Leave a caption column between the main stack and its
                # side branch. If the wider option is blocked, try closer.
                score += 3*max(0, 84-abs(a[0]-path[1][0]))
            for k, (p, q) in enumerate(lines):
                for rank, (slots, pieces) in enumerate(_row(c, m, run, p, q)):
                    revised = {run[0][1]: [*left.fixed, *lines[:k], (p, pieces[0][0])],
                               run[-1][2]: [*right.fixed, (pieces[-1][1], q), *lines[k+1:]]}
                    for (_, _, net), s, t in zip(run, pieces, pieces[1:]):
                        revised[net] = [(s[1], t[0])]
                    change = sum(_distance(pl.pos_of(i), pt) for i, pt in slots.items())
                    choices.append(((score, rank, change, path), slots, revised))
    yield from sorted(choices, key=lambda x: x[0])


def _clear(scene, c, m, change, fixed, extra):
    # A new symbol cannot occupy a fixed wire. Check only unchanged traces:
    # the two severed leaves and every private link are being replaced.
    for i, pos in change.items():
        box = _bounds(c.par, m.types[i], pos, c.options.halo)
        if any(segment_hits_rect(a, b, box) for _, a, b in fixed):
            return False
        for j, rect in scene.body_rects:
            if (j not in change and max(rect[0], box[0]) <= min(rect[2], box[2])
                    and max(rect[1], box[1]) <= min(rect[3], box[3])):
                return False
    for n, a, b in extra:
        if any(j not in change and segment_hits_rect(a, b, rect)
               and not scene.body_allowed(n, a, b, j, rect) for j, rect in scene.body_rects):
            return False
        for other, u, v in fixed:
            if (other != n and (u[0] == v[0]) == (a[0] == b[0])
                    and segment_distance(a, b, u, v) < c.options.center_spacing):
                return False
    return True


def _terminations(m):
    """Walk from a supply to the first host, not through a sensed node."""
    for end in m.rails:
        for item, _ in sorted(m.taps[end], key=lambda pair: m.keys[pair[0]]):
            if m.types[item] not in RLC:
                continue
            run = []
            node = end
            while len(run) < 4 and m.types[item] in RLC:
                other = set(m.nodes[item].values()) - {node}
                if len(other) != 1:
                    break
                start, = other
                if start in m.rails or len(m.taps[start]) < 2:
                    break
                run.insert(0, (item, start, node))
                outside = [j for j, _ in m.taps[start] if j != item]
                if len(outside) != 1 or m.types[outside[0]] not in RLC:
                    if outside:
                        yield tuple(run)
                    break
                node, item = start, outside[0]


def _drops(c, m, pl, run, port, deadline):
    # Align to real, existing device tiers when possible. Keep the terminal
    # supply end outboard, including when the private path was folded back.
    sign = m.rails[run[-1][2]]
    head = run[0][1]
    origins = [pl.pos_of(i) for i, _, _ in run]
    last = origins[-1]
    sites = tuple(_sites(port, last))
    choices = []
    length = 0
    specs = []
    for i, net, _ in run:
        pin, = (p for p, n in m.nodes[i].items() if n == net)
        face = "north" if sign > 0 else "south"
        o = geometry.direction(c.par, m.types[i], pin, face)
        width = abs(c.par.pin_pos(m.types[i], o, pin)[1])
        specs.append((i, o, width))
        length += 2*width+44
    occupied = {pl.pos_of(j)[1] for j in range(len(m.types))}
    # Establish the far end of a supply leg first. Origins of different
    # symbols need not share an ordinate when the actual rail pins do.
    peers = {pl.pin_world(j, p)[1] for j, p in m.taps[run[-1][2]]
             if j != run[-1][0] and pl.pin_dir(j, p) == ("south" if sign > 0 else "north")}
    rows = {h - sign*specs[-1][2] for h in peers}
    bound = last[1] in rows and pl.orient[run[-1][0]] == specs[-1][1]
    abscissae = [x for x, _ in origins]
    for a in sites:
        check_deadline(deadline, "bridge_spans")
        xs = [a[0], *abscissae]
        if port.direction:
            xs.extend(a[0] + port.direction[0]*d for d in (42, 68, 90))
        heights = occupied | rows
        heights.update(a[1]+sign*(length-specs[-1][2]-44+d) for d in (24, 38, 60))
        for y in sorted(heights):
            gap = (y-a[1])*sign - (length-specs[-1][2]-44)
            step = 44
            if len(run) > 1 and y in rows and gap < 24:
                # Give the feeding stub room by distributing a small deficit
                # across internal gaps. The static and route guards still apply.
                step = max(32, 44-geometry.snap((24-gap)/(len(run)-1)))
                gap += (44-step)*(len(run)-1)
            if gap < 18 or gap > 144:
                continue
            for x in dict.fromkeys(xs):
                if x != a[0] and abs(x-a[0]) < 18:
                    continue
                elbow = (x, a[1])
                if not _faces(port, a, elbow if x != a[0] else (x, y)):
                    continue
                slots, links = {}, {head: list(port.fixed)}
                if x != a[0]:
                    links[head].append((a, elbow))
                at = a[1]
                for i, o, half in specs:
                    n = run[len(slots)][1]
                    entry = at + sign*(step if slots else gap)
                    slots[i] = (x, entry+sign*half, o)
                    links.setdefault(n, []).append(((x, at), (x, entry)))
                    at = entry+sign*half*2
                cost = (gap + abs(x-a[0]) + 52*(x != a[0]) + 20*(y not in occupied)
                        + (96 if bound else 40)*(y not in rows))
                choices.append(((cost, _distance(last, (x, y))), slots, links))
    yield from sorted(choices, key=lambda x: x[0])


def _breaks_tier(m, pl, change):
    """Protect a row of like passive devices when only lead length improves."""
    for i, (_, y, o) in change.items():
        old_y = pl.pos_of(i)[1]
        if y == old_y and o % 2 == pl.orient[i] % 2:
            continue
        if any(j not in change and kind == m.types[i] and pl.pos_of(j)[1] == old_y
               and pl.orient[j] % 2 == pl.orient[i] % 2 for j, kind in enumerate(m.types)):
            return True
    return False


def _try(c, m, pl, routes, run, ports, deadline, scene):
    old = routes[1]
    old_slots = {i: (*pl.pos_of(i), o) for i, o in enumerate(pl.orient)}
    kept = {run[0][1]: ports[0].fixed}
    if len(ports) == 2:
        kept[run[-1][2]] = ports[1].fixed
        proposals = _proposals(c, m, pl, run, ports, deadline)
    else:
        proposals = _drops(c, m, pl, run, ports[0], deadline)
    kept.update({n: () for _, _, n in run[:-1]})
    fixed = [(n, a, b) for n, seg in routes[0] for a, b in kept.get(n, seg)]
    available = sum(_distance(*s) for n, seg in routes[0] if n in kept for s in seg)
    checked = 0
    for j, (_, change, revised) in enumerate(proposals):
        if j >= 256 or checked >= 8:
            return
        check_deadline(deadline, "bridge_spans")
        if sum(_distance(*s) for seg in revised.values() for s in seg) > available:
            continue
        extra = [(n, a, b) for n, seg in revised.items() for a, b in seg[len(kept[n]):]]
        if not _clear(scene, c, m, change, fixed, extra):
            continue
        checked += 1
        trial = geometry.placement(c.par, c.comps, {**old_slots, **change})
        pose = static_pose(c, "bridge_spans", trial, {}, deadline)
        if pose is None or not _clear_markers(pose.scene, deadline):
            continue
        paths = [(net, revised.get(net, seg)) for net, seg in routes[0]]
        try:
            session = validate_final_routes(c.par, c.nets, trial, c.index, paths,
                                            c.options, deadline)
        except RoutingValidationError:
            continue
        gain = {k: old[k]-session[1][k] for k in ("wirelength", "crossings", "bends")}
        if (min(gain.values()) >= 0 and
                (gain["bends"] or gain["crossings"] or
                 (gain["wirelength"] >= (84 if len(run) == 1 else 48)
                  and not _breaks_tier(m, pl, change)))):
            return trial, session, dict(parts=[m.names[i] for i in change], saved=gain)


def refine(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step != 2 or any(p.get("fixed") for p in c.comps)
            or getattr(pl, "passive_module_guides", None)
            or getattr(pl, "power_connections", None) is not None
            or not any(p["symbol"] in RLC for p in c.comps)):
        return
    m = c.incidence or port_roles(c.par, c.comps)
    if not m or not m.gates:
        return
    paired = {i for pair in companion_pairs(m) for i in pair}
    runs = [r for r in (*bridges(m), *_terminations(m)) if not any(i in paired for i, _, _ in r)]
    if not runs:
        return
    for _ in range(3):
        check_deadline(deadline, "bridge_spans")
        base = static_pose(c, "original", pl, {}, deadline)
        if not base:
            return
        trees = {n: canonical_topology(lines, base.scene.all_pins[n], deadline)
                 for n, lines in routed[0]}
        choices = []
        for run in runs:
            if any(n not in trees and n not in m.rails for i, a, b in run for n in (a, b)):
                continue
            ports = (_port(base.scene, trees, run[0][1], run[0][0]),)
            if run[-1][2] not in m.rails:
                ports += (_port(base.scene, trees, run[-1][2], run[-1][0]),)
            if not all(ports):
                continue
            edges = [s for p in ports for s in p.tail]
            edges += [s for _, _, n in run[:-1] for s in trees[n]["segments"]]
            turns = len(edges) - len(run) - len(ports) + 1
            if turns <= 0:
                continue
            cost = sum(_distance(*s) for s in edges)+52*turns
            choices.append((-cost, run, ports))
        for _, run, ports in sorted(choices, key=lambda x: x[0])[:4]:
            alt = _try(c, m, pl, routed, run, ports, deadline, base.scene)
            if alt:
                pl, routed, move = alt
                runs.remove(run)
                yield alt
                break
        else:
            return

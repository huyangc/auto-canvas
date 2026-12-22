"""Locate an RLC bridge on the wire it would span.

A connection used here is a geometric hint only: every device and pin stays
in the original graph. Private series junctions can move together. A branch,
a parallel return or a tap always terminates a run.
"""
from itertools import product

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import estimate, shape
from netlist2schematic.routing.routing_rules import check_deadline, segment_hits_rect

RLC = frozenset(("capacitor", "inductor", "resistor"))


def bridges(m):
    """Walk from actual outside contacts. Never cut an unanchored cycle."""
    free = {i for i, kind in enumerate(m.types)
            if kind in RLC and len(set(m.nodes[i].values())) == 2
            and not any(n in m.rails for n in m.nodes[i].values())}

    def join(net):
        return len(m.taps[net]) == 2 and all(j in free for j, p in m.taps[net])

    found = set()
    for i in sorted(free, key=m.keys.__getitem__):
        for begin in m.nodes[i].values():
            if join(begin) or len(m.taps[begin]) < 2:
                continue
            run, a, part = [], begin, i
            while len(run) < 4:
                b, = set(m.nodes[part].values()) - {a}
                run.append((part, a, b))
                if not join(b):
                    ids = frozenset(j for j, _, _ in run)
                    ends = (begin, b)
                    if (begin != b and ids not in found and len(m.taps[b]) > 1
                            and any(j in m.gates for n in ends for j, _ in m.taps[n])):
                        # A pair attached to exactly the same nets is a bank.
                        # Do not extract a member and leave its parallel behind.
                        if len(run) == 1 and any(
                                j != i and j in free and set(m.nodes[j].values()) == set(ends)
                                for j, _ in m.taps[begin]):
                            break
                        found.add(ids)
                        yield tuple(run)
                    break
                part, = (j for j, _ in m.taps[b] if j != part)
                a = b


def port(pl, i, p):
    x, y = pl.pin_world(i, p)
    return x, y, pl.pin_dir(i, p)


def contacts(m, pl, run):
    ends = (run[0][1], run[-1][2])
    inside = {i for i, a, b in run}
    return [sorted(port(pl, j, p) for j, p in m.taps[n] if j not in inside)
            for n in ends]


def distance(par, a, b):
    """Charge exits in their true directions before estimating the turns."""
    x, y, p = a
    xx, yy, q = b
    u, v = par.DIR_VEC[p]
    i, j = par.DIR_VEC[q]
    dx, dy = xx - x + 16 * (i-u), yy - y + 16 * (j-v)
    turns = 1 if u*j or v*i else 2 * int(u*dy != v*dx or p == q)
    wrong = int(dx*u + dy*v < 0 or dx*i + dy*j > 0)
    return abs(dx) + abs(dy) + 28*turns + 48*wrong


def reach(par, m, pl, run, sides):
    targets, end = sides
    total = 0
    for i, a, b in run:
        head, = (p for p, net in m.nodes[i].items() if net == a)
        tail, = (p for p, net in m.nodes[i].items() if net == b)
        start = port(pl, i, head)
        total += min(distance(par, z, start) for z in targets)
        targets = [port(pl, i, tail)]
    return total + min(distance(par, targets[0], z) for z in end)


def lanes(par, m, run, first, last):
    """Map a path to a line between contacts or the empty flank of that line."""
    for dim in (0, 1):
        other = 1-dim
        delta = last[dim]-first[dim]
        signs = (1, -1) if delta == 0 else (1 if delta > 0 else -1,)
        for sign in signs:
            face = (("west", "east"), ("north", "south"))[dim][int(sign < 0)]
            origins = []
            # Account for the exact size of each symbol, including longer coils.
            pos = 0
            for i, a, b in run:
                part = m.types[i]
                p, = (p for p, net in m.nodes[i].items() if net == a)
                q, = (p for p, net in m.nodes[i].items() if net == b)
                orient = geometry.direction(par, part, p, face)
                pos += abs(par.pin_pos(part, orient, p)[dim])
                origins.append((i, pos, orient))
                pos += abs(par.pin_pos(part, orient, q)[dim]) + 36
            width = pos-36
            mid = (first[dim]+last[dim]-sign*width)/2
            shifts = [mid]
            if abs(delta) > width+100:
                shifts.extend([first[dim]+sign*46, last[dim]-sign*(46+width)])
            lines = [first[other], last[other], (first[other]+last[other])/2]
            for anchor in (first, last):
                slope = par.DIR_VEC[anchor[-1]][other]
                if slope:
                    lines.extend(anchor[other]+slope*w for w in (28, 52, 82))
                elif abs(first[other]-last[other]) < 90:
                    lines.extend(anchor[other]+w for w in (-86, 86))
            for level, offset in product(dict.fromkeys(lines), shifts):
                change = {}
                for i, station, o in origins:
                    t, h = geometry.snap(offset+sign*station), geometry.snap(level)
                    change[i] = (h, t, o) if dim else (t, h, o)
                yield change


def retained(leader, pose):
    """Keep third-party tracks unless a new pin, exit or body intersects them."""
    scene = pose.scene
    original = leader.pose.placement
    moved = {i for i, (a, b) in enumerate(zip(shape(original), shape(pose.placement))) if a != b}
    touched = {n for i in moved for n in original.comps[i]["nodes"].values()}
    boxes = [box for i, box in scene.body_rects if i in moved]
    for net in touched:
        for p in scene.pins.get(net, ()):
            if p.component in moved:
                d = scene.options.cross_clearance
                x, y = p.point
                u, v = p.escape
                boxes.append((min(x, u)-d, min(y, v)-d, max(x, u)+d, max(y, v)+d))
    return {n: lines for n, lines in leader.paths if n not in touched and n in scene.pins
            and not any(segment_hits_rect(a, b, rect)
                        for rect in boxes for a, b in lines)}


def _bounds(par, kind, pose, padding):
    x, y, orient = pose
    box = par.GEO_DOC[kind]["orientations"][orient]["viewBoxAABB"]
    x, y = x + box["x"], y + box["y"]
    return (x-padding, y-padding, x+box["width"]+padding, y+box["height"]+padding)


def openings(par, m, reserved, change, halo):
    """Project a blocked run to the nearest open strip along either axis.

    The limits come from the symbol bounds and the routing halo. Moving
    every member equally preserves private junctions and series order.
    """
    boxes = [_bounds(par, m.types[i], pt, halo) for i, pt in change.items()]
    spans = [[], []]
    for k, other in reserved.items():
        if k in change:
            continue
        for box in boxes:
            for dim in (0, 1):
                t = 1-dim
                if box[t] < other[t+2] and other[t] < box[t+2]:
                    spans[dim].append((other[dim]-box[dim+2], other[dim+2]-box[dim]))
    if not any(a < 0 < b for a, b in spans[0]):
        yield change
        return
    for dim, blocked in enumerate(spans):
        for sign in (1, -1):
            shift = 0
            for a, b in sorted((a, b) if sign > 0 else (-b, -a) for a, b in blocked):
                if a < shift < b:
                    # Leave room for a perpendicular pin escape.
                    shift = geometry.snap(b + 6)
            if 0 < shift <= 96:
                dx, dy = (0, sign*shift) if dim else (sign*shift, 0)
                yield {i: (x+dx, y+dy, o) for i, (x, y, o) in change.items()}


def choices(c, m, pl, deadline):
    roles = []
    slots = dict(enumerate(shape(pl)))
    for run in bridges(m):
        sides = contacts(m, pl, run)
        old = reach(c.par, m, pl, run, sides)
        if old > 100:
            roles.append((old, run, sides))
    if not roles:
        return
    halo = c.options.halo
    reserved = {i: _bounds(c.par, m.types[i], pos, halo) for i, pos in slots.items()}
    base = estimate(m, pl, c.index, c.nets)
    seen = set()
    for old, run, sides in sorted(roles, key=lambda x: -x[0])[:5]:
        anchors = sorted(product(*sides), key=lambda p: (distance(c.par, *p), p))
        for a, b in anchors[:3]:
            offsets = (alt for layout in lanes(c.par, m, run, a, b)
                       for alt in openings(c.par, m, reserved, layout, halo))
            for change in offsets:
                check_deadline(deadline, "bridge_path")
                key = tuple(change.items())
                if key in seen:
                    continue
                seen.add(key)
                trial = geometry.placement(c.par, c.comps, {**slots, **change})
                gain = old - reach(c.par, m, trial, run, sides)
                if gain >= 68:
                    delta = estimate(m, trial, c.index, c.nets)-base
                    if delta <= min(36, gain*.25):
                        yield delta - .4*gain, gain, trial
                if len(seen) >= 100:
                    return

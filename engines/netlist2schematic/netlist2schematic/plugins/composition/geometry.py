"""Turn an ordered set of paths into device coordinates using the true pin geometry."""

import random
from itertools import product
from time import perf_counter

from .stacks import columns, order_stacks, stack_cover
from .topology import ACTIVE


def snap(x):
    return round(x / 2) * 2


def placement(par, comps, slots):
    pl = par.Placement(comps, random.Random(0))
    pl.column_x = sorted({x for x, _, _ in slots.values()})
    pl.row_y = sorted({y for _, y, _ in slots.values()})
    pl.comp_at = {}
    for i, (x, y, orient) in slots.items():
        pl.orient[i] = orient
        cell = pl.row_y.index(y), pl.column_x.index(x)
        pl.cell_of[i] = cell
        pl.comp_at[cell] = i
    return pl


def direction(par, kind, pin, face):
    for k, o in enumerate(par.GEO_DOC[kind]["orientations"]):
        if any(p["name"] == pin and p["direction"] == face for p in o["pins"]):
            return k
    raise ValueError("No orientation for symbol pin")


def vertical_center(m, i):
    a, b = m.vertical[i]
    lo, hi = m.depth[a], m.depth[b]
    if a in m.rails and b not in m.rails:
        return lo + 0.5
    if b in m.rails and a not in m.rails:
        return hi - 0.5
    return (lo + hi) / 2


def core(par, m, xs, ys, reverse):
    slots = {}
    from .sections import fork_faces

    phases = fork_faces(m, xs, ys)
    for i, (a, b) in m.vertical.items():
        if i not in xs:
            continue
        t, table = m.types[i], m.nodes[i]
        x, y = xs[i], ys[i]
        if i not in m.gates:
            pin = next(k for k in table if table[k] == a)
            slots[i] = x, y, direction(par, t, pin, "north")
            continue
        gate = m.gates[i]
        targets = [(j, p) for j, p in m.taps[gate] if j in xs and j != i and gate not in m.rails]
        close = [(j, p) for j, p in targets if ys[j] == y and xs[j] != x]
        face = None
        for j, k, relation in m.peers:
            if i not in (j, k):
                continue
            other = k if i == j else j
            if other not in xs or xs[other] == x:
                continue
            if relation in ("cross", "gate") and ys[other] == y and len(close) <= 1:
                face = int(xs[other] > x)
                break
            if relation == "fork" and not any(xs[j] != x for j, p in targets):
                face = int(xs[other] < x)
        if face is None and targets:
            taps = close or targets
            if any(xs[j] != x for j, p in taps):
                other = min(
                    (j for j, p in taps if xs[j] != x), key=lambda j: abs(ys[j] - y) + abs(xs[j] - x)
                )
                face = int(xs[other] > x)
        if i in phases and not reverse:
            face = phases[i]
        if face is None:
            face = int(reverse)
        pin = "D" if "D" in table else "C"
        offset = par.pin_pos(t, face, pin)[0]
        slots[i] = x - offset, y, face
    return slots


def pin_targets(par, m, slots, n):
    out = []
    for i, pin in m.taps[n]:
        if i not in slots:
            continue
        x, y, face = slots[i]
        sym = m.types[i]
        dx, dy = par.pin_pos(sym, face, pin)
        direction_name = next(
            p["direction"] for p in par.GEO_DOC[sym]["orientations"][face]["pins"] if p["name"] == pin
        )
        u, v = par.DIR_VEC[direction_name]
        out.append((x + dx, y + dy, u, v))
    return out


def legal_slot(x, y, slots, m, kind):
    for px, py, _ in slots.values():
        if abs(px - x) < (88 if kind in ACTIVE else 78) and abs(py - y) < (80 if kind in ACTIVE else 64):
            return False
    return True


def offset_points(contacts, gap=88):
    for x, y, u, v in contacts:
        yield x + u * gap, y + v * gap
        if v:
            for sign in (-1, 1):
                yield x + sign * gap, y + v * 42
        else:
            for sign in (-1, 1):
                yield x + u * gap, y + sign * 72


def wire_cost(pin, anchor, axis):
    x, y = pin
    u, v = axis
    a, b, wave, climb = anchor
    dx, dy = a - x, b - y
    penalty = 90 if dx * u + dy * v < 0 else 0
    penalty += 90 if dx * wave + dy * climb > 0 else 0
    penalty += 56 if u * wave + v * climb == -1 and dx * v != dy * u else 0
    return abs(dx) + abs(dy) + penalty


def bridge(par, m, slots, i, reverse):
    """Connect bridge endpoints jointly, including gate-only contacts."""
    t, table = m.types[i], m.nodes[i]
    active = i in m.gates
    pin = ("G" if "G" in table else "B") if active else next(iter(table))
    other = next(p for p in table if p != pin)
    left, right = (pin_targets(par, m, slots, table[p]) for p in (pin, other))
    if not left and not right:
        return None
    points = set(offset_points(left + right))
    for ux, uy, ax, ay in left + right:
        if ay:
            for gap in (36, 48):
                for n in (-1, 1):
                    points.add((ux + n * 100, uy + ay * gap))
    if active and left:
        # Keep a tied-source/drain control device outside its signal spine.
        # Its common bias net may legitimately span two outer columns.
        right = []
    for (x, y, u, v), (a, b, j, k) in product(left, right):
        points.add(((x + a) / 2, (y + b) / 2))
        if v and k:
            points.add(((x + a) / 2, y + v * 38))
        if v and j:
            points.add((x, b))
        if u and k:
            points.add((a, y))
    for x, y, u, v in left + right:
        if v:
            points.update((x + sign * 100, y + v * 40) for sign in (-1, 1))
        else:
            points.add((x + u * 76, y))
    if active:
        points.update((x + sign * 110, y + v * 20) for x, y, u, v in left for sign in (-1, 1))
    if not any(legal_slot(x, y, slots, m, t) for x, y in points):
        points.update(offset_points(left + right, 162))
    choices = []
    for xx, yy in sorted(points):
        x, y = snap(xx), snap(yy)
        if not legal_slot(x, y, slots, m, t):
            continue
        for o in range(2 if active else 4):
            c = 0
            for p, group in ((pin, left), (other, right)):
                if not group:
                    continue
                dx, dy = par.pin_pos(t, o, p)
                heading = next(
                    p1["direction"]
                    for p1 in par.GEO_DOC[t]["orientations"][o]["pins"]
                    if p1["name"] == p
                )
                c += min(wire_cost((x + dx, y + dy), target, par.DIR_VEC[heading]) for target in group)
            if active and left:
                mean_x = sum(v[0] for v in slots.values()) / len(slots)
                c += 200 * int((x - mean_x) * (1 if o == 1 else -1) > 0)
            choices.append((c, -x if reverse else x, y, o, x))
    if choices:
        _, _, y, o, x = min(choices)
        return x, y, o
    return None


def complete(par, m, slots, reverse):
    links = sorted((k for k in m.links if k not in slots), key=lambda i: m.keys[i], reverse=reverse)
    while links:

        def strength(i):
            return sum(any(k in slots for k, _ in m.taps[n]) for n in set(m.nodes[i].values()))

        i = max(links, key=strength)
        pos = bridge(par, m, slots, i, reverse)
        if pos is None:
            return None
        slots[i] = pos
        links.remove(i)
    return slots


def arrangements(par, m, deadline):
    from .fold import folded_orders, panel
    from .ladders import common_terminal, passive_ladder
    from .sections import access, spine_orders

    yield from panel(par, m)
    yield from access(par, m)
    yield from passive_ladder(par, m)
    yield from common_terminal(par, m)
    from .corridors import chains as bridges
    from .corridors import reserve

    paths = bridges(m)
    chains, owner, floating = stack_cover(m)
    orders = order_stacks(m, chains, owner, floating, deadline)
    seen = set()
    from .blocks import cross_block, midpoint_bands

    references = list(spine_orders(m, chains, owner, orders))
    yield from cross_block(par, m, chains, owner, floating, paths)
    yield from midpoint_bands(par, m, owner, floating, references, paths)
    from .domains import reflections, shaped

    nested = list(reflections(m, chains, owner, floating, orders))
    nested.extend(folded_orders(m, chains, owner, floating, orders))
    for order in dict.fromkeys([*nested, *references, *orders]):
        x = columns(order, floating)
        for reverse, (dx, dy) in product([False, True], [(106, 100), (124, 116), (148, 144)]):
            if perf_counter() >= deadline:
                return
            xs = {i: 120 + snap(x[k] * dx) for i, k in owner.items()}
            ys = {i: 100 + snap((vertical_center(m, i) - 0.5) * dy) for i in owner}
            if reverse:
                ys = shaped(m, xs, ys)
            if paths:
                frame = reserve(par, m, xs, ys, reverse, paths)
                if frame and len({pt[:2] for pt in frame.values()}) == len(frame):
                    result = placement(par, m.comps, frame)
                    result.corridor = True
                    yield result
            slots = complete(par, m, core(par, m, xs, ys, reverse), reverse)
            if not slots or len({(x0, y0) for x0, y0, _ in slots.values()}) != len(slots):
                continue
            key = tuple(slots[i] for i in range(len(slots)))
            if key not in seen:
                seen.add(key)
                yield placement(par, m.comps, slots)

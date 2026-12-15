"""Assemble a small number of port-led projections before route evaluation."""

from collections import defaultdict
from time import perf_counter

from .arms import correspondence
from .geometry import core, placement, snap
from .port_paths import boundaries, groups_at_ports, reverse, services, skeleton
from .ribbons import permutations
from .tiers import panels, tiers


def priced(par, m, initial, extension, known):
    x0, x1 = min(v[0] for v in initial.values()), max(v[0] for v in initial.values())
    value = 0
    for i, (x, y, o) in extension.items():
        for k, (a, b, _p) in initial.items():
            # Cheap screen only. The real scene will prove all clearances.
            if abs(a - x) < (69 if k in m.gates else 54) and abs(b - y) < (
                78 if k in m.gates else 63
            ):
                return
        value += 0.03 * max(x0 - x, x - x1, 0)
        for p, n in m.nodes[i].items():
            if n in m.rails:
                continue
            u, v = par.pin_pos(m.types[i], o, p)
            targets = known.get(n)
            if targets:
                value += min(
                    abs(x + u - a)
                    + abs(y + v - b)
                    + 40 * (x + u != a and y + v != b)
                    + 32 * int(u * (a - x) < 0 or v * (b - y) < 0)
                    for a, b in targets
                )
    return value


def populate(par, m, taps, core_slots, center, paths, phase, reverse_order):
    pending = []
    for path, v in paths:
        a = path[0][1]
        if not taps.get(a):
            if not taps.get(v):
                return
            path, v = reverse(path, v)
            a = path[0][1]
        pending.append((path, v))

    def priority(z):
        path, v = z
        tip = path[0][1]
        return (
            int(not taps.get(v)),
            int(v not in m.rails),
            -len(path),
            -sum(1 for p, w in pending if tip in (p[0][1], w)),
            m.keys[path[0][0]],
        )

    slots = core_slots.copy()
    known = defaultdict(list)

    def record(items):
        for i, (x, y, o) in items.items():
            for p, n in m.nodes[i].items():
                if n not in m.rails:
                    a, b = par.pin_pos(m.types[i], o, p)
                    known[n].append((x + a, y + b))

    record(slots)
    for path, v in sorted(pending, key=priority, reverse=reverse_order):
        p0 = path[0][1]
        choices = []
        for j, a in enumerate(taps[p0]):
            for k, b in enumerate(taps.get(v) or [None]):
                for cost, ext in services(par, m, path, v, a, b, center, phase):
                    spacing = priced(par, m, slots, ext, known)
                    if spacing is None:
                        continue
                    choices.append((cost + spacing * 0.9 + 135 * (j + k), ext))
        if not choices:
            return
        _, ext = min(choices, key=lambda x: x[0])
        slots.update(ext)
        record(ext)
    return slots


def stations(par, m, g, deadline):
    if not m.gates or len(m.gates) == len(m.comps) or not m.gates.keys() <= m.vertical.keys():
        return
    paths = groups_at_ports(m)
    if not paths:
        return
    front = skeleton(m)
    rel = correspondence(front)
    blocks = panels(front, rel)
    if not blocks:
        return
    orders = permutations(m, blocks, (), deadline)[:4]
    # Every passive channel is addressed by at least one real device port.
    for width, rise, margin in (
        (124, 136, 54),
        (164, 150, 62),
        (190, 120, 52),
        (104, 106, 48),
        (144, 164, 64),
    ):
        for row in tiers(front, rel):
            for _, columns in orders:
                if set(columns) != m.gates.keys():
                    continue
                xs = {i: snap(x * width) + 100 for i, x in columns.items()}
                ys = {i: snap(y * rise) + 100 for i, y in row.items()}
                active = core(par, front, xs, ys, False)
                taps = boundaries(m, xs, ys, active, margin)
                for phase, reverse_order in ((1, False), (-1, False), (1, True), (-1, True)):
                    if perf_counter() > deadline:
                        return
                    initial = populate(
                        par,
                        m,
                        taps,
                        active,
                        (max(xs.values()) + min(xs.values())) / 2,
                        paths,
                        phase,
                        reverse_order,
                    )
                    if (
                        not initial
                        or len(initial) != len(m.nodes)
                        or len({v[:2] for v in initial.values()}) != len(initial)
                    ):
                        continue
                    pl = placement(par, m.comps, initial)
                    yield pl

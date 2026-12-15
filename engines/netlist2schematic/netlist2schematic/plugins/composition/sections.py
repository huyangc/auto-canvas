"""Additional placements from the two terminal sections of each signal branch.

Orders act on whole conduction columns. Feedback, supply dividers and a pair's
tail can use independent heights between the stages they serve.
"""

from .geometry import core, placement
from .ladders import slot
from .topology import CONTROL


def access(par, m):
    """Put signal taps and driven gates at the same height between rail loads."""
    if not m.gates or len(m.gates) > 2:
        return
    if len(m.gates) == 1:
        yield from one_stage(par, m)
        return
    for a, b in (tuple(m.gates), tuple(m.gates)[::-1]):
        if a not in m.vertical or b not in m.vertical:
            continue
        n = m.gates[b]
        if n not in m.vertical[a] or n in m.rails or m.gates[a] == n:
            continue
        sign = 1 if n == m.vertical[a][0] else -1
        free = set(range(len(m.names))) - {a, b}

        def attached(net, free=free):
            return sorted((i for i in free if net in m.nodes[i].values()), key=lambda i: m.keys[i])

        def other(i, net):
            return next(p for p in m.nodes[i].values() if p != net)

        for spacing in (106, 124):
            ys = {a: sign * 54, b: 0}
            xs = {a: 0, b: spacing}
            slots = core(par, m, xs, ys, False)
            for k in (a, b):
                for ydir, node in zip((-1, 1), m.vertical[k]):
                    if node in m.rails:
                        continue
                    loads = [i for i in attached(node) if other(i, node) in m.rails and i not in slots]
                    for idx, i in enumerate(loads):
                        slots[i] = slot(
                            par,
                            m,
                            i,
                            node,
                            "south" if ydir < 0 else "north",
                            xs[k] + idx * 90,
                            ys[k] + 106 * ydir,
                        )
            for i in attached(m.gates[a]):
                if i not in slots and len(m.taps[other(i, m.gates[a])]) == 1:
                    slots[i] = slot(par, m, i, m.gates[a], "east", -100, ys[a])
            if len(slots) == len(m.names):
                pl = placement(par, m.comps, slots)
                pl.gate_access = True
                yield pl


def one_stage(par, m):
    """Use a horizontal spine with rail legs aligned on the input and output."""
    device = next(iter(m.gates))
    if device not in m.vertical:
        return
    high, low = m.vertical[device]
    gate = m.gates[device]
    if gate in m.rails or gate in (high, low):
        return

    def other(i, n):
        return next(p for p in m.nodes[i].values() if p != n)

    for compact in (True, False):
        slots = core(par, m, {device: 0}, {device: 0}, False)

        def attached(n, slots=slots):
            return sorted((i for i, p in m.taps[n] if i not in slots), key=lambda i: m.keys[i])

        def drop(i, n, face, x, y, slots=slots):
            slots[i] = slot(par, m, i, n, face, x, y)

        # Closed feedback leg to the control node. A capacitor between
        # signal nodes is not presumed to be a vertical pass device.
        xg = -90 if compact else -106
        for i in attached(gate):
            u = other(i, gate)
            if u in (high, low) and u not in m.rails:
                xg = -130 if compact else -158
                drop(i, gate, "west", xg / 2, (-1 if u == high else 1) * (68 if compact else 76))
        for n, side in ((high, -1), (low, 1)):
            if n in m.rails:
                continue
            for k, i in enumerate(i for i in attached(n) if other(i, n) in m.rails):
                drop(
                    i,
                    n,
                    "north" if side == 1 else "south",
                    82 * k,
                    side * ((136 if compact else 152) if xg < -110 else (104 if compact else 126)),
                )
            for k, i in enumerate(attached(n)):
                u = other(i, n)
                y = side * (54 if compact else 66)
                dx = 64 if compact else 80
                drop(i, n, "west", dx + k * 94, y)
                for j, h in enumerate(attached(u)):
                    rail = m.rails.get(other(h, u))
                    if rail:
                        drop(
                            h,
                            u,
                            "north" if rail > 0 else "south",
                            2 * dx + j * 80,
                            y + rail * (66 if compact else 80),
                        )
        if any(other(i, gate) not in m.rails for i in attached(gate)):
            for i in attached(gate):
                u = other(i, gate)
                if u not in m.rails:
                    # The inline component precedes the tap at the divider.
                    dx = 56 if compact else 68
                    drop(i, gate, "east", xg - dx, 0)
                    for j, k in enumerate(attached(u)):
                        rail = m.rails.get(other(k, u))
                        if rail:
                            drop(
                                k,
                                u,
                                "north" if rail > 0 else "south",
                                xg - dx * 2 - j * 82,
                                rail * (78 if compact else 98),
                            )
        for k in attached(gate):
            rail = m.rails.get(other(k, gate))
            if rail:
                drop(
                    k,
                    gate,
                    "north" if rail > 0 else "south",
                    xg,
                    rail * ((104 if compact else 126) if rail < 0 else (78 if compact else 98)),
                )
        if len(slots) == len(m.names):
            pl = placement(par, m.comps, slots)
            pl.gate_access = True
            yield pl


def spine_orders(m, groups, owner, orders):
    """Expose a current-reference column at one edge and its load at the other."""
    loads = set()
    bias = set()
    for k, group in enumerate(groups):
        if len(group) == 1 and group[0] not in m.gates:
            a, b = m.vertical[group[0]]
            n = b if a in m.rails else a
            if (a in m.rails or b in m.rails) and len(
                [p for i, p in m.taps[n] if i in m.gates and p not in CONTROL]
            ) >= 2:
                loads.add(k)
        if any(i in m.gates and m.gates[i] in m.vertical[i] for i in group) and any(
            m.types[i] in {"current-source", "voltage-source"} for i in group
        ):
            bias.add(k)
    if not (loads or bias):
        return
    done = set()
    for order in orders:
        seq = (
            tuple(i for i in order if i in bias)
            + tuple(i for i in order if i not in loads | bias)
            + tuple(i for i in order if i in loads)
        )
        if seq not in done:
            done.add(seq)
            yield seq
        if len(done) >= 4:
            return


def fork_faces(m, xs, ys):
    # A vertically fed gate should not hide behind its own partner's channel.
    phases = {}
    for n, legs in m.below.items():
        if n in m.rails or len(legs) != 2 or len(m.above[n]) != 2:
            continue
        for i in legs:
            if i not in m.gates or not any(m.gates[i] in m.vertical[k] for k in m.above[n]):
                break
        else:
            a, b = sorted(legs, key=xs.__getitem__)
            if xs[a] != xs[b]:
                phases.update({a: 0, b: 1})
    for i in m.gates:
        if i not in xs:
            continue
        # A bank sharing a horizontal bias line has two natural inward ends.
        group = [k for k, p in m.taps[m.gates[i]] if k in xs and ys[k] == ys[i] and p in CONTROL]
        if len(group) > 2:
            lo, hi = min(xs[k] for k in group), max(xs[k] for k in group)
            if xs[i] in (lo, hi):
                phases[i] = int(xs[i] == lo)
    return phases

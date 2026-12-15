"""Branch followers: loads on an input pair drive two matched outside limbs."""

from itertools import permutations
from time import perf_counter

from .geometry import core, placement, snap
from .topology import CONTROL
from .towers import build


def wrap(m, g):
    """Match both sides independently. Ambiguity in either leg rejects the frame."""
    if not m.gates.keys() <= m.vertical.keys():
        return
    blocks = build(m, g)
    for a, end, tail in g.centers:
        arm = g.arms[a]
        if arm.origin != "fork" or tail not in m.vertical:
            continue
        dirn = (m.above, m.below)[1 - end]
        opp = (m.below, m.above)[1 - end]
        ends = arm.ends(m, 1 - end)
        if any(u in m.rails for u in ends) or ends[0] == ends[1]:
            continue
        paths = []
        for n, i in zip(ends, arm.members):
            ref = [k for k in dirn[n] if m.gates.get(k) == n and m.vertical[k][1 - end] in m.rails]
            if len(ref) != 1:
                break
            follow = [
                k
                for k, pin in m.taps[n]
                if pin in CONTROL
                and m.types[k] == m.types[ref[0]]
                and k != ref[0]
                and m.vertical[k][1 - end] == m.vertical[ref[0]][1 - end]
            ]
            if len(follow) != 1:
                break
            out = m.vertical[follow[0]][end]
            rest = [k for k in opp[out] if k in m.gates and m.vertical[k][end] in m.rails]
            if len(rest) != 1:
                break
            paths.append((i, ref[0], follow[0], rest[0]))
        if len(paths) != 2:
            continue
        left, right = paths
        if any(m.types[i] != m.types[j] for i, j in zip(*paths)):
            continue
        focus = {tail, *left, *right}
        if len(focus) != 9:
            continue
        others = []
        for b in blocks:
            if not set(b.devices()) <= focus:
                if b.feed or set(b.devices()) & focus:
                    break
                others.extend(c for c in (b.first, b.second) if c)
        else:
            rest = [k for line in others for k in line]
            if (
                len(focus) + len(set(rest)) == len(m.names)
                and len(rest) == len(set(rest))
                and len(others) <= 6
            ):
                yield paths, tail, end, others


def orders(m, tail, sides):
    if not sides:
        return [()]
    probe = {m.gates.get(tail)}
    reach = [{n for i in c for n in m.nodes[i].values() if n not in m.rails} for c in sides]

    def cost(seq):
        return sum(
            (
                4 * t * len(reach[i] & probe)
                + sum((t - k) * len(reach[i] & reach[j]) for k, j in enumerate(seq[:t]))
            )
            for t, i in enumerate(seq)
        )

    return sorted(permutations(range(len(sides))), key=cost)[:5]


def replicas(par, m, g, deadline):
    """Center the common leg, reflect the two returns, keep auxiliary stacks whole."""
    plans = list(wrap(m, g))
    if len(plans) != 1:
        return
    paths, tail, end, sides = plans[0]
    ys = 1 if end == 1 else -1
    orderings = orders(m, tail, sides)
    for pitch, rise in [(110, 112), (124, 118), (130, 108), (108, 104)]:
        for order in orderings:
            for rev in (0, 1):
                for flip in (-1, 1):
                    if perf_counter() > deadline:
                        return
                    x = {tail: 0}
                    y = {tail: 2 * ys * rise}
                    face = {}
                    for r, (q, k, i, j) in enumerate(paths):
                        hand = -1 if r == rev else 1
                        x[q] = x[k] = snap(hand * 0.53 * pitch)
                        x[i] = x[j] = snap(hand * 1.66 * pitch)
                        y[k] = y[i] = 0
                        y[q] = ys * rise
                        y[j] = ys * (rise + snap(rise * 0.52))
                        face[q] = face[k] = int(hand == 1)
                        face[i] = face[j] = int(hand == -1)
                    # Each two-terminal attachment keeps the order of its column.
                    # A local mirror reference can meet its own feed along the
                    # same row, but a distributed bias must not claim that row.
                    for t, idx in enumerate(order):
                        line = sides[idx]
                        for j, k in enumerate(line):
                            x[k] = snap(flip * (2.88 + t) * pitch)
                            y[k] = (
                                j * rise
                                if end
                                else (y[tail] if not j else (j + 1 - len(line)) * rise)
                            )
                        for j, k in enumerate(line):
                            if (
                                k in m.gates
                                and m.gates[k] == m.gates.get(tail)
                                and j == (len(line) - 1 if end else 0)
                                and sum(p in CONTROL for _, p in m.taps[m.gates[k]]) == 2
                            ):
                                y[k] = y[tail]
                                face[k] = int(flip < 0)
                                face[tail] = 1 - face[k]
                    if any(y[i] >= y[j] for i, (u, v) in m.vertical.items() for j in m.below[v]):
                        continue
                    slots = core(par, m, x, y, False)
                    for i, f in face.items():
                        term = "D" if "D" in m.nodes[i] else "C"
                        slots[i] = (x[i] - par.pin_pos(m.types[i], f, term)[0], y[i], f)
                    yield placement(par, m.comps, slots)

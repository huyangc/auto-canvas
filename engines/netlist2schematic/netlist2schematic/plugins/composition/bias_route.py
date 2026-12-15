"""Bias return strip for an input stage with a single compensated output.

Place the return at a different level so that it passes outside the
dedicated feed's actual rail marker. Both polarities use actual pins.
"""

from time import perf_counter

from .channel_reading import stages
from .geometry import direction, placement, snap
from .ladders import slot


def bias_parts(m, g):
    """Require one unambiguous return, a fully covered pole and paired loads."""
    links = stages(m)
    if len(links) != 1 or len(g.centers) != 1 or not m.gates.keys() <= m.vertical.keys():
        return
    pole, spans = next(iter(links.items()))
    if len(spans) != 1:
        return
    tap, driver, path = spans[0]
    arm, tail_end, tail = g.centers[0]
    pair = g.arms[arm]
    if pair.origin != "fork" or tail not in m.gates:
        return
    bias = m.gates[tail]
    if bias in m.rails:
        return
    sense = m.above if tail_end else m.below
    return_side = m.below if tail_end else m.above
    if driver not in sense[pole] or m.vertical[driver][1 - tail_end] not in m.rails:
        return
    # A unique mirror reference, its source, the common feed and
    # the output sink explain the complete local bias connection.
    refs = [k for k in m.gates if m.gates[k] == bias and m.vertical[k][1 - tail_end] == bias]
    sources = [
        k
        for k in sense[bias]
        if m.types[k] == "current-source" and m.vertical[k][1 - tail_end] in m.rails
    ]
    sinks = [k for k in return_side[pole] if m.gates.get(k) == bias]
    if any(len(seq) != 1 for seq in (refs, sources, sinks)):
        return
    ref, src, sink = refs[0], sources[0], sinks[0]
    if len({m.types[k] for k in (ref, sink, tail)}) != 1:
        return
    if {k for k, p in m.taps[bias]} != {tail, ref, src, sink}:
        return
    if any(m.vertical[k][tail_end] not in m.rails for k in (ref, sink, tail)):
        return
    targets = pair.ends(m, 1 - tail_end)
    if tap not in targets or len(set(targets)) < 2:
        return
    branches = []
    for i in pair.members:
        n = m.vertical[i][1 - tail_end]
        legs = [k for k in sense[n] if k in m.gates]
        if len(legs) != 1 or m.vertical[legs[0]][1 - tail_end] not in m.rails:
            return
        branches.append((i, legs[0]))
    if tap == m.vertical[branches[0][0]][1 - tail_end]:
        branches.reverse()
    loads = [
        k
        for k, p in m.taps[pole]
        if k in m.vertical and k not in m.gates and m.rails.keys() & set(m.vertical[k])
    ]
    union = [
        src,
        ref,
        tail,
        sink,
        driver,
        *loads,
        *(i for i, n in path),
        *(i for b in branches for i in b),
    ]
    if len(set(union)) != len(union) or len(union) != len(m.names):
        return
    return (
        branches,
        tail_end,
        tail,
        sink,
        driver,
        path,
        src,
        ref,
        sorted(loads, key=m.keys.__getitem__),
    )


def bias_route(par, m, g, deadline):
    plan = bias_parts(m, g)
    if not plan:
        return
    branches, end, tail, sink, dr, path, src, ref, loads = plan
    for span, dy, rise, margin in [
        (100, 118, 78, 66),
        (96, 116, 80, 68),
        (110, 120, 84, 66),
        (100, 112, 74, 68),
        (98, 116, 76, 74),
    ]:
        east = span + margin * 2 + 72 * (len(path) - 1)
        flip = 1 if end else -1
        for extra in (58, 70):
            if perf_counter() > deadline:
                return
            seats = {}

            def pin(i, x, y, f):
                p = "D" if "D" in m.nodes[i] else "C"
                seats[i] = snap(x) - par.pin_pos(m.types[i], f, p)[0], snap(flip * y), f

            def upright(i, x, y):
                contact = next(p for p, u in m.nodes[i].items() if m.vertical[i][0] == u)
                seats[i] = snap(x), snap(flip * y), direction(par, m.types[i], contact, "north")

            for side, (i, k) in enumerate(branches):
                pin(i, side * span, dy, side)
                pin(k, side * span, 0, 1 - side)
            pin(tail, span / 2, dy + rise, 0)
            line = dy + rise + extra
            pin(sink, east, line, 0)
            pin(dr, east, 0, 0)
            first = -max(84, span * 0.84)
            pin(ref, first, line, 1)
            upright(src, first, line - 84)
            for j, i in enumerate(loads):
                sign = 1 if m.vertical[i][1] in m.rails else -1
                upright(i, east + 78 * (j + 1), dy / 2 + flip * sign * 38)
            for k, (i, n) in enumerate(path):
                seats[i] = slot(par, m, i, n, "west", span + margin + 72 * k, flip * snap(dy / 2))
            if any(
                seats[i][1] >= seats[j][1] for i, (a, b) in m.vertical.items() for j in m.below[b]
            ):
                continue
            yield placement(par, m.comps, seats)

"""Arrange a double-sided stack and its interior fork from the common taps.

The input pair and its tail may fit inside a matched stage. A second
projection puts the fork to one side and preserves the compact stack.
Independent shunts always follow their own output.
"""

from itertools import permutations, product
from time import perf_counter

from .geometry import core, placement, snap
from .topology import CONTROL
from .towers import build


def frames(m, g):
    """A unique tap on each unbroken side is needed for a fork window."""
    if len(m.vertical) != len(m.comps):
        return
    blocks = build(m, g)
    for h, end, tail in g.centers:
        arm = g.arms[h]
        if arm.origin != "fork":
            continue
        small = next((b for b in blocks if set(b.devices()) == set(arm.members) | {tail}), None)
        if not small:
            continue
        nodes = arm.ends(m, 1 - end)
        for post in blocks:
            if len(post.first) < 3 or len(post.first) != len(post.second) or post.feed:
                continue
            if not set(post.devices()) <= m.gates.keys():
                continue
            for tier in range(len(post.first) - 1):
                pair = tuple(m.vertical[line[tier]][1] for line in (post.first, post.second))
                if pair[0] == pair[1] or set(pair) != set(nodes):
                    continue
                if pair != tuple(
                    m.vertical[line[tier + 1]][0] for line in (post.first, post.second)
                ):
                    continue
                arms = arm.members if nodes == pair else arm.members[::-1]
                others = [b for b in blocks if b not in (small, post)]
                if any(b.feed or (b.second and b.first[0] in m.gates) for b in others):
                    continue
                sides = [line for b in others for line in (b.first, b.second) if line]
                if len(sides) <= 5 and not any(
                    len(line) == 1 and m.types[line[0]] == "voltage-source" for line in sides
                ):
                    yield arms, end, tail, post, tier, sides


def orders(m, post, sides, tail):
    """Rank at most 5! orders by span, giving the mirror reference first access."""
    nodes = [
        {n for i in column for n in m.vertical[i] if n not in m.rails}
        for column in (post.first, post.second)
    ]
    signals = [{n for i in line for n in m.nodes[i].values() if n not in m.rails} for line in sides]
    marks = {}
    for index, terms in enumerate(signals):
        hits = [i for i, ports in enumerate(nodes) if terms & ports]
        if len(hits) == 1:
            marks[index] = hits[0]

    def cost(order):
        score = 0
        for a, left in enumerate(order):
            score += a * (
                sum(len(signals[left] & ns) for ns in nodes)
                + 3 * int(m.gates.get(tail) in signals[left])
            )
            score += sum(
                (a - b) * len(signals[left] & signals[right]) for b, right in enumerate(order[:a])
            )
        return score

    return marks, sorted(permutations(range(len(sides))), key=cost)[:4]


def peer(m, tail):
    """Only one diode-connected reference may claim the tail level."""
    gate = m.gates.get(tail)
    if gate is None or gate in m.rails:
        return
    mates = [k for k, p in m.taps[gate] if p in CONTROL and k != tail]
    if len(mates) == 1 and m.types[mates[0]] == m.types[tail] and gate in m.vertical[mates[0]]:
        return mates[0]


def seat(m, frame, marks, order, mirror, middle, pitch, rise):
    pair, side, tail, post, tier, sides = frame
    rim = 1.46 if middle else 0.56

    def flank(j):
        return -1 if j == mirror else 1

    x = {}
    y = {}
    face = {}
    for j, line in enumerate((post.first, post.second)):
        for r, k in enumerate(line):
            x[k], y[k] = snap(flank(j) * pitch * rim), r * rise
    # In the split version, leave space for a lateral capacitor on
    # the near side. Keep each local shunt beside its own post.
    inlet = sum(len(sides[a]) == 1 and b == mirror for a, b in marks.items())
    axis = snap(0 if middle else -(2.12 + inlet * 0.96) * pitch)
    sign = 1 if side else -1
    row = (tier + side + (0.5 * sign if middle else 0)) * rise
    for j, k in enumerate(pair):
        phase = flank(j) * (1 if middle else -1)
        x[k], y[k] = axis + phase * snap(pitch * 0.48), snap(row)
        face[k] = int(phase > 0)
    x[tail], y[tail] = snap(axis), snap(row + rise * sign)
    count = {-1: rim, 1: rim}
    for a in order:
        line = sides[a]
        direction = flank(marks[a]) if a in marks and len(line) == 1 else 1
        count[direction] += 0.94 if len(line) == 1 else 1.14
        for j, k in enumerate(line):
            x[k] = snap(direction * count[direction] * pitch)
            y[k] = j * rise
        if len(line) == 1:
            k = line[0]
            upper, lower = m.vertical[k]
            if upper in m.rails or lower in m.rails:
                net = lower if upper in m.rails else upper
                heights = [y[i] for i in m.above[net] + m.below[net] if i != k and i in y]
                if heights:
                    y[k] = snap(max(heights) - rise if upper in m.rails else min(heights) + rise)
        if len(line) == 2 and a in marks and line[0] in m.gates:
            k = line[0]
            terms = [
                y[i] for i, p in m.taps[m.gates[k]] if p not in CONTROL and i in y and i not in line
            ]
            if terms:
                y[k] = snap(sum(terms) / len(terms))
                y[line[1]] = y[k] + rise
    other = peer(m, tail)
    if other is not None and any(other in line for line in sides):
        y[other] = y[tail]
        face[tail] = int(x[other] > x[tail])
        face[other] = 1 - face[tail]
    return x, y, face


def alcoves(par, m, g, deadline):
    plans = list(frames(m, g))
    if len(plans) != 1:
        return
    plan = plans[0]
    _, _, tail, post, _, sides = plan
    marks, seq = orders(m, post, sides, tail)
    for pitch, rise in [(96, 106), (112, 104), (124, 116)]:
        for middle, direction, order in product([True, False], [0, 1], seq):
            if perf_counter() >= deadline:
                return
            x, y, face = seat(m, plan, marks, order, direction, middle, pitch, rise)
            if len(x) != len(m.comps) or any(
                y[k] >= y[q] for k, (a, n) in m.vertical.items() for q in m.below[n]
            ):
                continue
            slots = core(par, m, x, y, False)
            for k, o in face.items():
                pin = "D" if "D" in m.nodes[k] else "C"
                slots[k] = x[k] - par.pin_pos(m.types[k], o, pin)[0], y[k], o
            if len(slots) == len({slot[:2] for slot in slots.values()}):
                yield placement(par, m.comps, slots)

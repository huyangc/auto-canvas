"""Jointly unfold the rows according to the branching factor of each handoff."""

from collections import defaultdict
from itertools import chain, permutations, product
from time import perf_counter

from .corridors import chains
from .tiers import tiers
from .topology import CONTROL


def span(xs):
    return max(xs) - min(xs)


def centers(m, g):
    for n in m.depth:
        if n in m.rails:
            continue
        a = tuple(m.above[n])
        b = tuple(m.below[n])
        if a and b:
            yield a, b


def order_cost(m, seq):
    groups = defaultdict(list)
    for r, i in enumerate(seq):
        for end, n in enumerate(m.vertical[i]):
            if n in m.rails:
                continue
            p = "S" if "S" in m.nodes[i] else "E"
            groups["stem", n].append(r)
            if m.nodes[i].get(p) == n:
                groups["source", n].append(r)
        if i in m.gates and m.gates[i] not in m.rails:
            groups["gate", m.gates[i]].append(r)
    return sum(
        (span(group) + 1 - len(group)) * {"stem": 1.1, "source": 1.75, "gate": 0.4}[key]
        for (key, n), group in groups.items()
        if len(group) > 1
    )


def orders(m, members):
    # Group siblings first and permute children, not every transistor in the drawing.
    count = len(members)
    if count <= 4:
        yield from permutations(members)
        return
    seen = set()
    for side in (0, 1):
        groups = defaultdict(list)
        for k in members:
            node = m.vertical[k][side]
            key = (node, None) if node not in m.rails else (node, m.gates.get(k, k))
            groups[key].append(k)
        if len(groups) == count:
            continue
        if len(groups) > 5:
            continue
        items = [tuple(items) for items in groups.values()]
        for block in permutations(items):
            for phase in product((0, 1), repeat=sum(len(b) > 1 for b in block)):
                o = iter(phase)
                z = tuple(
                    chain.from_iterable(b[::-1] if len(b) > 1 and next(o) else b for b in block)
                )
                if z not in seen:
                    seen.add(z)
                    yield z
                if len(seen) > 150:
                    return
    if not seen:
        yield tuple(members)


def deposit(m, rows, rank, taken, seams):
    # For a one-to-many seam the lone leg belongs at the midpoint of its
    # two other terminals. Equal fanouts can continue through one another.
    target = defaultdict(list)
    strength = defaultdict(list)
    for first, last in seams:
        for above, below in ((first, last), (last, first)):
            ends = [k for k in above if rows[k] == rank]
            anchor = sorted(taken[k] for k in below if k in taken)
            if not ends or not anchor:
                continue
            for i in ends:
                target[i].append((min(anchor) + max(anchor)) / 2)
                strength[i].append(8 if len(anchor) == len(ends) == 1 else 3)
    for i in rows:
        if rows[i] != rank or target[i]:
            continue
        for node in set(m.nodes[i].values()) - m.rails.keys():
            pts = [taken[k] for k, p in m.taps[node] if k in taken]
            if pts:
                target[i].append((min(pts) + max(pts)) / 2)
                strength[i].append(1)
    return {i: sum(target[i]) / len(target[i]) for i in target if target[i]}, strength


def fit(seq, wishes, weights):
    """Project pin targets onto a minimum-spacing row by isotonic regression."""
    start = -(len(seq) - 1) / 2
    stack = []
    for j, i in enumerate(seq):
        t = wishes.get(i, start + j) - j
        wt = max(weights[i], default=0.25)
        stack.append([t, wt, 1])
        while len(stack) > 1 and stack[-1][0] < stack[-2][0]:
            y, w, k = stack.pop()
            x, u, n = stack.pop()
            stack.append([(y * w + x * u) / (w + u), w + u, n + k])
    return tuple(
        round(v * 4) / 4 + i for i, v in enumerate(x for x, w, k in stack for _ in range(k))
    )


def penalty(m, seams, x, control):
    result = 0
    for a, b in seams:
        u = sorted(x[i] for i in a if i in x)
        v = sorted(x[i] for i in b if i in x)
        if not u or not v:
            continue
        midpoint = abs(u[0] + u[-1] - v[0] - v[-1]) / 2
        if len(u) == len(v) == 1:
            result += 6 * midpoint
        elif len(u) == len(v):
            result += 1.9 * sum(abs(a - b) for a, b in zip(u, v)) + midpoint
        else:
            wide, small = (v, u) if len(u) < len(v) else (u, v)
            # A common source may be a single stem. A short feeder at
            # a true branch may also continue through one endpoint.
            straight = sum(min(abs(pt - other) for pt in wide) for other in small)
            result += min(2.65 * midpoint, 1.1 * straight + midpoint * 0.65 + 1)
        result += 0.45 * (span(u + v))
    for members, w in control:
        xs = [x[i] for i in members if i in x]
        if len(xs) > 1:
            result += w * span(xs)
    for a, b, kind in m.peers:
        if a not in x or b not in x or kind == "gate":
            continue
        result += max(0, abs(x[a] - x[b]) - 1) * (3 if kind == "fork" else 1.1)
    return result + 0.36 * span(x.values())


def banded(m, g, rows, deadline):
    seams = list(centers(m, g))
    tiers = defaultdict(list)
    for i in sorted(rows, key=m.keys.__getitem__):
        tiers[rows[i]].append(i)
    anchored = max(tiers, key=lambda x: (len(tiers[x]), -abs(x - max(tiers) / 2)))
    control = []
    for n, taps in m.taps.items():
        if n in m.rails:
            continue
        if any(pin in CONTROL for k, pin in taps):
            control.append(([i for i, p in taps], 0.45))
    seqs = {
        row: sorted(orders(m, group), key=lambda s: order_cost(m, s))[:24]
        for row, group in tiers.items()
    }
    deck = [(0, {})]
    for k in sorted(tiers, key=lambda k: abs(k - anchored)):
        next_states = {}
        for step, (_, taken) in enumerate(deck):
            if perf_counter() >= deadline:
                return []
            wishes, strength = deposit(m, rows, k, taken, seams)
            seq_alt = []
            if wishes:
                seq_alt.append(tuple(sorted(tiers[k], key=lambda i: wishes.get(i, 0))))
            maximum = 24 if step == 0 else 7
            for seq in dict.fromkeys(seq_alt + seqs[k][:maximum]):
                compact = tuple(j - (len(seq) - 1) / 2 for j in range(len(seq)))
                for lane in dict.fromkeys((fit(seq, wishes, strength), compact)):
                    x = {**taken, **dict(zip(seq, lane))}
                    key = tuple(x.get(i) for i in rows)
                    if key in next_states:
                        continue
                    val = penalty(m, seams, x, control)
                    next_states[key] = (val, x)
        deck = sorted(next_states.values(), key=lambda x: x[0])[:10]
    return deck


def bands(par, m, g, deadline):
    from .ribbons import pose

    if not g.arms:
        return
    plans = []
    seen = set()
    for rows in tiers(m, g):
        if tuple(rows.values()) in seen:
            continue
        seen.add(tuple(rows.values()))
        result = banded(m, g, rows, deadline)
        if not result:
            break
        plans.extend((score, cols, rows) for score, cols in result[:7])
    paths = chains(m)
    for pitch, rise, mode in ((108, 100, 0), (124, 116, 1), (98, 92, 0), (144, 118, 0)):
        for _, x, y in sorted(plans, key=lambda p: p[0]):
            if perf_counter() >= deadline:
                return
            pl = pose(par, m, g, x, y, pitch, rise, mode, paths)
            if pl is not None:
                yield pl

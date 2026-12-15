"""Build an exact through cover before nesting at a shared fork.

The sides of a coupled block are not independent. Relative handedness can
be propagated between blocks through corresponding electrical contacts.
Only the uncovered devices participate in the single-column matching.
"""

from collections import defaultdict
from itertools import product
from time import perf_counter

from .arms import links
from .corridors import chains
from .ribbons import permutations, pose
from .tiers import Panel, tiers


def build(m, g):
    # Preserve exact series before choosing between a side fork and a stack.
    def worth(h):
        t, b = (g.arms[i] for i in (h.top, h.bottom))
        i, j = t.members[0], b.members[0]
        return (
            h.junction == "through",
            t.origin != "fork" and b.origin != "fork",
            i in m.gates and j in m.gates,
            m.types[i] == m.types[j],
            t.origin == "cross" and b.origin == "cross",
            m.keys[i],
            m.keys[j],
        )

    edges = {}
    prev = set()
    for h in sorted(g.joins, key=worth, reverse=True):
        if h.top in edges or h.bottom in prev:
            continue
        edges[h.top] = h
        prev.add(h.bottom)
    centers = defaultdict(list)
    for a, _, i in g.centers:
        centers[a].append(i)
    used = set()
    blocks = []
    for a, arm in enumerate(g.arms):
        if a in prev or (a not in edges and not centers[a] and arm.origin == "gate"):
            continue
        i = a
        sign = 1
        left = []
        right = []
        feed = []
        while True:
            b, c = g.arms[i].members[::sign]
            left.append(b)
            right.append(c)
            feed.extend(k for k in centers[i] if k not in used)
            used.update((b, c))
            used.update(centers[i])
            if i not in edges:
                break
            h = edges[i]
            i = h.bottom
            if h.flipped:
                sign = -sign
        blocks.append(Panel(tuple(left), tuple(right), tuple(feed)))

    # Every other pillar is ordered internally, including a short bias stack.
    def key(v):
        i, j = v
        return (
            i in m.gates and j in m.gates,
            (i in m.gates) == (j in m.gates),
            m.types[i] == m.types[j],
            m.gates.get(i) != m.vertical[i][1],
            m.keys[i],
            m.keys[j],
        )

    after = {}
    before = set()
    for n in m.depth:
        if n in m.rails:
            continue
        ups = [i for i in m.above[n] if i not in used]
        downs = [k for k in m.below[n] if k not in used]
        for i, j in sorted(product(ups, downs), key=key, reverse=True):
            if i in after or j in before:
                continue
            after[i] = j
            before.add(j)
    for i in sorted(set(m.vertical) - used - before, key=m.keys.__getitem__):
        line = [i]
        while line[-1] in after:
            line.append(after[line[-1]])
        blocks.append(Panel(tuple(line)))
    return blocks


def rotations(m, g, units):
    # A wing and the related pair are mirrored across their own axis.
    # For side-by-side folded regions their local axes differ.
    coord = {
        i: (k, sg)
        for k, b in enumerate(units)
        if b.second
        for ls, sg in ((b.first, 1), (b.second, -1))
        for i in ls
    }
    for a, b, sg, kind in links(m, g):
        i = g.arms[a].members[0]
        j = g.arms[b].members[0]
        if i not in coord or j not in coord:
            continue
        u, one = coord[i]
        v, two = coord[j]
        if u == v:
            continue
        first, second = sorted([u, v], key=lambda k: (not units[k].feed, -len(units[k].first)))
        yield first, second, one * two * sg, kind


def arrangements(m, g, blocks, deadline):
    links_ = list(rotations(m, g, blocks))
    proposals = [()]
    adj = set()
    for a, b, sg, role in links_:
        if (a, b) in adj:
            continue
        adj.add((a, b))
        if blocks[a].feed and blocks[b].feed:
            continue
        if not blocks[a].feed or role == 2:
            continue
        proposals.append((((a, 1), (b, sg)),))
    for plan in proposals[:5]:
        for n, (q, x) in enumerate(permutations(m, blocks, plan, deadline)):
            if perf_counter() >= deadline:
                return
            # Local handedness applies to both adjacent and nested modules.
            keys = []
            for a, b, sg, role in links_:

                def phase(i):
                    return 1 if x[blocks[i].first[0]] < x[blocks[i].second[0]] else -1

                if phase(a) * phase(b) != sg:
                    keys.append((a, b))
            if not plan and keys:
                # Force connected branches to appear in matching order.
                zz = x.copy()
                changed = set()
                for a, b in keys:
                    if a in changed or b in changed:
                        continue
                    block = blocks[b]
                    s = x[block.first[0]] + x[block.second[0]]
                    zz.update({i: s - x[i] for i in block.devices()})
                    changed.add(b)
                yield n, q, zz
            yield n + int(bool(keys)), q, x


def slots(m, g, blocks):
    for n, yy in enumerate(tiers(m, g)):
        # Keep isolated short stacks compact. Respect ordered potential across junctions.
        for unit in blocks:
            if unit.second or len(unit.first) < 2:
                continue
            base = min(yy[k] for k in unit.first)
            attempt = {**yy, **{k: base + j for j, k in enumerate(unit.first)}}
            if all(attempt[i] < attempt[j] for i, (u, v) in m.vertical.items() for j in m.below[v]):
                yy = attempt
        yield n, yy


def towers(par, m, g, deadline):
    if any(k not in m.vertical for k in m.gates):
        return
    blocks = build(m, g)
    if len(set(k for p in blocks for k in p.devices())) != len(m.vertical):
        return
    rowplans = list(slots(m, g, blocks))
    combos = sorted(arrangements(m, g, blocks, deadline), key=lambda t: t[:2])
    bridges = chains(m)
    for pitch, rise, reverse in [(116, 108, False), (132, 122, False), (104, 100, True)]:
        for index, q, xx in combos:
            for _, yy in rowplans:
                if perf_counter() > deadline:
                    return
                pl = pose(par, m, g, xx, yy, pitch, rise, reverse, bridges)
                if pl is not None:
                    yield pl

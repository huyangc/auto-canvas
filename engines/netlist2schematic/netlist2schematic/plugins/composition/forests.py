"""Decompose conduction domains. Assign local depths and corridors independently."""

from collections import defaultdict
from time import perf_counter

from .arms import links
from .corridors import chains
from .ribbons import pose
from .tiers import panels, tiers
from .topology import CONTROL, POS


def regions(m, g, extended=False):
    # Link corresponding *ports* with parity. Descending through a branch
    # outranks a symmetry expressed through two gate control connections.
    pairs = g.arms
    order = sorted(links(m, g), key=lambda item: item[3])
    seen = set()
    binder = defaultdict(dict)
    for a, b, sign, role in order:
        if (
            role == 0
            or (extended and role == 1)
            or (role == 2 and all(g.arms[k].origin == "fork" for k in (a, b)))
        ):
            binder[a][b] = binder[b][a] = sign
    for j in g.joins:
        if j.junction == "common":
            binder[j.top][j.bottom] = binder[j.bottom][j.top] = 1
    for a in range(len(pairs)):
        if a in seen:
            continue
        section = {a: 1}
        queue = [a]
        seen.add(a)
        ok = True
        for b in queue:
            for k, sg in binder[b].items():
                if k not in seen:
                    queue.append(k)
                    seen.add(k)
                    section[k] = sg * section[b]
                if k in section and section[k] != sg * section[b]:
                    ok = False
        if ok and len(section) >= 2:
            yield section


def strata(m, g, section, row):
    # If opposite devices have distinct drains but the same ordered controls,
    # draw the two tripods back to back. Controls can be read down the page.
    sides = [
        (j, tuple(m.gates[i] for i in g.arms[j].members), m.types[g.arms[j].members[0]] in POS)
        for j in section
        if g.arms[j].origin == "fork"
    ]
    if len(sides) != 2 or sides[0][2] == sides[1][2] or set(sides[0][1]) != set(sides[1][1]):
        return
    top = next(t[0] for t in sides if t[2])
    low = next(t[0] for t in sides if not t[2])
    j = g.arms[top].members[0]
    k = g.arms[low].members[0]
    if row[j] != row[k]:
        return
    result = {i: (y + int(y > row[j])) for i, y in row.items()}
    for i in g.arms[low].members:
        result[i] += 1
    for i in g.arms[top].members:
        for p in m.below[m.vertical[i][1]]:
            if result[p] <= result[i]:
                return
    for i in g.arms[low].members:
        for p in m.below[m.vertical[i][1]]:
            if result[p] <= result[i]:
                return
    yield result


def sockets(m, g, section, rows, mode):
    # Color pairs of continuing legs, not rows. Preserve a matched spine
    # past splits; insert an interior fork in the space between its legs.
    pairs = set(section)
    tail = defaultdict(list)
    for a, end, k in g.centers:
        if a in section:
            tail[rows[k]].append((a, k))
    group = {a: {a} for a in section}

    def depth(i):
        return rows[g.arms[i].members[0]]

    def importance(j):
        a, b = g.arms[j.top], g.arms[j.bottom]
        return (
            a.origin != "fork" and b.origin != "fork",
            j.junction == "through",
            m.types[a.members[0]] == m.types[b.members[0]],
            j.junction == "common",
            m.keys[a.members[0]],
            m.keys[b.members[0]],
        )

    for j in sorted(g.joins, key=importance, reverse=True):
        if j.top not in pairs or j.bottom not in pairs:
            continue
        if j.junction == "forked" and any(g.arms[k].origin == "fork" for k in (j.top, j.bottom)):
            continue
        union = group[j.top] | group[j.bottom]
        if len(union) != len({depth(b) for b in union}):
            continue
        for a in union:
            group[a] = union
    seen = set()
    ranks = {}

    def rank(a):
        o = g.arms[a].origin
        return (o != "fork", o != "cross", -len(group[a]), m.keys[g.arms[a].members[0]])

    used = defaultdict(float)
    for root in sorted(section, key=rank):
        if root in seen:
            continue
        seen.update(group[root])
        ys = [depth(a) for a in group[root]]
        r = max(
            [
                0.5,
                *[used[y] for y in ys],
                *[0.90 if len(tail[y]) == 1 else 1.45 for y in ys if tail[y]],
            ]
        )
        if mode == 1 and r >= 0.9:
            r += 0.17
        if mode == 2:
            r = max(r, 0.64)
        for a in group[root]:
            ranks[a] = r
            used[depth(a)] = r + 1
    x = {}
    for a in section:
        i, j = g.arms[a].members
        u = ranks[a] * section[a]
        x[i] = -u
        x[j] = u
    for row, members in tail.items():
        for rank, (a, k) in enumerate(sorted(members, key=lambda ak: -ranks[ak[0]])):
            if k not in x:
                x[k] = rank - (len(members) - 1) / 2
    if len({(v, rows[k]) for k, v in x.items()}) != len(x):
        return
    return x


def modules(m, g):
    # A complementary input shares both gate controls, not necessarily a drain.
    # It needs an interface and axis of its own.
    separate = {}
    for a, b, sg, r in links(m, g):
        if (
            r == 2
            and g.arms[a].origin == g.arms[b].origin == "fork"
            and (m.types[g.arms[a].members[0]] in POS) != (m.types[g.arms[b].members[0]] in POS)
        ):
            separate[a, b] = sg
    blocked = set()
    for (a, b), sg in separate.items():
        if not {a, b} & blocked:
            yield {a: 1, b: sg}
            blocked.update((a, b))
    for zone in regions(m, g, False):
        rest = {a: sg for a, sg in zone.items() if a not in blocked}
        if rest:
            yield rest


def append_others(m, g, blocks):
    seen = {k for block in blocks for k in block}
    for v in panels(m, g):
        left = [k for k in v.first if k not in seen]
        right = [k for k in v.second if k not in seen]
        x = {k: -0.5 if right else 0 for k in left}
        x.update({k: 0.5 if left else 0 for k in right})
        x.update({k: 0 for k in v.feed if k not in seen})
        if x:
            blocks.append(x)
            seen.update(x)
    return set(m.vertical) == seen


def placements(m, blocks, deadline):
    # Treat an input stage and its load as a whole wherever possible.
    widths = [max(block.values()) - min(block.values()) for block in blocks]
    support = {k for b in blocks for k in b}
    users = sorted(
        {i for a, b, c in m.peers if c == "fork" for i in (a, b) if len(m.taps[m.gates[i]]) == 1},
        key=m.keys.__getitem__,
    )
    contact = []
    for net, terms in m.taps.items():
        if net in m.rails:
            continue
        active = tuple(i for i, p in terms if i in support and p not in CONTROL)
        taps = tuple(i for i, p in terms if i in support and p in CONTROL)
        if len(active) > 1:
            contact.append((active, 1.5))
        if len(active + taps) > 1:
            contact.append((active + taps, 1.1 if active else 0.65))
    channels = []
    for chain, n in chains(m):
        src = chain[0][1]
        if src in m.rails or n in m.rails:
            continue
        a = tuple(i for i, p in m.taps[src] if i in support and p not in CONTROL)
        b = tuple(i for i, p in m.taps[n] if i in support and p not in CONTROL)
        if a and b:
            channels.append((a, b))

    def estimate(xx):
        score = sum(xx[h] * 0.7 for h in users if h in xx)
        for ids, w in contact:
            pts = [xx[k] for k in ids if k in xx]
            if len(pts) > 1:
                score += w * (max(pts) - min(pts))
        for l, r in channels:
            span = min((abs(xx[k] - xx[j]) for k in l if k in xx for j in r if j in xx), default=1)
            score += max(0, span - 1) * 3
        return score

    beam = [(0, {})]
    for j in sorted(range(len(blocks)), key=lambda k: -len(blocks[k])):
        if perf_counter() >= deadline:
            return []
        b = blocks[j]
        w = widths[j]
        choices = {}
        for _, xx in beam:
            # Insert at whole-block boundaries, never extend across a local core.
            floors = [min(xx[k] for k in t) for t in blocks if next(iter(t)) in xx]
            for cut in [*floors, max(xx.values(), default=-1) + 1]:
                shifted = {k: x + (w + 1 if x >= cut else 0) for k, x in xx.items()}
                for phase in (1, -1) if w > 0 else (1,):
                    jump = cut - min(phase * z for z in b.values())
                    trial = {**shifted, **{k: phase * z + jump for k, z in b.items()}}
                    choices[tuple(sorted(trial.items()))] = (estimate(trial), trial)
        beam = sorted(choices.values(), key=lambda it: it[0])[:10]
    return beam[:5]


def forests(par, m, g, deadline):
    if not g.arms or any(k not in m.vertical for k in m.gates):
        return
    results = []
    seen = set()
    for extended in (1, 0, 2):
        comps = list(modules(m, g)) if extended == 1 else list(regions(m, g, extended == 2))
        if not comps:
            continue
        for n, rows in enumerate(tiers(m, g)):
            ys = [y for c in comps for y in strata(m, g, c, rows)] + [rows]
            for rank, yy in enumerate(ys):
                for mode in (0, 2, 1):
                    ready = [sockets(m, g, z, yy, mode) for z in comps]
                    if any(v is None for v in ready) or not append_others(m, g, ready):
                        continue
                    if sum(map(len, ready)) != len(m.vertical):
                        continue
                    code = tuple(tuple(sorted(b.items())) for b in ready)
                    sig = (code, tuple(sorted(yy.items())))
                    if sig in seen:
                        continue
                    seen.add(sig)
                    if perf_counter() >= deadline:
                        break
                    for index, (score, xx) in enumerate(placements(m, ready, deadline)):
                        results.append((index + n + rank, score, xx, yy))
    bridges = chains(m)
    for width, rise, reverse in [(122, 106, False), (134, 118, False), (110, 112, True)]:
        for _, __, xx, yy in sorted(results, key=lambda t: t[:2]):
            if perf_counter() >= deadline:
                return
            pl = pose(par, m, g, xx, yy, width, rise, reverse, bridges)
            if pl is not None:
                yield pl

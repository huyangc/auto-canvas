"""Projection with parallel and port bundles. Expand every item before validation."""

from collections import defaultdict
from dataclasses import replace
from time import perf_counter

from .arms import correspondence, links
from .corridors import chains
from .tiers import Panel, panels, tiers
from .topology import CONTROL, POS


def collapse(m):
    """Choose a representative only for ordering. Taps and original nodes stay intact."""
    parallel = defaultdict(list)
    leaves = {}
    for i, arc in m.vertical.items():
        if i not in m.gates and set(arc) & m.rails.keys():
            # An isolated driver occupies a flank at its control pin.
            ports = [(k, p) for n in arc if n not in m.rails for k, p in m.taps[n] if k != i]
            if len(ports) == 1 and ports[0][1] in CONTROL and ports[0][0] in m.vertical:
                leaves[i] = ports[0][0]
                continue
        parallel[arc].append(i)
    main = {}
    for arc, items in parallel.items():
        if len(items) == 1 or set(arc) <= m.rails.keys():
            continue
        if len(items) > 3:
            continue

        def priority(i):
            return (0 if i in m.gates else 1, m.types[i], m.keys[i])

        seq = sorted(items, key=priority)
        main[seq[0]] = tuple(seq[1:])
    removed = {k for group in main.values() for k in group} | set(leaves)

    def compact(table):
        return defaultdict(
            list, {n: [k for k in vals if k not in removed] for n, vals in table.items()}
        )

    model = replace(
        m,
        vertical={i: arc for i, arc in m.vertical.items() if i not in removed},
        above=compact(m.above),
        below=compact(m.below),
        gates={i: n for i, n in m.gates.items() if i not in removed},
        peers=[e for e in m.peers if e[0] not in removed and e[1] not in removed],
    )
    return model, main, leaves


def overlays(m, g):
    folded = []
    for a, b, sign, kind in links(m, g):
        if kind != 2:
            continue
        p, q = g.arms[a], g.arms[b]
        if p.origin != "fork" or q.origin != "fork":
            continue
        if m.types[p.members[0]] not in POS:
            p, q = q, p
        if m.types[p.members[0]] not in POS or m.types[q.members[0]] in POS:
            continue
        if all(len(m.taps[m.gates[k]]) == 2 for k in p.members):
            folded.append((p.members, q.members[::sign]))
    return folded


def fold(m, g):
    twins = overlays(m, g)
    reserved = {i for pair in twins for side in pair for i in side}
    locked = {i for i, a in enumerate(g.arms) if set(a.members) & reserved}
    core = replace(g, joins=[h for h in g.joins if h.top not in locked and h.bottom not in locked])
    blocks = panels(m, core)
    paired = []
    for up, down in twins:
        picks = [b for b in blocks if set(b.first + b.second) & set(up + down)]
        if len(picks) != 2 or any(len(b.first + b.second) != 2 for b in picks):
            continue
        first, second = tuple(zip(up, down))
        paired.append((up, down))
        blocks = [b for b in blocks if b not in picks] + [
            Panel(first, second, sum((b.feed for b in picks), ()))
        ]
    return blocks, paired


def project_rows(m, blocks, rows, twins):
    # Compress a complementary stage into two adjacent subtiers;
    # reserve the full height for branches addressed at both output gates.
    lifted = {k for up, down in twins for k in down}
    y = rows.copy()
    for up, low in twins:
        if max(y[i] for i in up) < min(y[i] for i in low):
            continue
        n = max(y[i] for i in up)
        y = {k: (r + 1 if r > n or k in low else r) for k, r in y.items()}
    if not twins:
        yield y
        return
    long = y.copy()
    for b in blocks:
        for branch in (b.first, b.second):
            if len(branch) != 2 or set(branch) & lifted:
                continue
            a, z = branch
            if m.vertical[a][0] not in m.rails or m.vertical[z][1] not in m.rails:
                continue
            long[a] = min(long.values())
            long[z] = max(long.values())
    yield long


def expand(m, blocks, x, y, main, leaves, gap, side, shift):
    x, y = x.copy(), y.copy()
    for i, children in main.items():
        # A straight external port splits into a bundle only inside its own column.
        span = gap * len(children)
        if all(k in m.gates for k in (i,) + children):
            keys = (i,) + children
            mid = x[i]
            for j, k in enumerate(keys[::side]):
                x[k] = mid - span / 2 + gap * j
                y[k] = y[i]
        else:
            mid = 0.5 * (min(x.values()) + max(x.values()))
            offset = 1 if x[i] > mid else -1
            for j, k in enumerate(children):
                x[k] = x[i] + (1 + j) * gap * side * offset
                y[k] = y[i]
    for i, host in leaves.items():
        col = next((b for b in blocks if host in b.devices()), None)
        if col is None:
            return
        if col.second:
            group = col.first + col.second
            off = 1 if x[host] > (min(x[k] for k in group) + max(x[k] for k in group)) / 2 else -1
        else:
            off = -1 if x[host] <= 0.5 * (min(x.values()) + max(x.values())) else 1
        x[i] = x[host] + off * gap
        rail = next(n for n in m.vertical[i] if n in m.rails)
        y[i] = y[host] + shift * m.rails[rail]
    return x, y


def bundles(par, m, g, deadline):
    from .ribbons import permutations, pose

    model, main, leaves = collapse(m)
    if not model.gates:
        return
    if not leaves and not main and not overlays(m, g):
        return
    rel = correspondence(model)
    blocks, twins = fold(model, rel)
    if not blocks or not (twins or leaves or main):
        return
    if {i for b in blocks for i in b.devices()} != set(model.vertical):
        return
    paths = chains(m)
    ys = [plan for row in tiers(model, rel) for plan in project_rows(model, blocks, row, twins)]
    if not ys:
        return
    xsets = permutations(m, blocks, (), deadline)
    if twins:
        # The controls of complementary pairs enter on the same side.
        # Prefer the input region on the left before the compensation arms.
        xsets.sort(key=lambda pair: sum(pair[1][i] for t in twins for group in t for i in group))
    pitches = (
        ((188, 114, 0.5), (212, 110, 0.52), (198, 106, 0.52))
        if twins or leaves
        else ((120, 102, 0.8), (164, 112, 0.5), (188, 114, 0.5))
    )
    for pitch, rise, spacing in pitches:
        for y in ys:
            for _, x in xsets:
                for sign in (-1, 1) if main else (1,):
                    if perf_counter() > deadline:
                        return
                    expanded = expand(m, blocks, x, y, main, leaves, spacing, sign, 0.6)
                    if not expanded:
                        continue
                    xx, yy = expanded
                    if set(xx) != set(m.vertical):
                        continue
                    pl = pose(par, m, g, xx, yy, pitch, rise, False, paths)
                    if pl is not None:
                        yield pl

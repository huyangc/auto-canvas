"""Additional structural observations above the sealed extractor, without placement hints."""
from __future__ import annotations

from collections import defaultdict
from itertools import combinations
from math import fsum


def _tap_graph(c):
    links = defaultdict(list)
    adj = {d: set() for d in c.active}
    for net, pins in c.taps.items():
        if net in c.rails:
            continue
        owners = {p[0] for p in pins}
        for d in owners:
            adj[d].update(owners-{d})
        # Extremely shared nodes give connectivity, not evidence of a unique continuation.
        if len(owners) > 5:
            continue
        upper = [p[0] for p in pins if p == c.flow[p[0]][1]]
        lower = [p[0] for p in pins if p == c.flow[p[0]][0]]
        for a in upper:
            for b in lower:
                if a == b:
                    continue
                controls = tuple(c.net[c.terminals(k)[1]] for k in (a, b))
                if (controls[0] == controls[1] or set(controls) & c.rails or
                        any(c.net[c.flow[k][0]] == c.net[c.flow[k][1]] for k in (a, b))):
                    continue
                key = (c.types[a], c.types[b], *controls)
                links[key].append((a, b, net))
    return links, adj


def components(adj):
    unused = set(adj)
    while unused:
        start = unused.pop()
        stack, seen = [start], {start}
        while stack:
            v = stack.pop()
            for u in adj[v]-seen:
                seen.add(u)
                stack.append(u)
                unused.discard(u)
        yield seen


def _best_split(view, group, other):
    # Best vertical or horizontal cut. A cluster of modules can be ordered
    # either way. A horizontal reflection leaves the error unchanged.
    least = min(len(group), len(other))
    for coord in (view.column, lambda d: view.xy[d][1]):
        bucket = defaultdict(lambda: [0, 0])
        for k in group:
            bucket[round(coord(k), 6)][0] += 1
        for k in other:
            bucket[round(coord(k), 6)][1] += 1
        l, r = 0, 0
        for pos in sorted(bucket):
            a, b = bucket[pos]
            l, r = l+a, r+b
            least = min(least, len(group)-l+r, len(other)-r+l)
    return least/min(len(group), len(other))


def _labels(view):
    if not view.labels:
        return []
    # A small white gap between adjacent component labels on the same
    # baseline can still leave them looking like one long label.
    names = [v for v in view.labels if v.kind == "component" and v.owner is not None]
    result = []
    for item in names:
        x, y, r, b = item.box
        closest = float("inf")
        for other in names:
            if other.owner == item.owner:
                continue
            p, q, s, t = other.box
            height = min(t-q, b-y)
            if height <= 0 or min(b, t)-max(y, q) < .5*height:
                continue
            closest = min(closest, max(0., x-s, p-r)/height)
        result.append(max(0., 1.-closest/.40))
    return result


def extra(view, known, height, *, detail=False):
    """Look across ambiguous forks using two independent matched control nets.

    Ordinary two-port links already used by R2.1 are excluded. The algorithm
    does not resolve a fork from a gate name, or arbitrarily choose two of three.
    """
    from readability.evidence import blocks

    c = view.circuit
    linked, adj = _tap_graph(c)
    scope = blocks.plan(c)
    simple = {(p[0], q[0]) for p, q in scope.links}
    existing = {frozenset((frozenset(g), frozenset(h))) for b in scope.blocks
                for g, h in zip(b.layers, b.layers[1:])}
    existing.update(frozenset((frozenset(arm) for arm in zip(*v["links"]))) for v in known["stacked"])
    proposals = []
    # Different paired stages may share a transistor. They may not assign it
    # contradictory counterparts on the same side of a conducting junction.
    partners = defaultdict(set)
    for group in linked.values():
        if len(group) != 2:
            continue
        (a, b, t), (u, v, z) = group
        if t == z or len({a, b, u, v}) != 4:
            continue
        for s, d in ((a, b), (u, v)):
            partners[s, "below"].add(d)
            partners[d, "above"].add(s)
        if (a, b) in simple and (u, v) in simple:
            continue
        if frozenset((frozenset((a, u)), frozenset((b, v)))) in existing:
            continue
        proposals.append(((a, b), (u, v)))
    additions = []
    for pair in proposals:
        if any(len(partners[a, "below"]) != 1 or len(partners[b, "above"]) != 1 for a, b in pair):
            continue
        (a, b), (u, v) = pair
        up, down = view.column(a)-view.column(u), view.column(b)-view.column(v)
        err = .65 if min(abs(up), abs(down)) < .1*height else float(up*down < 0)
        residual = [abs(view.at[c.flow[x][1]][0]-view.at[c.flow[y][0]][0])/height
                    for x, y in pair if (x, y) not in simple]
        level = max(abs(view.xy[a][1]-view.xy[u][1]), abs(view.xy[b][1]-view.xy[v][1]))/height
        entry = dict(reversal=err, dx=sorted(round(x, 7) for x in residual), dy=round(level, 7))
        if detail:
            entry["arms"] = sorted([list(arm) for arm in pair])
        additions.append(entry)
    regions = [g for g in components(adj) if len(g) >= 3]
    subdivision = [round(_best_split(view, a, b), 7) for a, b in combinations(regions, 2)]
    # Only count the strongest interference per text once.
    names = _labels(view)
    out = dict(continuations=sorted(additions, key=lambda t: (t["reversal"], t["dx"], t["dy"])),
               conflict=len(proposals)-len(additions), regions=sorted(subdivision),
               label_gap=[len(names), round(fsum(names), 7), round(max(names), 7)] if names else None)
    if detail:
        out["conducting_components"] = sorted(sorted(g) for g in regions)
    return out

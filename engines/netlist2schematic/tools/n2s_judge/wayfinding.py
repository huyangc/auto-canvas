"""Reading cues visible at both stages. Never infer a signal direction from its name."""
from __future__ import annotations

from collections import defaultdict, deque
from itertools import combinations
from math import fsum


def _summary(numbers):
    return ([len(numbers), round(fsum(numbers), 7), round(max(numbers), 7)]
            if numbers else None)


def _path_shapes(v, h, detail):
    """Unambiguous control → drain → control walks, including short R/C/L inserts.

    This is a *reading* path. It makes no claims about AC gain, power flow,
    input polarity or the function of arbitrary bias terminals. Omit wires to
    supplies, common starts with no unique continuation, and unconfirmed
    transfers. Avoid mirroring preference: read from either side of the page.
    """
    c = v.circuit
    links, starts, exits = defaultdict(set), set(), set()
    passive = {"resistor", "capacitor", "inductor"}
    for d in c.active:
        dr, gate, _ = c.terminals(d)
        g, a = c.net[gate], c.net[dr]
        if a in c.external-c.rails:
            exits.add(a)
        if g != a and not {g, a} & c.rails:
            links[g].add((a, d))
            if g in c.external and g not in c.taps:
                starts.add(g)
    for d, symbol in c.types.items():
        if len(c.ports.get(d, ())) != 2:
            continue
        a, b = (c.net[p] for p in c.ports[d])
        if symbol == "voltage-source" and ((a in c.rails) != (b in c.rails)):
            starts.add(b if a in c.rails else a)
        if symbol not in passive or a == b or {a, b} & c.rails:
            continue
        links[a].add((b, d))
        links[b].add((a, d))
        for t in (a, b):
            if t in c.external and len(c.pins[t]) == 1:
                starts.add(t)
    proxies, competing, detail_rows = [], 0, []
    if not starts or not exits or len(starts) > 16:
        return proxies, competing, detail_rows
    for src in starts-exits:
        # Unweighted shortest paths, tracking multiplicity up to two.
        q = deque([src])
        path, ties = {src: ()}, set()
        while q:
            u = q.popleft()
            if u in exits or len(path[u]) == 7:
                continue
            for t, owner in links[u]:
                new = path[u]+(owner,)
                if t not in path:
                    path[t] = new
                    q.append(t)
                    if u in ties:
                        ties.add(t)
                elif len(path[t]) == len(new):
                    ties.add(t)
        for end in exits & path.keys():
            if end in ties:
                competing += 1
                continue
            walk = path[end]
            if len(walk) < 3 or not any(d in c.flow for d in walk):
                continue
            # A vertical stage on a common column has no horizontal fold.
            x = [v.column(d) for d in walk]
            travel = fsum(abs(a-b) for a, b in zip(x, x[1:]))
            back = max(0., (travel-abs(x[0]-x[-1]))/2-.25*h)
            fraction = back/(back+1.5*h)
            proxies.append(fraction)
            if detail:
                detail_rows.append(dict(start=src, end=end, devices=list(walk),
                                        backtrack=round(back/h, 6)))
    return proxies, competing, sorted(detail_rows, key=lambda a: (a["start"], a["end"]))


def reading(view, h, *, detail=False):
    """Facing clearance at exposed control pins, and local stage regularity.

    Each test is computed on terminal roles. Text is not used in sketches.
    Missing tests have no vote. No score is inferred from GT membership.
    """
    c = view.circuit
    facing, groups, examples = [], defaultdict(list), []
    for d in c.active:
        _, g, _ = c.terminals(d)
        t = c.net[g]
        if t not in c.external or t in c.rails or len(c.pins[t]) != 1:
            continue
        x, y = view.at[g]
        delta = x-view.column(d)
        if abs(delta) < .25*h:
            continue
        dist = [abs(view.column(b)-x)/h for b in c.types if b != d and
                (view.column(b)-x)*delta > 0 and abs(view.xy[b][1]-y) <= .55*h]
        penalty = min(1., max(0., (2.5-min(dist, default=4.))/1.75))
        facing.append(penalty)
        if detail and penalty > 0:
            examples.append(dict(device=d, facing_cost=round(penalty, 6)))
    for d, symbol in c.types.items():
        if symbol not in {"resistor", "capacitor", "inductor"} or len(c.ports.get(d, ())) != 2:
            continue
        key = frozenset(c.net[p] for p in c.ports[d])
        if len(key) == 2 and not key <= c.rails:
            groups[key].append(d)
    arrays = []
    for group in groups.values():
        if len(group) < 2:
            continue
        loss = []
        for a, b in combinations(group, 2):
            p, q = c.ports[a]
            other = {c.net[z]: view.at[z] for z in c.ports[b]}
            # Matched contacts must agree across the same axis, not necessarily
            # have identical symbol lengths or the same first pin.
            same = []
            for k in (0, 1):
                if any(abs(view.at[s][k]-view.at[t][k]) < h*.25
                       for s, t in ((p, q), c.ports[b])):
                    continue
                diff = max(abs(view.at[j][k]-other[c.net[j]][k]) for j in (p, q))
                same.append(max(0., diff/h-.15))
            loss.append(min(same)/(min(same)+.7) if same else 1.)
        arrays.append(fsum(loss)/len(loss))
    walks, conflicts, details = _path_shapes(view, h, detail)
    row = dict(facing=_summary(facing), parallel=_summary(arrays),
               backtrack=_summary(walks), ambiguous_paths=conflicts)
    if detail:
        row["obstacles"] = sorted(examples, key=lambda v: v["device"])
        row["walks"] = details
    return row

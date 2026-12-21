"""Extra observations for common supplies and small mixed subcircuits.

The only identifiers used in recognition are terminal roles, component types
and equality of electrical nodes. No coordinates are used to create a group.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from math import fsum

SERIES = {"resistor", "inductor"}
PASSIVE = SERIES | {"capacitor"}


def bounded(x, scale, threshold=.10):
    y = max(0., x-threshold)
    return y/(y+scale)


def _arms(c):
    """Follow one or more private series R/L parts from the emitter or source.

    Stop at the first branch. Require two matching arms, distinct gates and
    distinct other conduction terminals. Require a unique active tail or
    current source at the join, never a rail. This is a geometry role,
    not proof of a differential operating mode.
    """
    arms = defaultdict(list)
    for d in c.active:
        previous = c.terminals(d)[2]
        path = []
        net = c.net[previous]
        while (net not in c.rails | c.external and len(c.pins[net]) == 2 and len(path) < 4):
            others = [p for p in c.pins[net] if p != previous]
            if len(others) != 1:
                break
            p = others[0]
            part = p[0]
            if (c.types[part] not in SERIES or len(c.ports[part]) != 2 or
                    any(a[0] == part for a, _ in path)):
                break
            previous, = [z for z in c.ports[part] if z != p]
            if c.net[previous] == net:
                break
            path.append((p, previous))
            net = c.net[previous]
        if path and net not in c.rails | c.external and len(c.pins[net]) == 3:
            arms[net].append((d, path))
    for node, pair in arms.items():
        if len(pair) != 2:
            continue
        (a, x), (b, y) = pair
        if c.types[a] != c.types[b] or any(
            c.net[p] == c.net[q]
            for p, q in zip(c.terminals(a)[:2], c.terminals(b)[:2])
        ):
            continue
        if any(c.net[c.terminals(d)[1]] in c.rails | {node} for d in (a, b)):
            continue
        if [c.types[p[0]] for p, _ in x] != [c.types[p[0]] for p, _ in y]:
            continue
        if {p[0] for p, _ in x} & {p[0] for p, _ in y}:
            continue
        rest = [p for p in c.pins[node] if p not in {x[-1][1], y[-1][1]}]
        if len(rest) != 1:
            continue
        terminal = rest[0]
        t = terminal[0]
        if t in (a, b):
            continue
        if c.types[t] == "current-source":
            if not any(c.net[p] in c.rails for p in c.ports[t]):
                continue
        elif c.types[t] != c.types[a] or terminal != c.terminals(t)[0]:
            continue
        yield pair, terminal


def axes(view, h, detail=False):
    c = view.circuit
    result = []
    for pair, terminal in _arms(c):
        a, b = [t[0] for t in pair]
        x, y = [view.at[c.terminals(d)[2]] for d in (a, b)]
        tail = view.at[terminal]
        dx, dy, reversed_ = [], [abs(x[1]-y[1])/h], []
        for (d, path), base in zip(pair, (x, y)):
            dx.extend(abs(base[0]-view.at[p][0])/h for part in path for p in part)
        for first, second in zip(pair[0][1], pair[1][1]):
            p, q = view.at[first[1]], view.at[second[1]]
            dy.append(abs(p[1]-q[1])/h)
            reversed_.append((x[0]-y[0])*(p[0]-q[0]) < 0)
        y0 = (x[1]+y[1])/2
        wrong = bool((tail[1]-y0)*c.pole(a) < -.1*h)
        off = abs(tail[0]-(x[0]+y[0])/2)/h
        group = dict(offset=round(off, 7), wrong_side=wrong, reversed=any(reversed_),
                     mismatch=round(max(dy), 7), column=round(max(dx), 7))
        if detail:
            group.update(arms=sorted([[d]+[p[0] for p, _ in chain] for d, chain in pair]),
                         tail=terminal[0])
        result.append(group)
    return sorted(result, key=lambda g: (g["offset"], g["column"], g["mismatch"],
                                         g["reversed"], g["wrong_side"]))


def banks(view, h):
    """Consecutive, same-kind passives sharing one port but not both.

    A branch of a different kind can leave the shared node. A fork of the
    same kind, multi-terminal symbols and links through supplies are omitted.
    """
    c = view.circuit
    values = []
    for t, pins in c.pins.items():
        if t in c.rails:
            continue
        groups = defaultdict(list)
        for p in pins:
            typ = c.types[p[0]]
            if typ in PASSIVE and len(c.ports[p[0]]) == 2:
                groups[typ].append(p)
        for group in groups.values():
            if len(group) != 2 or group[0][0] == group[1][0]:
                continue
            ends = [next(q for q in c.ports[p[0]] if p != q) for p in group]
            if c.net[ends[0]] == c.net[ends[1]] or any(
                c.net[q] == t for q in ends
            ):
                continue
            # Accept parallel, inline and reflected. Ignore pin number swaps.
            a, b = [view.at[p] for p in group]
            u, v = [view.at[p] for p in ends]
            axis = [int(abs(p[0]-q[0]) < abs(p[1]-q[1])) for p,q in ((a,u),(b,v))]
            if axis[0] != axis[1]:
                values.append(1.)
            else:
                k = axis[0]
                in_line = max(abs(a[1-k]-b[1-k]),abs(u[1-k]-v[1-k]))
                same_level = max(abs(a[k]-b[k]),abs(u[k]-v[k]))
                values.append(bounded(min(in_line,same_level)/h, .85, .2))
    return values


def rails(view, h):
    """Actual marker repetitions on the final drawing, tap opportunity on sketches.

    Rail counts only. This cue cannot certify power connectivity. Repeats are
    a navigation cue, not an error: some schematics intentionally use them.
    """
    c = view.circuit
    shown = Counter(net for net,_ in view.supplies)
    splits = []
    for net in c.rails:
        contacts = c.pins.get(net, ())
        if len({p[0] for p in contacts}) < 2:
            continue
        if view.labels is not None:
            if shown[net]:
                splits.append(min(1.,(shown[net]-1)/(len(contacts)-1)))
            continue
        legs = []
        for p in contacts:
            d = p[0]
            if d in c.flow and p in c.flow[d]:
                legs.append((c.flow[d].index(p),view.at[p][1]))
            elif len(c.ports[d]) == 2:
                q, = [q for q in c.ports[d] if q != p]
                dy = view.at[p][1]-view.at[q][1]
                if abs(dy) > .25*h:
                    legs.append((int(dy>0),view.at[p][1]))
        if legs:
            peak = max(sum(t == side and y <= a <= y+.40*h for t,a in legs)
                       for side,y in legs)
            splits.append((len(contacts)-peak)/(len(contacts)-1))
        else:
            splits.append(1.)
    return splits


def balance(view, h, detail=False):
    def summary(values):
        return ([len(values),round(fsum(values),7),round(max(values),7)] if values else None)
    return dict(arms=axes(view,h,detail), banks=summary(banks(view,h)),
                rail=summary(rails(view,h)))

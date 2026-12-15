"""Select the side of a folded column and pack the adjacent supply arms."""

from collections import Counter

import networkx as nx

from .geometry import placement, snap
from .ladders import slot


def folded_orders(m, groups, owner, floating, orders):
    """Follow each input drain to the continuing stack below or above it."""
    for a, b, kind in m.peers:
        if kind != "fork" or not {a, b} <= owner.keys():
            continue
        pillars = []
        for i in (a, b):
            drain = m.nodes[i].get("D", m.nodes[i].get("C"))
            choices = {
                owner[k]
                for k, p in m.taps[drain]
                if k in owner
                and owner[k] != owner[i]
                and p not in {"G", "B"}
                and len(groups[owner[k]]) >= 3
            }
            if len(choices) == 1:
                pillars.append(next(iter(choices)))
        if len(set(pillars)) != 2 or any(k in floating for k in pillars):
            continue
        pair = (owner[a], owner[b])
        if set(pair) & (set(pillars) | floating.keys()) or pair[0] == pair[1]:
            continue
        for order in orders[:1]:
            rest = tuple(k for k in order if k not in (*pair, *pillars))
            for first in (pair, pair[::-1]):
                for mid in (pillars, pillars[::-1]):
                    yield first + tuple(mid) + rest


def panel(par, m):
    """A two-terminal ladder around a common tap, including mirrored islands.

    Each branch leaves the shared conductor in the same direction as its
    rail. Long arms turn once, with their first component in the conductor.
    """
    if m.gates:
        return
    g = nx.Graph()
    for i, table in enumerate(m.nodes):
        for n in table.values():
            if n in m.rails:
                continue
            g.add_edge(("part", i), ("net", n))
    parts = list(nx.connected_components(g))
    if not parts:
        return
    at = []
    for group in parts:
        hubs = [n for t, n in group if t == "net" and len(m.taps[n]) >= 3]
        if len(hubs) != 1:
            return
        center = hubs[0]
        paths = []
        for k, p in m.taps[center]:
            path = []
            n = center
            while True:
                if any(i == k for i, _ in path):
                    return
                path.append((k, n))
                n = next(v for v in m.nodes[k].values() if v != n)
                if n in m.rails:
                    paths.append((path, m.rails[n]))
                    break
                if len(m.taps[n]) != 2:
                    return
                k = next(i for i, _ in m.taps[n] if i != k)
        if sum(len(p) > 1 for p, s in paths) > 2:
            return
        at.append(paths)
    if not any(len(p) > 1 for group in at for p, s in group):
        return
    for pitch in (76, 90):
        slots = {}
        base = 0
        for k, paths in enumerate(at):
            reflected = 1 if k % 2 == 0 else -1
            spans = Counter()
            for side in (-1, 1):
                legs = sorted(
                    (p for p, s in paths if s == side and len(p) == 1), key=lambda p: m.types[p[0][0]]
                )
                for j, path in enumerate(legs):
                    i, n = path[0]
                    x = base + reflected * (j - (len(legs) - 1) / 2) * pitch
                    slots[i] = slot(par, m, i, n, "north" if side == 1 else "south", x, side * pitch)
                spans[side] = (len(legs) - 1) * pitch / 2 if legs else 0
            start = max(spans.values()) + 64
            for j, (path, side) in enumerate(
                sorted(((p, s) for p, s in paths if len(p) > 1), key=lambda z: z[1])
            ):
                sign = reflected if j == 0 else -reflected
                i, n = path[0]
                slots[i] = slot(par, m, i, n, "west" if sign > 0 else "east", base + start * sign, 0)
                for h, (i, n) in enumerate(path[1:]):
                    slots[i] = slot(
                        par,
                        m,
                        i,
                        n,
                        "north" if side == 1 else "south",
                        base + (start + 60) * sign,
                        side * (74 + pitch * h),
                    )
            base += 2 * (start + 60) + pitch
        if len(slots) == len(m.names):
            pl = placement(par, m.comps, slots)
            pl.folded_panel = True
            yield pl


def squeeze(par, m, pl, fx, fy):
    """Scale only the whitespace. Preserve true drain/collector axes."""
    slots = {}
    for i, o in enumerate(pl.orient):
        x, y = pl.pos_of(i)
        ox = 0
        if i in m.gates:
            pin = "D" if "D" in m.nodes[i] else "C"
            ox = par.pin_pos(m.types[i], o, pin)[0]
        slots[i] = snap((x + ox) * fx) - ox, snap(y * fy), o
    squeezed = placement(par, m.comps, slots)
    for key in ("folded_panel", "corridor", "gate_access"):
        if getattr(pl, key, False):
            setattr(squeezed, key, True)
    return squeezed

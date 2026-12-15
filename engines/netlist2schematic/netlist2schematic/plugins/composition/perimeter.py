"""Detect a real terminal mirror that would appear across a second active bay.

Try providing a common outer row with a visible connection from the source
to both ends. All vertical incidence, all ports and fixed rails are checked.
"""

from time import perf_counter

from .geometry import placement, snap
from .passages import receivers
from .retention import local_sets
from .topology import POS
from .towers import towers


def relief(par, m, relations, pl):
    raw = {k: (*pl.pos_of(k), pl.orient[k]) for k in range(len(m.comps))}

    def x(k):
        if k in m.gates:
            return pl.pin_world(k, "D" if "D" in m.nodes[k] else "C")[0]
        return pl.pos_of(k)[0]

    def y(k):
        return raw[k][1]

    for pair, role in relations:
        left, right = sorted(pair, key=x)
        if x(right) - x(left) < 66:
            continue
        sign = -1 if m.types[left] in POS else 1
        if role == "receiver":
            if y(left) == y(right):
                continue
            end = snap(sign * max(sign * y(left), sign * y(right)))
            options = [end]
        else:
            blocks = [k for k in m.gates if x(left) + 1 < x(k) < x(right) - 1]
            if not blocks or not any(
                min(y(left), y(right)) - 40 <= y(k) <= max(y(left), y(right)) + 40 for k in blocks
            ):
                continue
            end = sign * max(sign * y(k) for k in blocks)
            options = [end + sign * i for i in (84, 98)]
        for end in options:
            loc = raw.copy()
            for k in (left, right):
                o = int(k == left) if role == "gate" else pl.orient[k]
                pin = "D" if "D" in m.nodes[k] else "C"
                loc[k] = (x(k) - par.pin_pos(m.types[k], o, pin)[0], end, o)
            if any(loc[i][1] >= loc[j][1] for i, (u, v) in m.vertical.items() for j in m.below[v]):
                continue
            if len({c[:2] for c in loc.values()}) == len(loc):
                yield placement(par, m.comps, loc)


def perimeter(par, m, g, deadline):
    if len(m.vertical) != len(m.comps):
        return
    relations = [(pair, "receiver") for pair in receivers(m)]
    for role, ids in local_sets(m):
        if role != "gate":
            continue
        left, right = ids
        u, v = (m.nodes[k].get("S", m.nodes[k].get("E")) for k in [left, right])
        if u == v and u in m.rails and any(m.gates[k] in m.vertical[k] for k in (left, right)):
            relations.append(((left, right), role))
    if not relations:
        return
    for pl in towers(par, m, g, deadline):
        if perf_counter() >= deadline:
            return
        yield from relief(par, m, relations, pl)

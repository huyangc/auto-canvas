"""Order unidirectionally driven transistor islands by their control arcs."""

from collections import defaultdict
from time import perf_counter

import networkx as nx

from .geometry import core, placement, snap
from .passages import dual_commands
from .signal_order import drivers as drives
from .tiers import tiers


def directions(m, g):
    """Only order complete, single-driver islands. Leave feedback and fan-in to other projections."""
    if len(m.comps) != len(m.gates) or len(m.vertical) != len(m.gates):
        return
    gr, units, own = drives(m)
    if not gr.edges or not nx.is_directed_acyclic_graph(gr):
        return
    paired = list(dual_commands(m))
    if any(gr.in_degree(k) > 1 for k in gr):
        return
    if not any(
        own[i] == own[j]
        and any(k in own and p in ("D", "C") and own[k] != own[i] for k, p in m.taps[m.gates[i]])
        for i, j in paired
    ):
        return
    row = next(iter(tiers(m, g)), None)
    if row is None:
        return
    centers = {i for a in g.arms if a.origin == "cross" for i in a.members}
    compact = [u for q in nx.weakly_connected_components(gr) for u in q if len(q) > 1]
    order = list(nx.lexicographical_topological_sort(gr, key=lambda k: (k not in compact, k)))
    x = {}
    first = 0
    for k in order:
        by = defaultdict(list)
        for i in units[k]:
            by[row[i]].append(i)
        width = max(map(len, by.values()))
        for y in sorted(by):

            def key(i):
                n = m.vertical[i][0]
                came = [x[j] for j in m.above[n] if j in x] if n not in m.rails else []
                base = sum(came) / len(came) if came else first + (width - 1) / 2
                fed = any(j in x and p in ("C", "D") for j, p in m.taps[m.gates[i]])
                inward = (-1 if i in centers else 1) * (
                    1 if base >= first + (width - 1) / 2 else -1
                )
                return base, inward, not fed, m.keys[i]

            on = sorted(by[y], key=key)
            for j, i in enumerate(on):
                x[i] = first + (width - len(on)) / 2 + j
        first += width + 0.10
    return row, x, {i for pair in paired for i in pair}


def driven_sections(par, m, g, deadline):
    proj = directions(m, g)
    if not proj:
        return
    row, columns, pairs = proj
    coupled = {i for a in g.arms if a.origin in ("cross", "fork") for i in a.members}
    for pitch, rise in [(112, 90), (124, 98), (136, 104), (94, 90), (142, 98), (164, 112)]:
        x = {i: snap(k * pitch) for i, k in columns.items()}
        y = {i: snap(k * rise) for i, k in row.items()}
        for mode in range(4):
            if perf_counter() > deadline:
                return
            slots = core(par, m, x, y, False)
            for i, net in m.gates.items():
                if i in coupled:
                    continue
                same = [j for j, p in m.taps[net] if j != i and y[j] == y[i]]
                parallel = [j for j in m.gates if j != i and m.vertical[i] == m.vertical[j]]
                drivers = [x[k] for k, p in m.taps[net] if p in ("C", "D") and k != i]
                face = 0
                if i in pairs:
                    face = 0
                elif drivers:
                    face = int(sum(drivers) / len(drivers) > x[i])
                elif len(parallel) == 1 and net != m.gates[parallel[0]]:
                    face = int(x[i] > x[parallel[0]])
                elif same and (mode % 2 or min(abs(x[j] - x[i]) for j in same) < pitch * 1.5):
                    face = int(x[i] < x[min(same, key=lambda k: (abs(x[i] - x[k]), x[k]))])
                elif mode >= 2:
                    face = slots[i][2]
                pin = "D" if "D" in m.nodes[i] else "C"
                slots[i] = (x[i] - par.pin_pos(m.types[i], face, pin)[0], y[i], face)
            yield placement(par, m.comps, slots)

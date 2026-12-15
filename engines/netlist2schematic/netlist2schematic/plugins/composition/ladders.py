"""Draw paths through signal nodes and grow rail stubs above and below them."""

from collections import defaultdict
from itertools import combinations, pairwise

import networkx as nx

from .geometry import direction, placement, snap


def slot(par, m, i, at_net, face, x, y):
    pin = next(p for p, n in m.nodes[i].items() if n == at_net)
    return snap(x), snap(y), direction(par, m.types[i], pin, face)


def passive_ladder(par, m):
    if m.gates:
        return
    internal = nx.Graph()
    legs = defaultdict(list)
    for i, table in enumerate(m.nodes):
        a, b = table.values()
        if a in m.rails or b in m.rails:
            if a in m.rails and b in m.rails:
                return
            net, rail = (b, a) if a in m.rails else (a, b)
            internal.add_node(net)
            legs[net, m.rails[rail]].append(i)
        elif internal.has_edge(a, b):
            return
        else:
            internal.add_edge(a, b, device=i)
    components = list(nx.connected_components(internal))
    if len(components) > 6:
        return
    for mirror in (False, True):
        slots = {}
        x = 0
        for part, group in enumerate(components):
            graph = internal.subgraph(group)
            if len(group) > 10 or graph.number_of_edges() > len(group):
                return
            # A cycle can put exactly one bypass on the other side of the spine.
            singles = [n for n in group if graph.degree(n) == 1 and not (legs[n, 1] or legs[n, -1])]

            def preference(seq, graph=graph, singles=singles):
                path_types = [m.types[graph[a][b]["device"]] for a, b in pairwise(seq)]
                return (
                    len(seq),
                    int(seq[0] in singles) + int(seq[-1] in singles),
                    path_types.count("capacitor"),
                    len(legs[seq[-1], -1]),
                    int(seq[0] in singles),
                    tuple(path_types),
                )

            order = list(graph)
            if len(group) > 1:
                paths = (p for u, v in combinations(graph, 2) for p in nx.all_simple_paths(graph, u, v))
                path = max((o for p in paths for o in (p, p[::-1])), key=preference)
                if len(path) != len(group):
                    return
                order = path[::-1] if mirror else path
            anchors = {}
            for n in order:
                width = max(1, len(legs[n, 1]), len(legs[n, -1]))
                anchors[n] = x + (width - 1) * 40
                for side in (-1, 1):
                    arms = sorted(legs[n, side], key=lambda i: m.types[i], reverse=bool(part % 2))
                    for j, i in enumerate(arms):
                        slots[i] = slot(
                            par,
                            m,
                            i,
                            n,
                            "north" if side == 1 else "south",
                            anchors[n] + 80 * (j - (len(arms) - 1) / 2),
                            side * 82,
                        )
                x += (width - 1) * 80 + 120
            for a, b in pairwise(order):
                i = graph[a][b]["device"]
                slots[i] = slot(
                    par,
                    m,
                    i,
                    a,
                    "west",
                    (
                        anchors[a]
                        + anchors[b]
                        + 40
                        * (
                            max(1, len(legs[a, 1]), len(legs[a, -1]))
                            - max(1, len(legs[b, 1]), len(legs[b, -1]))
                        )
                    )
                    / 2,
                    0,
                )
            for a, b in graph.edges:
                i = graph[a][b]["device"]
                if i not in slots:
                    top_busy = any(legs[n, -1] for n in group)
                    slots[i] = slot(
                        par,
                        m,
                        i,
                        a,
                        "west" if anchors[a] < anchors[b] else "east",
                        (anchors[a] + anchors[b]) / 2,
                        100 if top_busy else -100,
                    )
            x += 32
        pl = placement(par, m.comps, slots)
        if len(components) > 1 and not internal.edges:
            pl.folded_panel = True
        yield pl


def common_terminal(par, m):
    """One gain device, feed and takeoff ports, supply legs and a feedback bridge."""
    if len(m.gates) != 1:
        return
    active = next(iter(m.gates))
    if active not in m.vertical:
        return
    high, low = m.vertical[active]
    gate = m.gates[active]
    if gate in (high, low) or gate in m.rails:
        return
    control = "G" if "G" in m.nodes[active] else "B"
    slope = par.pin_pos(m.types[active], 0, control)[0]
    drain = "D" if "D" in m.nodes[active] else "C"
    slots = {active: (-par.pin_pos(m.types[active], 0, drain)[0], 0, 0)}
    free = set(range(len(m.comps))) - {active}

    def other(i, net):
        return next(n for n in m.nodes[i].values() if n != net)

    def attached(n):
        return sorted({i for i, p in m.taps[n] if i in free}, key=lambda i: m.keys[i])

    def assign(i, n, face, x, y):
        slots[i] = slot(par, m, i, n, face, x, y)
        free.remove(i)

    if high == low:
        return
    # Put direct loads on the actual conduction pin, not on the symbol origin.
    for side, n in ((-1, high), (1, low)):
        if n in m.rails:
            continue
        loads = [i for i in attached(n) if m.rails.get(other(i, n)) == side]
        for j, i in enumerate(loads):
            assign(i, n, "north" if side > 0 else "south", 94 * j, side * 106)
    # Feedback across a single stage is given its own track.
    for i in attached(gate):
        u = other(i, gate)
        if u in (high, low) and u not in m.rails:
            assign(i, gate, "west", -96, -72 if u == high else 72)
    for net, side, y in ((gate, -1, 0), (high, 1, -54), (low, 1, 54)):
        if net in m.rails:
            continue
        anchor = slope - 80 if side == -1 else 94
        n = net
        while True:
            group = attached(n)
            series = [i for i in group if other(i, n) not in m.rails]
            if len(series) > 1:
                return
            for sign in (-1, 1):
                for j, i in enumerate(i for i in group if m.rails.get(other(i, n)) == sign):
                    assign(
                        i,
                        n,
                        "north" if sign > 0 else "south",
                        anchor + side * j * 82,
                        y + sign * (100 if not y else 74),
                    )
            if not series:
                break
            i = series[0]
            # A gate-to-ground divider with a tap on the control terminal.
            target = other(i, n)
            if (
                side == -1
                and n == gate
                and target not in (high, low)
                and (
                    any(
                        other(k, target) in m.rails and m.types[k] == "capacitor"
                        for k in attached(target)
                        if k != i
                    )
                    and len(attached(target)) == 2
                )
            ):
                assign(i, n, "south", anchor, -84)
                n = target
                y = -160
                continue
            x = anchor + side * 68 if len(group) > 1 or n != gate else anchor
            assign(i, n, "east" if side < 0 else "west", x, y)
            anchor, n = x + side * 82, target
    if not free:
        yield placement(par, m.comps, slots)

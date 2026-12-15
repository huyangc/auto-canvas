"""Signal direction between branches and entrance visibility.

A left-to-right reading has strong support for *driven* complementary
gates. A bias, a local gate-to-drain strap and a feedback cycle do not
by themselves establish precedence. Measurements are in drawing units.
"""

import networkx as nx

from .passages import dual_commands
from .topology import CONTROL


def drivers(m):
    """Nodes denote complete conduction components after removing supplies."""
    bodies = nx.Graph()
    bodies.add_nodes_from(m.vertical)
    for n, taps in m.taps.items():
        if n in m.rails:
            continue
        legs = [i for i, pin in taps if i in m.vertical and pin not in CONTROL]
        bodies.add_edges_from(zip(legs, legs[1:]))
    units = [tuple(sorted(g, key=m.keys.__getitem__)) for g in nx.connected_components(bodies)]
    units.sort(key=lambda h: tuple(m.keys[k] for k in h))
    owner = {i: k for k, u in enumerate(units) for i in u}
    graph = nx.DiGraph()
    graph.add_nodes_from(range(len(units)))
    for j, net in m.gates.items():
        if j not in owner or net in m.rails:
            continue
        for i, pin in m.taps[net]:
            if i not in owner or pin not in ("C", "D"):
                continue
            a, b = owner[i], owner[j]
            if a != b:
                graph.add_edge(a, b)
    return graph, units, owner


def commanded(m, pairs):
    if not pairs:
        return
    graph, units, owner = drivers(m)
    eligible = set()
    for component in nx.weakly_connected_components(graph):
        if len(component) > 1 and nx.is_directed_acyclic_graph(graph.subgraph(component)):
            eligible.update(component)
    for i, j in pairs:
        a = owner[i]
        if a not in eligible or owner[j] != a:
            continue
        contacts = [k for k, p in m.taps[m.gates[i]] if k in owner and p in ("D", "C")]
        origins = {owner[k] for k in contacts}
        if len(origins) == 1 and a not in origins:
            yield i, j, contacts


def unilateral(m, g):
    """A single external control with an internal opposing pole."""
    for arm in g.arms:
        if arm.origin != "fork":
            continue
        for i, j in (arm.members, arm.members[::-1]):
            u, v = m.gates[i], m.gates[j]
            if u in m.rails or v in m.rails or len(m.taps[u]) != 1:
                continue
            if any(k in m.gates and p in ("C", "D") for k, p in m.taps[v]):
                yield i, j


def frontage(m, g, x, y, face, add):
    for i, j in unilateral(m, g):
        outward = (x[i] - x[j]) * (2 * face[i] - 1) > 0
        distance = min(
            (
                (x[k] - x[i]) * (2 * face[i] - 1)
                for k in m.gates
                if k not in (i, j)
                and abs(y[k] - y[i]) < 55
                and (x[k] - x[i]) * (2 * face[i] - 1) > 0
            ),
            default=1000,
        )
        # No preferred side: in a folded block an open right inlet also works.
        add("entrance", 1 if not outward else max(0, min(1, (190 - distance) / 86)))
    contacts = list(dual_commands(m))
    for i, j in contacts:
        add("command", int(face[i] != face[j]))
    for i, j, src in commanded(m, contacts):
        add("direction", int(max(x[k] for k in src) >= min(x[i], x[j])))
        add("control_axis", min(1.5, abs(x[i] - x[j]) / 100))
        add("inlet", (face[i] + face[j]) / 2)
    power = {}
    for i in m.gates:
        if i in m.vertical and (top := m.vertical[i][0]) in m.rails:
            power.setdefault(top, []).append(i)
    # A distributed supply with at least two columns per prospective
    # band is the population used to estimate the prevalence of wide
    # figures. This avoids penalizing narrow, naturally vertical stacks.
    if any(len(ports) >= 4 for ports in power.values()):
        width = max(x.values()) - min(x.values())
        height = max(y.values()) - min(y.values())
        add("narrow", max(0, min(1.5, (height - width) / 150)))

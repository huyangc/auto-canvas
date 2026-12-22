"""Compile an oriented, display-only incidence graph. Never collapse electrical nets."""

from collections import defaultdict
from dataclasses import dataclass
from itertools import combinations

import networkx as nx

POS = {"pmos", "pnp"}
ACTIVE = POS | {"nmos", "npn"}
TWO = {"resistor", "inductor", "capacitor", "diode", "current-source", "voltage-source"}
CONTROL = {"G", "B"}
LEAD = {"D", "C", "S", "E"}


@dataclass
class Ports:
    comps: list
    names: list
    nodes: list
    types: list
    rails: dict
    taps: dict
    vertical: dict
    links: list
    gates: dict
    keys: list
    above: dict
    below: dict
    peers: list


@dataclass
class Model(Ports):
    depth: dict
    height: int


def signature(types, nodes, rails):
    """Port-aware refinement for neutral tie breaking, independent of net spelling."""
    color = types
    pins = defaultdict(list)
    for i, table in enumerate(nodes):
        for p, net in table.items():
            pins[net].append((i, p))
    for _ in range(5):
        net_code = {
            n: (rails.get(n, 0), tuple(sorted((color[i], p) for i, p in members)))
            for n, members in pins.items()
        }
        desc = [
            (color[i], tuple(sorted((p, net_code[n]) for p, n in table.items())))
            for i, table in enumerate(nodes)
        ]
        rank = {item: k for k, item in enumerate(sorted(set(desc)))}
        color = [rank[item] for item in desc]
    return color


def levels(edges):
    dag = nx.DiGraph()
    dag.add_edges_from(edges.values())
    if not nx.is_directed_acyclic_graph(dag):
        return None
    order = list(nx.topological_sort(dag))
    start, end = {}, {}
    for n in order:
        start[n] = max((start[t] + 1 for t in dag.predecessors(n)), default=0)
    for n in reversed(order):
        end[n] = max((end[t] + 1 for t in dag.successors(n)), default=0)
    return start, end


def passive_arcs(links, nodes, rails, edges, gate_nets, types):
    # A free two-terminal crossing is a horizontal relation. Promote only
    # unbranched paths with an unambiguous upper and lower attachment.
    pending = set(links)
    for _ in range(len(links)):
        top = {a for a, _ in edges.values()}
        bottom = {b for _, b in edges.values()}
        changes = {}
        for i in pending:
            if types[i] in ACTIVE:
                continue
            a, b = nodes[i].values()
            for u, v in ((a, b), (b, a)):
                if u in rails or v in rails:
                    continue
                if (
                    (u, v) in edges.values()
                    and types[i] in {"capacitor", "resistor", "inductor"}
                    or (
                        u in bottom
                        and u not in top
                        and v in top
                        and v not in bottom
                        and types[i] in {"resistor", "inductor", "current-source", "voltage-source"}
                    )
                    or (
                        u in bottom
                        and v in top
                        and v not in bottom
                        and v in gate_nets
                        and len([1 for h, k in edges.values() if h == v and k in rails]) == 1
                    )
                ):
                    changes[i] = u, v
        if not changes:
            break
        if levels({**edges, **changes}) is None:
            break
        edges.update(changes)
        pending.difference_update(changes)
    return sorted(pending)


def port_roles(par, comps):
    """Physical port roles, independent of whether global levels can be assigned."""
    types = [c["symbol"] for c in comps]
    if len(comps) < 3 or len(comps) > 48 or set(types) - ACTIVE - TWO:
        return None
    if any(c.get("geometry_symbol", c["symbol"]) != c["symbol"] for c in comps):
        return None
    nodes = [c["nodes"] for c in comps]
    names = [c["id"] for c in comps]
    taps, rails = defaultdict(list), {}
    for i, table in enumerate(nodes):
        for pin, net in table.items():
            marker = par.power_marker_sym(net)
            if marker:
                rails[net] = -1 if marker == "vdd-port" else 1
            taps[net].append((i, pin))
    edges, links, gates = {}, [], {}
    for i, (kind, table) in enumerate(zip(types, nodes)):
        if kind in ACTIVE:
            d, g, s = ("D", "G", "S") if kind in {"nmos", "pmos"} else ("C", "B", "E")
            if {d, g, s} != set(table):
                return None
            gates[i] = table[g]
            a, b = (table[s], table[d]) if kind in POS else (table[d], table[s])
            if a == b:
                links.append(i)
                continue
            edges[i] = a, b
        else:
            if len(table) != 2:
                return None
            a, b = table.values()
            ra, rb = rails.get(a, 0), rails.get(b, 0)
            if a == b:
                return None
            if ra != rb:
                edges[i] = (a, b) if ra < rb else (b, a)
            else:
                links.append(i)
    links = passive_arcs(links, nodes, rails, edges, set(gates.values()), types)
    above, below = defaultdict(list), defaultdict(list)
    for i, (up, down) in edges.items():
        above[down].append(i)
        below[up].append(i)
    keys = signature(types, nodes, rails)
    peers = []
    for i, j in combinations(gates, 2):
        if types[i] != types[j]:
            continue
        gi, gj = gates[i], gates[j]
        sink, source = ("D", "S") if "D" in nodes[i] else ("C", "E")
        di, dj = nodes[i][sink], nodes[j][sink]
        si, sj = nodes[i][source], nodes[j][source]
        if gi == dj and gj == di and di != dj:
            peers.append((i, j, "cross"))
        elif gi == gj and gi not in rails and (si == sj or di == dj):
            peers.append((i, j, "gate"))
        elif si == sj and si not in rails and di != dj and gi != gj:
            hosts = above[si] if types[i] in POS else below[si]
            if (
                hosts
                and sum(nodes[k].get(source) == si and types[k] == types[i] for k in gates) == 2
            ):
                peers.append((i, j, "fork"))
    return Ports(
        comps,
        names,
        nodes,
        types,
        rails,
        taps,
        edges,
        links,
        gates,
        keys,
        above,
        below,
        peers,
    )


def compile_model(par, comps):
    """Use visible terminal roles. Ambiguous rails and conduction cycles abstain."""
    roles = port_roles(par, comps)
    if not roles:
        return None
    edges, rails = roles.vertical, roles.rails
    if not edges or any(rails.get(a) == 1 or rails.get(b) == -1 for a, b in edges.values()):
        return None
    counts = levels(edges)
    if counts is None:
        return None
    start, end = counts
    height = max(start.values())
    # Center a signal net in its feasible range. Align both ends of each
    # supply column even when the columns have different transistor counts.
    depth = {
        n: (0 if rails.get(n) == -1 else height if n in rails else (start[n] + height - end[n]) / 2)
        for n in start
    }
    return Model(**vars(roles), depth=depth, height=height)

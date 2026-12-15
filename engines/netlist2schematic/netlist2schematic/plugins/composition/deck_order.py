"""Choose a cut through a graph of column bundles, then order the two bands.

A full beam stays bounded. Cutting a signal costs less than severing a
conduction junction. A hard orientation edge prevents the lower band
from feeding a higher band through an ordered conduction path.
"""

from collections import defaultdict
from itertools import product
from time import perf_counter as tick

import networkx as nx


def channels(m, owner):

    for n, taps in m.taps.items():
        if n in m.rails:
            continue
        bunch = tuple(i for i, p in taps if i in owner)
        live = tuple(i for i, p in taps if i in owner and p not in ("G", "B"))
        if len(bunch) > 1:
            yield bunch, (1.25 if live else 0.7)
        if len(live) > 1:
            yield live, 2.6
    for k in m.links:
        bunch = tuple(
            i for n in m.nodes[k].values() if n not in m.rails for i, p in m.taps[n] if i in owner
        )
        if len(bunch) > 1:
            yield bunch, 1.0


def coordinated(m, g):
    """Definite peers can share a row if the contracted flow is still a DAG."""
    from networkx.utils import UnionFind

    from .retention import local_sets

    joints = UnionFind(m.vertical)
    for p in g.arms:
        joints.union(*p.members)
    keep = []
    for kind, h in local_sets(m):
        if any(k not in m.vertical for k in h):
            continue
        if kind == "fan":
            through = m.nodes[h[0]].get("S", m.nodes[h[0]].get("E"))
            if not any(i not in h for i, p in m.taps[through]):
                continue
        keep.append(h)
        joints.union(*h)
    graph = nx.DiGraph()
    graph.add_nodes_from(joints[i] for i in m.vertical)
    graph.add_edges_from(
        (joints[i], joints[j]) for i, (a, b) in m.vertical.items() for j in m.below[b]
    )
    if not nx.is_directed_acyclic_graph(graph):
        return keep, {}
    above = {}
    for k in nx.topological_sort(graph):
        above[k] = max((above[i] + 1 for i in graph.predecessors(k)), default=0)
    yy = {i: above[joints[i]] for i in m.vertical}
    for a, end, i in g.centers:
        u = g.arms[a].members[0]
        v = yy[u] + (1 if end else -1)
        if all(yy[k] < v for k in m.above[m.vertical[i][0]]) and all(
            yy[k] > v for k in m.below[m.vertical[i][1]]
        ):
            yy[i] = v
    return keep, yy


def cuts(m, pieces, cols, owner, signals, deadline, keep):
    """Return a few distinct, approximately balanced, low-cut partitions."""
    graph = nx.DiGraph()
    graph.add_nodes_from(range(len(pieces)))
    for n in m.depth:
        if n in m.rails:
            continue
        for i, j in product(m.above[n], m.below[n]):
            if owner[i] != owner[j]:
                graph.add_edge(owner[i], owner[j])
    # Two-way edges keep touch-sensitive peers in a common band.
    for h in keep:
        for i, j in zip(h, h[1:]):
            graph.add_edge(owner[i], owner[j])
            graph.add_edge(owner[j], owner[i])
    components = list(nx.strongly_connected_components(graph))
    group = {i: k for k, v in enumerate(components) for i in v}
    width = {k: sum(cols[i] for i in v) for k, v in enumerate(components)}
    h = nx.condensation(graph, components)
    order = list(nx.lexicographical_topological_sort(h, key=lambda k: -width[k]))
    ws = sum(cols)
    masks = [(0, 0, 0.0)]
    bit = {k: 1 << rank for rank, k in enumerate(order)}
    active = defaultdict(list)
    for ids, w in signals:
        inds = sorted(set(bit[group[owner[i]]] for i in ids))
        if len(inds) > 1:
            for u, v in zip(inds, inds[1:]):
                active[v].append((u, w))
    cumulative = 0
    for k in order:
        if tick() > deadline:
            return []
        cumulative += width[k]
        next_ = []
        prior = sum(bit[prev] for prev in h.predecessors(k))
        for mask, q, cost in masks:
            for d in (0, 1):
                if not d and mask & prior:
                    continue
                n = q + d * width[k]
                if max(n, cumulative - n) > ws * 0.69:
                    continue
                delta = sum(w for u, w in active[bit[k]] if bool(u & mask) != d)
                next_.append((mask | bit[k] * d, n, cost + delta))
        masks = sorted(next_, key=lambda x: x[2] + 0.15 * abs(2 * x[1] - cumulative))[:512]
    out = []
    for mask, q, cost in sorted(masks, key=lambda x: x[2] + 0.65 * abs(2 * x[1] - ws)):
        key = min(mask, mask ^ ((1 << len(order)) - 1))
        superword = sum(1 << k for k in range(len(pieces)) if bit[group[k]] & key)
        if any((x ^ superword).bit_count() < 2 for x, y in out):
            continue
        partition = {i: int(bool(mask & bit[group[i]])) for i in range(len(pieces))}
        # A proper block boundary is not a row through several active stacks.
        split = sum(
            1
            for n in m.depth
            if n not in m.rails
            and any(
                partition[owner[i]] != partition[owner[j]]
                for i in m.above[n]
                for j in m.below[n]
                if i in m.gates and j in m.gates
            )
        )
        if split > 1:
            continue
        out.append((superword, partition))
        if len(out) >= 6:
            break
    return [a for z, a in out]


def lineup(m, pieces, width, owner, runs, bands, deadline, keep, row):
    """Beam insertion including a mirror choice for each double column."""
    neighbors = defaultdict(set)
    for s, w in runs:
        for i in s:
            neighbors[owner[i]].update(owner[k] for k in s if k != i)
    # Grow from a high-fanout block and use its local ordering for the next band.
    done = set()
    order = []
    while len(done) < len(pieces):
        a = max(
            (k for k in bands if k not in done),
            key=lambda k: (len(neighbors[k] & done), len(pieces[k]), len(neighbors[k]), width[k]),
        )
        done.add(a)
        order.append(a)

    def xs(arms):
        x = {}
        for row in arms:
            lo = -sum(width[k] for k, s in row) * 0.5
            for k, s in row:
                x.update((i, lo + v * s + (width[k] - 1) * 0.5) for i, v in pieces[k].items())
                lo += width[k]
        return x

    beam = [((), ())]
    for k in order:
        if tick() >= deadline:
            return []
        r = bands[k]
        cost = {}
        for arms in beam:
            if tick() >= deadline:
                return []
            for a in range(len(arms[r]) + 1):
                for s in (1, -1) if width[k] > 1 else (1,):
                    seq = list(arms)
                    seq[r] = arms[r][:a] + ((k, s),) + arms[r][a:]
                    x = xs(seq)
                    value = 0
                    for ids, w in runs:
                        vals = [x[i] for i in ids if i in x]
                        if len(vals) > 1:
                            value += w * (max(vals) - min(vals))
                    if row:
                        for ids in keep:
                            if not all(i in x for i in ids):
                                continue
                            l = min(x[k] for k in ids)
                            f = max(x[k] for k in ids)
                            value += 80 * sum(
                                1
                                for k in x
                                if k in m.gates
                                and k not in ids
                                and row[k] == row[ids[0]]
                                and bands[owner[k]] == bands[owner[ids[0]]]
                                and l < x[k] < f
                            )
                    cost[tuple(seq)] = value
        beam = sorted(cost, key=cost.get)[:6]
    return [xs(key) for key in beam[:4]]

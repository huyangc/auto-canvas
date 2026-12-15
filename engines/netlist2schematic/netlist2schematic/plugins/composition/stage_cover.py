"""Electrically contiguous semiconductor stacks ordered by actual control arcs.

The construction has no concept of a clock name. A recurrent component
is a group of outputs which drive one another. Parallel legs are paired
only when external and internal excitation distinguish the two paths.
"""

from collections import defaultdict
from time import perf_counter

import networkx as nx

from .geometry import placement, snap


def stacks(m):
    """Report chains to a local drain junction. Each chain owns private conduction nodes."""
    if (
        not m.rails
        or any(t not in ("pmos", "nmos") for t in m.types)
        or len(m.gates) != len(m.vertical)
    ):
        return
    stages = defaultdict(lambda: [[], []])
    used = set()
    for polarity, node, end in [("pmos", 0, -1), ("nmos", 1, 1)]:
        for k, t in enumerate(m.types):
            if t != polarity or m.rails.get(m.vertical[k][node]) != end:
                continue
            i = k
            line = []
            while i not in used:
                line.append(i)
                used.add(i)
                z = m.vertical[i][1 - node]
                nxt = (m.below if not node else m.above)[z]
                if len(nxt) != 1 or m.types[nxt[0]] != t or len(m.taps[z]) != 2:
                    break
                i = nxt[0]
            else:
                return
            stages[z][node].append(tuple(line))
    if len(used) != len(m.vertical) or not stages:
        return
    if any(
        len(a) != len(b) or not 1 <= len(a) <= 2 or z in m.rails for z, (a, b) in stages.items()
    ):
        return
    return stages


def packets(m):
    h = stacks(m)
    if not h:
        return
    # Directed arcs encode drive of the next control, independent of phase-line names.
    graph = nx.DiGraph()
    graph.add_nodes_from(h)
    for z, pairs in h.items():
        for family in pairs:
            for chain in family:
                graph.add_edges_from((m.gates[i], z) for i in chain if m.gates[i] in h)
    if not nx.is_weakly_connected(graph):
        return
    clusters = nx.condensation(graph)
    if len(h) < 2:
        return

    def color(chain):
        return tuple(m.keys[i] for i in chain)

    def key(z):
        return tuple(tuple(sorted(map(color, paths))) for paths in h[z])

    x = 0
    candidates = []
    for k in nx.lexicographical_topological_sort(
        clusters, key=lambda k: sorted(map(key, clusters.nodes[k]["members"]))
    ):
        inside = clusters.nodes[k]["members"]
        rank = defaultdict(list)
        for z in inside:
            # External drive can be an output of a predecessor or an actual port.
            def external(path):
                return sum(m.gates[i] not in inside for i in path)

            def ingress(path):
                return (-external(path), color(path))

            hi, lo = (sorted(r, key=ingress) for r in h[z])
            if len(hi) > 1 and (
                external(hi[0]) == external(hi[1]) or external(lo[0]) == external(lo[1])
            ):
                return
            for idx, (a, b) in enumerate(zip(hi, lo)):
                if len(a) != len(b):
                    return
                if len(hi) > 1:
                    layer = 0 if idx == 0 else 2
                else:
                    layer = 1
                rank[layer].append((z, a, b))
        if any(len(v) > 2 for v in rank.values()):
            return
        # An output and its returning leg have the same order. Keep the
        # same lane through a loop; try the other order for internal taps.
        for layer, v in sorted(rank.items()):
            candidates.append((x, layer, sorted(v, key=lambda q: key(q[0]))))
            x += 1
    return candidates


def stage_cover(par, m, g, deadline):
    order = packets(m)
    if not order:
        return
    split = any(len(paths) > 1 and layer == 1 for _, layer, paths in order)
    height = max(len(a) + len(b) for x, y, v in order for _, a, b in v)
    # Perturb only the lateral fan-in and pitch. All original pins and
    # electrical junctions still go through normal scene construction.
    for track_index, (pitch, step) in enumerate([(146, 100), (128, 98), (172, 108), (120, 96)]):
        for mode in (0, 1, 2):
            for phase in (0, 1):
                if perf_counter() >= deadline:
                    return
                poses = {}
                owner = {}
                for x, layer, paths in order:
                    for k, (z, a, b) in enumerate(paths):
                        yy = k
                        if len(paths) == 2 and layer == 1 and phase:
                            yy = 1 - k
                        cy = (yy - (len(paths) - 1) / 2) * (height + 1)
                        for sign, path in ((-1, a), (1, b)):
                            for j, i in enumerate(reversed(path)):
                                poses[i] = (x, cy + sign * (j + 0.5), layer)
                                owner[z] = x if z not in owner else (owner[z] + x) / 2
                seats = {}
                for i, (x, y, layer) in poses.items():
                    gate = m.gates[i]
                    other = [poses[k][0] for k, p in m.taps[gate] if k != i and poses[k][1] == y]
                    orient = int(layer == 2)
                    if gate in owner:
                        orient = int(owner[gate] > x)
                    elif mode == 1 and other:
                        orient = int(min(other, key=lambda a: abs(a - x)) > x)
                    elif mode == 2:
                        orient = int(layer != 2)
                    seats[i] = (
                        110 + snap(x * pitch) - par.pin_pos(m.types[i], orient, "D")[0],
                        100 + snap(y * step),
                        orient,
                    )
                if len(seats) != len(m.names):
                    continue
                if any(
                    seats[i][1] >= seats[j][1]
                    for i, (a, b) in m.vertical.items()
                    for j in m.below[b]
                ):
                    continue
                pl = placement(par, m.comps, seats)
                # Keep both lane assignments at the natural pitch on the first pass.
                # Compact grids can dominate the estimate while blocking both returns.
                if split and not track_index and not mode:
                    pl.reserve_stage_phase = phase
                yield pl

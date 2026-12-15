"""Form simultaneous tiers and continuous two-lane paths before choosing an order."""

from collections import defaultdict
from dataclasses import dataclass
from itertools import product

import networkx as nx


@dataclass
class Panel:
    # Left and right are electrical counterparts. Width is decided by the composition.
    first: tuple
    second: tuple = ()
    feed: tuple = ()

    def devices(self):
        return self.first + self.second + self.feed


def trunk_paths(m, graph):
    arms = graph.arms

    def merit(h):
        a, b = arms[h.top], arms[h.bottom]
        i, j = a.members[0], b.members[0]
        fork_a = a.origin == "fork"
        fork_b = b.origin == "fork"
        cross = a.origin == b.origin == "cross"
        return (
            4 * (h.junction == "through")
            + 3 * (h.junction == "common")
            + 2 * (fork_a and fork_b or cross),
            m.types[i] == m.types[j],
            not (fork_a or fork_b),
            m.keys[i],
            m.keys[j],
        )

    edges = {}
    prev = set()
    for h in sorted(graph.joins, key=merit, reverse=True):
        if h.top in edges or h.bottom in prev:
            continue
        edges[h.top] = h
        prev.add(h.bottom)
    for first in range(len(arms)):
        if first in prev:
            continue
        path = []
        u = first
        flip = False
        while True:
            a, b = arms[u].members
            path.append((b, a) if flip else (a, b))
            if u not in edges:
                break
            h = edges[u]
            u = h.bottom
            flip ^= h.flipped
        yield tuple(zip(*path))


def panels(m, g):
    centers = {i: k for i, _, k in g.centers if sum(t[0] == i for t in g.centers) == 1}
    feed = {g.arms[k].members[0]: v for k, v in centers.items()}
    used = set()
    out = []
    for left, right in trunk_paths(m, g):
        # A shared gate without a continuing identified branch is chiefly an
        # ordering cue. Keep the underlying conduction path free to extend.
        if len(left) == 1 and left[0] not in feed and right[0] not in feed:
            arm = next(a for a in g.arms if left[0] in a.members)
            if arm.origin == "gate":
                continue
        # Follow common feeds only once. A shared device may terminate two local pairs.
        core = left + right
        anchor = tuple(dict.fromkeys(feed[i] for i in core if i in feed and feed[i] not in used))
        used.update(core + anchor)
        out.append(Panel(left, right, anchor))

    def extend(base, reverse):
        path = list(base)
        k = 0 if reverse else -1
        while True:
            device = path[k]
            node = m.vertical[device][0 if reverse else 1]
            up, down = m.above[node], m.below[node]
            if node in m.rails:
                break
            prev, nexts = (down, up) if reverse else (up, down)
            available = [j for j in nexts if j not in used]
            if not (len(prev) == len(nexts) == 1):
                if len(nexts) != 1 or not available:
                    break
                other = available[0]
                if device not in m.gates or other not in m.gates or m.gates[device] == node:
                    break
                if any(
                    k != device and k in m.gates and m.gates[k] != node and k not in used
                    for k in prev
                ):
                    break
            if len(available) != 1:
                break
            other = available[0]
            if reverse:
                path.insert(0, other)
            else:
                path.append(other)
            used.add(other)
        return tuple(path)

    for block in out:
        block.first = extend(extend(block.first, False), True)
        block.second = extend(extend(block.second, False), True)
    upper, lower = {}, {}
    # Independent stacks get their own heights instead of stretching between both rails.
    for node in m.depth:
        if node in m.rails:
            continue
        high = [i for i in m.above[node] if i not in used]
        low = [i for i in m.below[node] if i not in used]
        if not high or not low:
            continue

        def score(x):
            i, j = x
            return (
                m.types[i] == m.types[j],
                i in m.gates and j in m.gates,
                (i in m.gates) == (j in m.gates),
                m.keys[i],
                m.keys[j],
            )

        for i, j in sorted(product(high, low), key=score, reverse=True):
            if i not in lower and j not in upper:
                lower[i] = j
                upper[j] = i
    for i in sorted(set(m.vertical) - used - upper.keys(), key=m.keys.__getitem__):
        col = [i]
        while col[-1] in lower:
            col.append(lower[col[-1]])
        out.append(Panel(tuple(col)))
    return out


def tiers(m, g):
    if not m.vertical:
        return
    # Interleave transistors sharing a potential on both sides of the circuit.
    group = {i: i for i in m.vertical}
    for arm in g.arms:
        a, b = arm.members
        group[b] = a
    graph = nx.DiGraph()
    graph.add_nodes_from(group.values())
    for node in m.depth:
        if node in m.rails:
            continue
        for i, j in product(m.above[node], m.below[node]):
            graph.add_edge(group[i], group[j])
    if not nx.is_directed_acyclic_graph(graph):
        return
    order = list(nx.topological_sort(graph))
    upper = {}
    lower = {}

    def walk(row, it, adj):
        for k in it:
            row[k] = max((row[prev] + 1 for prev in adj(k)), default=0)

    walk(upper, order, graph.predecessors)
    walk(lower, order[::-1], graph.successors)
    levels = max(upper.values())
    first = {i: upper[u] for i, u in group.items()}
    last = {i: levels - lower[u] for i, u in group.items()}

    def compact(start):
        rows = start.copy()
        for arm, end, k in g.centers:
            a, _ = g.arms[arm].members
            # Feeding transistors belong one tier from their hosts, even
            # if another column continues much farther below the pair.
            t = rows[a] + (1 if end else -1)
            if not first[k] <= t <= last[k]:
                continue
            if t < rows[k] and any(rows[i] >= t for i in m.above[m.vertical[k][0]]):
                continue
            if t > rows[k] and any(rows[i] <= t for i in m.below[m.vertical[k][1]]):
                continue
            rows[k] = t
        return rows

    yield compact(first)
    # Shift independent regions, never change direction at a branching node.
    members = defaultdict(list)
    for i, u in group.items():
        members[u].append(i)
    offsets = first.copy()
    for section in nx.weakly_connected_components(graph):
        indices = [i for u in section for i in members[u]]
        top = sum(m.vertical[i][0] in m.rails for i in indices)
        bottom = sum(m.vertical[i][1] in m.rails for i in indices)
        margin = min(last[i] - first[i] for i in indices)
        shift = margin if bottom and not top else 0
        if not top and not bottom:
            shift = margin // 2
        for i in indices:
            offsets[i] = first[i] + shift
    if offsets != first:
        yield compact(offsets)
    if first != last:
        # Move a shorter input as one block to the side of its injection point.
        aligned = first.copy()
        for arm, end, k in g.centers:
            a, b = g.arms[arm].members
            if end != 0 or any(q != k for q in m.above[m.vertical[a][0]]):
                continue
            if first[a] != last[a] and not m.above[m.vertical[k][0]]:
                aligned[a] = aligned[b] = last[a]
                aligned[k] = min(last[k], last[a] - 1)
        if aligned != first:
            yield compact(aligned)
        yield compact(last)

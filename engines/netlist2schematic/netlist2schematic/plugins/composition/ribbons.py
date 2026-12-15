"""Arrange paired spines and their independent satellites at physical pitch."""

from collections import defaultdict
from time import perf_counter

from .corridors import chains, reserve
from .geometry import complete, core, placement, snap
from .tiers import panels, tiers
from .topology import CONTROL


def weave(m, g, groups):
    """Keep a dual signal leg on its own side as several stages wrap a central pair."""
    from .arms import links

    nodes = {k: (i, 1) for i, b in enumerate(groups) if b.second for k in b.first}
    nodes.update({k: (i, -1) for i, b in enumerate(groups) for k in b.second})
    adjacency = defaultdict(dict)
    grade = {}
    for a, b, sign, role in links(m, g):
        lhs = g.arms[a].members[0]
        rhs = g.arms[b].members[0]
        if lhs not in nodes or rhs not in nodes:
            continue
        i, x = nodes[lhs]
        j, y = nodes[rhs]
        if i == j:
            continue
        if (i, j) in grade and grade[i, j] <= role:
            continue
        grade[i, j] = grade[j, i] = role
        adjacency[i][j] = adjacency[j][i] = sign * x * y

    def rank(i):
        p = groups[i]
        return (
            not bool(p.feed),
            -sum(k in m.gates for k in p.devices()),
            -len(p.devices()),
            tuple(m.keys[k] for k in p.devices()),
        )

    # Propose whole nested blocks as well as local pairs. Contradictory
    # cycles can remain crossed. A signed spanning tree supplies the order.
    seen = set()
    plans = []
    for root in sorted(adjacency, key=rank):
        if root in seen:
            continue
        active = {root: 1}
        while True:
            edges = [
                (grade[i, j], rank(j), rank(i), i, j)
                for i in active
                for j in adjacency[i]
                if j not in active
            ]
            if not edges:
                break
            *_, i, j = min(edges)
            active[j] = active[i] * adjacency[i][j]
        seen.update(active)
        ordered = tuple(sorted(active.items(), key=lambda it: rank(it[0])))
        if len(ordered) >= 2:
            plans.append(ordered)
    yield tuple(plans)
    for block in plans:
        if len(block) > 2:
            yield (block[:1] + tuple(reversed(block[1:])),)
        for i, sign in block:
            for j, other in block:
                if rank(i) >= rank(j) or j not in adjacency[i]:
                    continue
                yield (((i, 1), (j, adjacency[i][j])),)
                yield (((j, 1), (i, adjacency[i][j])),)
    yield ()


def columns(blocks, unit):
    x = {}
    for depth, (index, sign) in enumerate(unit):
        b = blocks[index]
        col = sign * (depth + 0.5) if b.second else 0
        x.update((k, -col) for k in b.first)
        x.update((k, col) for k in b.second)
        x.update((k, 0) for k in b.feed)
    return x


def permutations(m, groups, embed, deadline):
    taken = {i for unit in embed for i, sign in unit}
    units = [((i, 1),) for i in range(len(groups)) if i not in taken] + list(embed)
    blocks = [columns(groups, x) for x in units]
    widths = [2 * max(orient.values()) + 1 for orient in blocks]
    share = {i: j for j, b in enumerate(blocks) for i in b}
    # Hyperedges pay span for access but keep working mirrored lanes
    # together even when the rest of a control net spans the picture.
    signals = []
    for n, taps in m.taps.items():
        if n in m.rails:
            continue
        active = tuple(i for i, p in taps if i in share and p not in CONTROL)
        gates = tuple(i for i, p in taps if i in share and p in CONTROL)
        if len(active + gates) > 1:
            signals.append((active + gates, 0.6 if not active else 1.1))
        if len(active) > 1:
            signals.append((active, 1.65))
    forks = {i for i, j, k in m.peers if k == "fork"} | {j for i, j, k in m.peers if k == "fork"}
    inputs = [i for i in forks if i in share and len(m.taps[m.gates[i]]) == 1]
    other_blocks = any(share[i] != share[h] for i in inputs for h in m.gates if h in share)

    def cost(x):
        signal = 0
        for ids, w in signals:
            pts = [x[i] for i in ids if i in x]
            if len(pts) > 1:
                dist = max(pts) - min(pts)
                signal += w * (dist + 0.3 * max(0, dist - len(pts) + 1))
        left = [x[k] for k in inputs if k in x]
        if left and other_blocks:
            signal += 0.7 * min(left)
        return signal

    def plot(seq):
        start = 0
        x = {}
        for i, polarity in seq:
            center = start + (widths[i] - 1) / 2
            x.update((k, center + polarity * v) for k, v in blocks[i].items())
            start += widths[i]
        return x

    if not units:
        return []
    # Insertion beam over blocks. Keep both whole-stage reflections available.
    states = [()]
    for i in sorted(range(len(units)), key=lambda k: (-len(blocks[k]), -widths[k])):
        choices = {}
        for seq in states:
            if perf_counter() >= deadline:
                return []
            for left in range(len(seq) + 1):
                for flip in (1, -1) if widths[i] > 1 else (1,):
                    proposed = seq[:left] + ((i, flip),) + seq[left:]
                    if proposed not in choices:
                        choices[proposed] = cost(plot(proposed))
        states = sorted(choices, key=choices.get)[:10]
    return [(choices[s], plot(s)) for s in states[:6]]


def pose(par, m, graph, columns, rows, pitch, rise, mode, bridges):
    xs = {k: 110 + snap(x * pitch) for k, x in columns.items()}
    ys = {k: 100 + snap(y * rise) for k, y in rows.items()}
    for i, (u, v) in m.vertical.items():
        if any(ys[i] >= ys[j] for j in m.below[v]):
            return
    slots = reserve(par, m, xs, ys, False, bridges) if bridges else None
    if not slots:
        slots = complete(par, m, core(par, m, xs, ys, False), False)
    if not slots or len(slots) != len(m.names):
        return

    def face(k, bit):
        if k not in m.gates:
            return
        p = "D" if "D" in m.nodes[k] else "C"
        x, y, old = slots[k]
        d = par.pin_pos(m.types[k], old, p)[0]
        slots[k] = x + d - par.pin_pos(m.types[k], bit, p)[0], y, bit

    coupled = set()
    for i, j, kind in m.peers:
        if kind != "gate" or i not in xs or j not in xs:
            continue
        if ys[i] != ys[j] or abs(xs[i] - xs[j]) > pitch * 1.15:
            continue
        if len([h for h, pin in m.taps[m.gates[i]] if pin in CONTROL]) != 2:
            continue
        face(i, int(xs[i] < xs[j]))
        face(j, int(xs[j] < xs[i]))
        coupled.update((i, j))
    for arm in graph.arms:
        left, right = sorted(arm.members, key=xs.get)
        if left not in m.gates or left in coupled or right in coupled:
            continue
        same = m.gates[left] == m.gates[right]
        if same or arm.origin == "cross":
            inward = not (mode and xs[right] - xs[left] > 2 * pitch and arm.origin != "cross")
            face(left, int(inward))
            face(right, int(not inward))
        elif arm.origin == "fork":
            face(left, 0)
            face(right, 1)
        else:
            # If no local tap is available, avoid single-ended gate stubs in the middle.
            if all(len(m.taps[m.gates[i]]) == 1 for i in (left, right)):
                face(left, 0)
                face(right, 1)
    if len({v[:2] for v in slots.values()}) != len(slots):
        return
    pl = placement(par, m.comps, slots)
    return pl


def ribbons(par, m, g, deadline):
    """Pairs can be stacked, contiguous, or concentrically interleaved."""
    if not g.arms:
        return
    rowplans = list(tiers(m, g))
    if not rowplans:
        return
    bridges = chains(m)
    plans = []
    groups = panels(m, g)
    if set(k for group in groups for k in group.devices()) != set(m.vertical):
        return
    for embed in list(dict.fromkeys(weave(m, g, groups)))[:8]:
        if perf_counter() >= deadline:
            return
        for z, (rank, xx) in enumerate(permutations(m, groups, embed, deadline)):
            for h, yy in enumerate(rowplans):
                plans.append((z, h, rank, xx, yy))
    unique = set()
    for pitch, rise, mode in (
        (112, 102, False),
        (126, 114, False),
        (118, 102, True),
        (136, 124, True),
    ):
        for z, h, rank, xx, yy in sorted(plans, key=lambda q: q[:3]):
            if perf_counter() >= deadline:
                return
            key = tuple((xx[k], yy[k]) for k in m.vertical), pitch, mode
            if key in unique:
                continue
            unique.add(key)
            pl = pose(par, m, g, xx, yy, pitch, rise, mode, bridges)
            if pl is not None:
                yield pl

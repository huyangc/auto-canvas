"""Insert a floating passive group in the channel of its controlling tap.

A chain is discovered from exact two-terminal adjacency. Only a unique
opposite tap on a paired stage can claim a flank. Preserve both ends of
the channel, including shunts and distinct complementary feedback arms.
"""

from collections import defaultdict
from time import perf_counter

from .arms import correspondence
from .bundles import collapse, fold, project_rows
from .channel_reading import stages
from .geometry import complete, core, placement, snap
from .ladders import slot
from .ribbons import permutations
from .tiers import tiers


def peel(m, front, blocks, ports):
    parents = set()
    lanes = []
    kmap = {
        k: (b, side)
        for b, p in enumerate(blocks)
        for side, line in enumerate((p.first, p.second))
        for k in line
    }
    for pole, channels in ports.items():

        def select(seq):
            strong = [i for i in seq if i in m.gates]
            return strong if strong else seq

        top, bottom = select(front.above[pole]), select(front.below[pole])
        if len(top) != 1 or len(bottom) != 1:
            return
        high, low = top[0], bottom[0]
        if not {i for _, i, p in channels} <= {high, low}:
            return
        if m.vertical[high][0] not in m.rails or m.vertical[low][1] not in m.rails:
            return
        if high not in kmap or low not in kmap or kmap[low] != kmap[high]:
            return
        b, side = kmap[low]
        if (blocks[b].first, blocks[b].second)[side] != (high, low) or blocks[b].feed:
            return
        labels = set()
        for n, active, path in channels:
            contact = {kmap[k] for k in front.above[n] if k in kmap} & {
                kmap[k] for k in front.below[n] if k in kmap
            }
            if len(contact) != 1:
                return
            labels.update(contact)
        if len(labels) != 1:
            return
        parent, sign = labels.pop()
        if not blocks[parent].second or b == parent:
            return
        parents.add(parent)
        lanes.append((b, sign, high, low, channels))
    if len(parents) != 1 or len(lanes) != len({e[1] for e in lanes}):
        return
    removed = {s for s, z, *_ in lanes}
    if {k for s in removed for k in blocks[s].devices()} != {
        k for _, _, i, j, c in lanes for k in (i, j)
    }:
        return
    # A nonconducting shunt shares the same real pole as the controlled output.
    # Its post stays on the far side of the compensation channel.
    keep = []
    branches = defaultdict(list)
    for j, b in enumerate(blocks):
        if j in removed:
            continue
        if not b.second and not b.feed and len(b.first) == 1:
            k = b.first[0]
            ls = set(front.vertical[k])
            if k not in front.gates and ls & set(ports) and ls & set(front.rails):
                branches[next(iter(ls & set(ports)))].append(k)
                continue
        keep.append(b)
    return blocks[parents.pop()], lanes, keep, branches


def expand(
    par, m, g, model, main, columns, lanes, yy, anchor, branches, order, step, rise, side, option
):
    if not columns or not set(anchor.devices()) <= columns.keys():
        return
    # Active bundles consume an entire path only around the point of divergence.
    x = {k: 0 for k in columns}
    ordered = sorted(set(columns.values()))
    origin = ordered[0]
    cur = 0
    for u in ordered:
        cur += step * (u - origin)
        origin = u
        reach = max([0, *[len(main.get(k, ())) for k in x if columns[k] == u]])
        v = cur + reach * step / 2
        for k in columns:
            if columns[k] == u:
                x[k] = v
        cur += step * reach

    def pitch(j):
        flows = [n for _, _, _, _, c in lanes for n, _, _ in c]
        high = any(any(yy.get(k) == j for k in m.above[n]) for n in flows)
        return max(124, rise) if high else min(106, rise - 6)

    y = {k: sum(pitch(j) for j in range(yy[k])) for k in x}
    for device, others in main.items():
        if device not in x:
            continue
        if any(k in m.gates for k in others) and not all(k in m.gates for k in others):
            return
        group = (device, *others)
        mid = x[device]
        for j, k in enumerate(group[::side]):
            x[k] = mid + (j - len(others) / 2) * step
            y[k] = y[device]
    for u, _, k in g.centers:
        i, j = g.arms[u].members
        if k in x and i in x and j in x:
            x[k] = snap((x[i] + x[j]) / 2)
    # Two signal cuts for complementary drive need distinct gap positions.
    # Repeated transistors are centered in the span between the two cuts.
    for i, others in main.items():
        if i not in columns or i not in model.gates:
            continue
        a, b = m.vertical[i]
        if model.above[a] and model.below[b] and set(model.above[a] + model.below[b]) <= x.keys():
            mid = snap((max(y[k] for k in model.above[a]) + min(y[k] for k in model.below[b])) / 2)
            for k in (i, *others):
                y[k] = mid
    occupied = {}
    controls = {}
    ceiling = min(y[k] for k in anchor.devices())
    floor = max(y[k] for k in anchor.devices())
    for b in order:
        if b.second or len(b.first) != 2 or b is anchor:
            continue
        a, c = b.first
        if a not in m.gates and m.types[a] == "current-source" and c in m.gates:
            y[c] = floor
            y[a] = floor - rise if option == 1 else ceiling
    # Adjacent spans use only their own terminal, symbol and safety clearances.
    if len(anchor.feed) == 1 and len(lanes) == 1 and not any(main.get(k) for k in anchor.devices()):
        i = anchor.feed[0]
        link = m.gates.get(i)
        for b in order:
            if (
                not b.second
                and len(b.first) == 2
                and b is not anchor
                and b.first[0] not in m.gates
                and b.first[1] in m.gates
            ):
                a, c = b.first
                if link and m.gates[c] == link:
                    y[c] = floor + (44 if option != 2 else 0)
                    y[a] = y[c] - 96
    for _, sign, upper, lower, channels in lanes:
        pole = m.vertical[upper][1]
        line = (anchor.first, anchor.second)[sign]
        other = (anchor.second, anchor.first)[sign]
        s = 1 if x[line[0]] > x[other[0]] else -1
        if len(lanes) == 1 and s == -1:
            return
        hosts = []
        for n, active, path in channels:
            nx = max if s > 0 else min
            siblings = set(m.above[n] + m.below[n])
            if not siblings <= x.keys():
                return
            z = nx(x[k] for k in siblings)
            if any(
                s * (x[k] - z) > 1
                for k in x
                if k in columns and k not in siblings and k not in line
            ):
                return
            a = max(y[k] for k in m.above[n])
            b = min(y[k] for k in m.below[n])
            if b - a < 90:
                return
            hosts.append((active, n, path, z, snap((a + b) / 2)))
        end = (
            max(
                s * z + 128 + 74 * (len(path) - 1) + (option % 2) * 8
                for active, n, path, z, lvl in hosts
            )
            * s
        )
        x[upper] = x[lower] = end
        y[upper], y[lower] = ceiling, floor
        if option == 2 and len(lanes) == 1:
            ymin = min(lvl for _, n, p, z, lvl in hosts)
            ymax = max(lvl for _, n, p, z, lvl in hosts)
            y[upper], y[lower] = snap(ymin - 64), snap(ymax + 64)
            if any(i == upper for i, *_ in hosts):
                y[upper] = ceiling
            if any(i == lower for i, *_ in hosts):
                y[lower] = floor
        for i, dev in ((upper, -1), (lower, 1)):
            shunts = branches.get(pole, ()) if dev == 1 else ()
            for j, k in enumerate([*main.get(i, ()), *shunts]):
                if k in m.gates:
                    return
                x[k] = end + s * (82 + 80 * j)
                y[k] = y[upper] if m.vertical[k][0] in m.rails else y[lower]
        for active, n, path, z, lvl in hosts:
            controls[active] = int(s < 0)
            for j, (k, at) in enumerate(path):
                px = snap((end + z) / 2 + (j - (len(path) - 1) / 2) * s * 74)
                occupied[k] = slot(par, m, k, at, "west" if s == 1 else "east", px, lvl)
    if not set(m.vertical) <= set(x):
        return
    for k, v in x.items():
        x[k] = snap(v)
        y[k] = snap(y[k])
    if option == 1:
        for k, arc in m.vertical.items():
            if k not in m.gates and k not in columns:
                if arc[1] in m.rails and arc[0] not in m.rails:
                    above = m.above[arc[0]]
                    if above:
                        y[k] = max(y[v] for v in above) + 96
    if option == 0 and len(anchor.feed) == 1:
        i = anchor.feed[0]
        if i in m.gates:
            for k, v in m.gates.items():
                if (
                    k != i
                    and v == m.gates[i]
                    and k in x
                    and m.vertical[k][1] in m.rails
                    and k not in columns
                ):
                    y[k] = floor + 44
    for k, (_, n) in m.vertical.items():
        if any(y[k] >= y[j] for j in m.below[n]):
            return
    coords = core(par, m, x, y, False)

    def orient(k, v):
        if k in m.gates:
            off = par.pin_pos(m.types[k], v, "D" if "D" in m.nodes[k] else "C")[0]
            coords[k] = x[k] - off, y[k], v

    for h, r in enumerate(g.arms):
        if not set(r.members) <= x.keys():
            continue
        i, j = sorted(r.members, key=x.__getitem__)
        if i not in m.gates:
            continue
        if r.origin in ("fork", "cross") or m.gates[i] == m.gates[j]:
            inward = int(r.origin != "fork")
            orient(i, inward)
            orient(j, 1 - inward)
    multi = []
    for i, others in main.items():
        if others and all(k in m.gates for k in (i, *others)):
            multi += [i, *others]
    if multi:
        axis = (min(x[k] for k in multi) + max(x[k] for k in multi)) / 2
        for k in multi:
            peers = [q for q in multi if m.gates[q] == m.gates[k] and k != q]
            if len(peers) == 1:
                orient(k, int((x[k] < axis) == (abs(x[k] - x[peers[0]]) < step * 1.5)))
    for k, v in controls.items():
        orient(k, v)
    for i in anchor.feed:
        if i in m.gates and len(lanes) == 1:
            orient(i, int(i in controls))
    for k in m.gates:
        if k not in x or k not in columns:
            continue
        if m.gates[k] == m.nodes[k].get("D", m.nodes[k].get("C")) and any(
            c in x and x[c] > x[k] and y[c] == y[k] and m.gates[c] == m.gates[k]
            for c in m.gates
            if c != k
        ):
            orient(k, 1)
    coords.update(occupied)
    slots = complete(par, m, coords, False)
    if slots and len({p[:2] for p in slots.values()}) == len(m.names):
        return placement(par, m.comps, slots)


def bridges(par, m, g, deadline):
    if not m.gates.keys() <= m.vertical.keys():
        return
    poles = stages(m)
    if not poles or len(poles) > 2:
        return
    front, main, leaves = collapse(m)
    if leaves:
        return
    rel = correspondence(front)
    blocks, twins = fold(front, rel)
    info = peel(m, front, blocks, poles)
    if not info:
        return
    anchor, lanes, keep, branches = info
    variants = permutations(front, keep, (), deadline)
    # A bridge occupied by a two-terminal group is never split by a bias island.
    orders = []
    for rank, xx in variants:

        def width(u):
            return min(xx[i] for i in u.devices())

        if len(lanes) == 1:
            far = next(p[1] for p in lanes)
            pair = (anchor.first, anchor.second)
            if xx[pair[far][0]] < xx[pair[1 - far][0]]:
                xx = {k: (-v if k not in anchor.devices() else v) for k, v in xx.items()}
                l, r = xx[anchor.first[0]], xx[anchor.second[0]]
                for k in anchor.devices():
                    xx[k] = l + r - xx[k]
            xx1 = {}
            cur = 0
            for b in sorted(keep, key=lambda u: (u is anchor, width(u))):
                lo = width(b)
                xx1.update((k, cur + xx[k] - lo) for k in b.devices())
                cur = max(xx1.values()) + 1
            orders.append(xx1)
        else:
            orders.append(xx)
    for step, rise in [(104, 116), (98, 106), (108, 130), (120, 138), (132, 112)]:
        seen = set()
        for values in tiers(front, rel):
            for y in project_rows(front, blocks, values, twins):
                for x in orders:
                    for sign in (1, -1) if main else (1,):
                        if perf_counter() >= deadline:
                            return
                        for opt in (0, 1, 2):
                            pl = expand(
                                par,
                                m,
                                rel,
                                front,
                                main,
                                x,
                                lanes,
                                y,
                                anchor,
                                branches,
                                keep,
                                step,
                                rise,
                                sign,
                                opt,
                            )
                            if pl is not None:
                                k = tuple((*pl.pos_of(i), o) for i, o in enumerate(pl.orient))
                                if k not in seen:
                                    yield pl
                                    seen.add(k)

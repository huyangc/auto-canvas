"""Balance groups of columns and compare the sides of conductive forks."""

from .topology import CONTROL


def assembly(m, xs, ys):
    # Order a row around an interlocked pair, with the continuation of
    # each switched node on its own side. This is an alternative, not an
    # assumption that every two outputs mirror each other.
    for i, j, kind in m.peers:
        if kind != "cross" or i not in xs or j not in xs:
            continue
        if xs[i] > xs[j]:
            i, j = j, i
        u, v = m.gates[j], m.gates[i]
        for net, sign, own in ((u, -1, i), (v, 1, j)):
            for k, p in m.taps[net]:
                if k not in xs or k == own or p in CONTROL:
                    continue
                if abs(ys[k] - ys[own]) < 50 and (xs[k] - xs[own]) * sign < 0:
                    return False
    return True


def global_cost(m, pl):
    """Attachment incidence and left-to-right reading, outside the frozen metrics."""
    xy = [pl.pos_of(i) for i in range(len(m.names))]
    cost = 0
    left = min(x for x, y in xy)
    for i, (a, b) in m.vertical.items():
        x, _y = xy[i]
        if i in m.gates:
            continue
        if a in m.rails or b in m.rails:
            n = b if a in m.rails else a
            drive = [k for k, p in m.taps[n] if k in m.gates and p in CONTROL]
            taps = [k for k, p in m.taps[n] if k in m.gates and p not in CONTROL]
            if len(taps) >= 2 and m.types[i] == "capacitor":
                cost += min(160, max(0, max(xy[k][0] for k in taps) - x))
            if len(drive) > 1 and set(taps) & set(drive) and m.types[i] == "current-source":
                cost += min(168, (x - left) * 0.6)
    if len(m.gates) <= 1:
        for i, kind in enumerate(m.types):
            if i in m.gates:
                continue
            u, v = m.nodes[i].values()
            horizontal = pl.pin_dir(i, next(iter(m.nodes[i]))) in ("east", "west")
            if u not in m.rails and v not in m.rails:
                if (
                    m.gates
                    or max(len(m.taps[u]), len(m.taps[v])) > 2
                    or not any(len(taps) >= 4 for name, taps in m.taps.items() if name not in m.rails)
                ):
                    cost += 155 * (not horizontal)
            elif horizontal:
                cost += 60
    for i, j, kind in m.peers:
        if kind == "cross":
            cost += max(0, abs(xy[i][0] - xy[j][0]) - 146)
    # Avoid detached folded input stages on the far side of their bias loads.
    for i, j, kind in m.peers:
        if kind != "fork" or not all(len(m.taps[m.gates[k]]) == 1 for k in (i, j)):
            continue
        near = min(xy[i][0], xy[j][0])
        for k in (i, j):
            drain = m.nodes[k].get("D", m.nodes[k].get("C"))
            others = [p for p, pin in m.taps[drain] if p != k and p in m.gates and pin not in CONTROL]
            if len(others) >= 2:
                cost += min(90, max(0, near - min(xy[h][0] for h in others)) * 0.55)
    return cost


def reflections(m, groups, owner, floating, orders):
    """Derive mirror partners from common returns or reciprocal control ports.

    Do not force a pair through another pair. Try nesting it on the two
    outer columns when the two half-circuits share both nodes.
    """
    done = set()
    for i, j, kind in m.peers:
        if kind != "cross" or i not in owner or j not in owner:
            continue
        sides = []
        for device, net in ((i, m.gates[j]), (j, m.gates[i])):
            sides.append(
                {
                    owner[h]
                    for h, pin in m.taps[net]
                    if pin not in CONTROL
                    and h != device
                    and h in owner
                    and owner[h] not in floating
                    and owner[h] != owner[device]
                }
            )
        if len(sides[0]) != 1 or len(sides[1]) != 1:
            continue
        seq = (next(iter(sides[0])), owner[i], owner[j], next(iter(sides[1])))
        if len(set(seq)) < 4 or set(seq) & floating.keys():
            continue
        for order in orders[:2]:
            rest = tuple(k for k in order if k not in seq)
            for base in (rest + seq, seq + rest):
                if base not in done:
                    yield base
                    done.add(base)


def shaped(m, xs, ys):
    """Keep single-ended loads near the stage they serve."""
    target = ys.copy()
    for i, (a, b) in m.vertical.items():
        if i in m.gates or b not in m.rails or a in m.rails:
            continue
        drivers = [k for k in m.above[a] if k in m.gates and k != i]
        lower = [k for k in m.below[a] if k in m.gates and k != i]
        if (
            len(drivers) == len(lower) == 1
            and xs[drivers[0]] == xs[lower[0]]
            and target[lower[0]] - target[drivers[0]] > 152
        ):
            target[i] = target[drivers[0]] + 116
    # A single floating return should be centered at the pair's own tier,
    # not inadvertently attached to another device on the same row.
    for i, j, kind in m.peers:
        if kind == "cross" and i in ys and j in ys:
            net = m.nodes[i].get("S", m.nodes[i].get("E"))
            if net in m.rails or m.nodes[j].get("S", m.nodes[j].get("E")) != net:
                continue
            tail = [k for k, p in m.taps[net] if k not in (i, j) and p not in CONTROL and k in ys]
            if len(tail) == 1 and m.vertical[i][1] == net and ys[tail[0]] > ys[i] + 130:
                target[tail[0]] = ys[i] + 112
    return target

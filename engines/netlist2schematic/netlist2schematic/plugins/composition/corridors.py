"""Place a two-port path in the common channel between its terminal columns."""

from itertools import product

from .geometry import complete, core, snap
from .ladders import slot


def chains(m):
    # Walk only through true two-terminal junctions. A measurement or drive
    # port on an intermediate node must terminate the floating chain.
    remaining = {k for k in m.links if k not in m.gates}

    def interior(n):
        return len(m.taps[n]) == 2 and all(k in remaining for k, p in m.taps[n])

    paths = []
    for i in sorted(remaining, key=m.keys.__getitem__):
        if i not in remaining:
            continue
        ends = [n for n in m.nodes[i].values() if not interior(n)]
        if not ends:
            continue
        node = ends[0]
        path = []
        while i in remaining:
            path.append((i, node))
            node = next(n for n in m.nodes[i].values() if n != node)
            if not interior(node):
                break
            i = next(k for k, _ in m.taps[node] if k != i)
        if node != ends[0]:
            paths.append((path, node))
        remaining.difference_update(k for k, _ in path)
    return paths


def cut(m, net, xs, ys):
    up, down = m.above[net], m.below[net]
    if not up or not down:
        return None
    lo, hi = max(ys[i] for i in up), min(ys[i] for i in down)
    columns = {xs[i] for i in up} & {xs[i] for i in down}
    if not columns:
        # A resistor at the top of a fan anchors the horizontal connection.
        columns = {xs[i] for i in (up if len(up) < len(down) else down)}
    return columns, lo, hi


def reserve(par, m, xs, ys, reverse, paths):
    xs, ys = xs.copy(), ys.copy()
    plans = []
    for group, v in paths:
        u = group[0][1]
        left, right = cut(m, u, xs, ys), cut(m, v, xs, ys)
        if not left or not right:
            continue
        a, lo, hi = left
        b, lo2, hi2 = right
        lo, hi = max(lo, lo2), min(hi, hi2)
        if lo >= hi:
            continue
        l, r = min(product(sorted(a), sorted(b)), key=lambda pair: abs(pair[1] - pair[0]))
        if l == r:
            continue
        # Expand at a real gap only. A column shared with an unrelated
        # branch stays intact, and a suspended tail follows its fan.
        width = 126 + 88 * (len(group) - 1)
        extra = width - abs(l - r)
        if extra > 0:
            mid = (l + r) / 2
            for k in xs:
                if xs[k] > mid:
                    xs[k] += extra
                elif xs[k] == mid:
                    xs[k] += snap(extra / 2)
        height = 128 if max(len(m.below[u]), len(m.below[v])) > 1 else 136
        if any(kind == "cross" and i in m.vertical and m.gates[i] in (u, v) for i, j, kind in m.peers):
            height = 208 if any(m.types[k] == "inductor" for k, n in group) else 170
        extra_y = height - (hi - lo)
        if extra_y > 0:
            for k in ys:
                if ys[k] >= hi:
                    ys[k] += extra_y
        # Recenter tails after an internal column was widened.
        for i, j, kind in m.peers:
            if kind != "fork" or i not in xs or j not in xs:
                continue
            source = m.nodes[i].get("S", m.nodes[i].get("E"))
            tails = [k for k, p in m.taps[source] if k in xs and k not in (i, j) and p not in {"G", "B"}]
            if len(tails) == 1:
                xs[tails[0]] = snap((xs[i] + xs[j]) / 2)
        plans.append((group, v))
    if not plans:
        return None
    result = core(par, m, xs, ys, reverse)
    for group, v in plans:
        a, y1, y2 = cut(m, group[0][1], xs, ys)
        b, y3, y4 = cut(m, v, xs, ys)
        l, r = min(product(sorted(a), sorted(b)), key=lambda pair: abs(pair[1] - pair[0]))
        y = (max(y1, y3) + min(y2, y4)) / 2
        for j, (k, n) in enumerate(group):
            x = (l + r) / 2 + (j - (len(group) - 1) / 2) * (88 if r > l else -88)
            result[k] = slot(par, m, k, n, "west" if l < r else "east", x, y)
        for n, x, other in ((group[0][1], l, r), (v, r, l)):
            devices = [k for k in m.links if m.gates.get(k) == n]
            if len(devices) == 1:
                k = devices[0]
                result[k] = x + (-82 if x < other else 82), snap(y), int(x < other)
    return complete(par, m, result, reverse)


def parallel(m, xs, ys):
    """Tie shunt columns parallel to the host stage to their *outer* side."""
    pairs = {}
    for i, (a, b) in m.vertical.items():
        if i in m.gates or a in m.rails or b in m.rails:
            continue
        devices = [k for k in m.gates if m.vertical.get(k) == (a, b)]
        if len(devices) == 1:
            pairs[i] = devices[0]
    return sum(abs(xs[i] - xs[j]) > 140 or ys[i] != ys[j] for i, j in pairs.items())

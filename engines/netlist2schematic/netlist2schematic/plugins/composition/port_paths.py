"""Real two-terminal chains around the ports of an active skeleton."""

from collections import defaultdict
from dataclasses import replace

from .geometry import snap
from .ladders import slot


def groups_at_ports(m):
    """Cut only on active terminals, rails, forks, open ends."""
    free = set(range(len(m.comps))) - m.gates.keys()

    def border(net):
        return net in m.rails or len(m.taps[net]) != 2 or any(i in m.gates for i, p in m.taps[net])

    paths = []
    for root in sorted(free, key=m.keys.__getitem__):
        if root not in free:
            continue
        ends = [n for n in m.nodes[root].values() if border(n)]
        if not ends:
            continue
        n = ends[0]
        i = root
        path = []
        while i in free:
            free.remove(i)
            path.append((i, n))
            n = next(v for v in m.nodes[i].values() if v != n)
            if border(n):
                break
            i = next(k for k, p in m.taps[n] if k != i)
        if n == ends[0]:
            return None
        paths.append((tuple(path), n))
    if free:
        return None
    return sorted(paths, key=lambda p: (-len(p[0]), tuple(m.keys[i] for i, n in p[0])))


def reverse(path, end):
    return tuple(
        (i, n) for (i, _), n in zip(path[::-1], [end] + [q for k, q in path[:0:-1]])
    ), path[0][1]


def skeleton(m):
    def strip(table):
        return defaultdict(
            list, {n: [k for k in vals if k in m.gates] for n, vals in table.items()}
        )

    return replace(
        m,
        vertical={k: v for k, v in m.vertical.items() if k in m.gates},
        above=strip(m.above),
        below=strip(m.below),
        links=[],
    )


def boundaries(m, xx, yy, core, margin):
    # (port, knot) = (axial, gate, common channel) in real terminal coordinates
    anchors = defaultdict(list)
    for n, pins in m.taps.items():
        if n in m.rails:
            continue
        upper = [i for i in m.above[n] if i in xx]
        lower = [i for i in m.below[n] if i in xx]
        if upper and lower:
            y = snap((max(yy[i] for i in upper) + min(yy[i] for i in lower)) / 2)
            both = {xx[k] for k in upper} & {xx[k] for k in lower}
            for x in sorted(both or {xx[i] for i in upper + lower}):
                anchors[n].append((x, y, 0, 0))
        elif upper or lower:
            direct = 1 if upper else -1
            plates = upper or lower
            y = (max if upper else min)(yy[i] for i in plates) + direct * margin
            xs = [xx[i] for i in plates]
            if len(xs) > 1:
                anchors[n].append((snap((max(xs) + min(xs)) / 2), y, 0, direct))
            for x in sorted(set(xs)):
                anchors[n].append((x, y, 0, direct))
        else:
            for i, pin in pins:
                if i not in xx:
                    continue
                sign = 1 if core[i][2] else -1
                anchors[n].append((xx[i] + sign * 88, yy[i], sign, 0))
    return anchors


def routes(par, m, path, face, x, y, h=84):
    dx, dy = {"west": (h, 0), "east": (-h, 0), "south": (0, -h), "north": (0, h)}[face]
    return {i: slot(par, m, i, n, face, x + j * dx, y + j * dy) for j, (i, n) in enumerate(path)}


def services(par, m, path, v, a, b, center, phase):
    x, y, side, stem = a
    w = len(path)
    step = 84
    side_out = side or ((1 if x >= center else -1) * phase)
    if b is not None:
        s, t, dir2, fork = b
        if s == x and t == y:
            return
        off = (w - 1) * step / 2
        if abs(s - x) >= (w - 1) * step + 58:
            k = 1 if x <= s else -1
            for line in dict.fromkeys([snap((y + t) / 2), y, t, min(y, t) - 78, max(y, t) + 78]):
                err = abs(line - y) + abs(line - t)
                yield (
                    err + abs(s - x) * 0.2,
                    routes(par, m, path, "west" if k == 1 else "east", (s + x) / 2 - off * k, line),
                )
        if abs(t - y) >= (w - 1) * step + 64:
            k = 1 if y <= t else -1
            adj = (s + x) / 2
            for line in dict.fromkeys([adj, x, s, x + side_out * 86, s - side_out * 86]):
                err = abs(line - x) + abs(line - s)
                yield (
                    err + abs(t - y) * 0.2,
                    routes(
                        par, m, path, "north" if k == 1 else "south", line, (t + y) / 2 - off * k
                    ),
                )
        return
    pole = m.rails.get(v)
    if pole:
        # A driver uses the gate's flank. The divider runs through the same tap.
        gap = 60 if stem == pole else (70 if side else 64)
        for dx in (0, side_out, -side_out, side_out * 2, -side_out * 2):
            for shift in (0, 18):
                row = y + pole * (gap + shift)
                yield (
                    abs(dx) * 86 + shift + int(dx * side_out < 0) * 14,
                    routes(par, m, path, "north" if pole == 1 else "south", x + dx * 86, row),
                )
        if w == 1:
            for h in (side_out, -side_out):
                yield (
                    (14 if stem == -pole else 115) + (h != side_out) * 12,
                    routes(par, m, path, "east" if h < 0 else "west", x + h * 86, y),
                )
        elif side:
            # Supply source terminates a signal chain on an access leg.
            for q in (0, 66):
                start = x + side * q
                pts = routes(par, m, path[:-1], "east" if side < 0 else "west", start, y)
                pts.update(
                    routes(
                        par,
                        m,
                        path[-1:],
                        "north" if pole == 1 else "south",
                        start + side * step * (w - 1),
                        y + pole * 70,
                    )
                )
                yield q / 3 - 36, pts
    else:
        for k in (side_out, -side_out):
            for t in (0, 68) if side else (80, 98):
                yield (
                    t * 0.5 + 120 * (k != side_out),
                    routes(par, m, path, "east" if k < 0 else "west", x + k * t, y),
                )

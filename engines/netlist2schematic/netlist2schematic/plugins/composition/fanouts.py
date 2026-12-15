"""Lay out independent ladder networks around their true common terminals."""

from time import perf_counter

from .geometry import placement
from .ladders import slot


def stars(m):
    if m.gates:
        return []
    used = set()
    groups = []
    for signal, pins in m.taps.items():
        if signal in m.rails or len(pins) < 3:
            continue
        paths = []
        for k, _ in pins:
            n = signal
            path = []
            while True:
                if k in used or k in m.gates or len(m.nodes[k]) != 2:
                    return []
                used.add(k)
                path.append((k, n))
                n = next(s for s in m.nodes[k].values() if s != n)
                if n in m.rails:
                    break
                if len(m.taps[n]) != 2:
                    return []
                k = next(i for i, p in m.taps[n] if i != k)
            paths.append((m.rails[n], path))
        if len(set(e for e, p in paths)) != 2:
            return []
        groups.append(paths)
    if len(used) != len(m.comps):
        return []
    return sorted(
        groups, key=lambda pack: sorted((side, tuple(m.keys[i] for i, _ in p)) for side, p in pack)
    )


def fanouts(par, m, deadline):
    groups = stars(m)
    if not groups:
        return
    if any(len(paths) > 7 for paths in groups):
        return
    for span, step, dy, spread in [
        (76, 78, 50, 126),
        (84, 82, 52, 138),
        (80, 78, 50, 144),
        (72, 74, 50, 158),
    ]:
        for match in (1, -1):
            for mirror in (1, -1):
                origin = 0
                coords = {}
                for h, paths in enumerate(groups):
                    sign = mirror if h % 2 else -mirror

                    def category(t):
                        side, p = t
                        return len(p), tuple((m.types[i], m.keys[i]) for i, n in p)

                    up, lo = [
                        sorted([q for q in paths if q[0] == e], key=category, reverse=True)
                        for e in (-1, 1)
                    ]
                    if abs(len(up) - len(lo)) > 1:
                        return
                    anchor = None
                    if len(up) != len(lo):
                        seq = max([up, lo], key=len)
                        # remove an independent current source in preference
                        # to separating the matched bypass legs.
                        focus = [p for p in seq if len(p[1]) == 1]
                        if not focus:
                            return
                        anchor = min(
                            focus,
                            key=lambda p: (m.types[p[1][0][0]] != "current-source", category(p)),
                        )
                        seq.remove(anchor)
                    for seq in (up, lo):
                        for j, (side, line) in enumerate(seq):
                            q = j if match == 1 else len(seq) - j - 1
                            for k, (i, n) in enumerate(line):
                                coords[i] = slot(
                                    par,
                                    m,
                                    i,
                                    n,
                                    "south" if side < 0 else "north",
                                    q * sign * span,
                                    side * (dy + k * step),
                                )
                    if anchor:
                        i, n = anchor[1][0]
                        coords[i] = slot(
                            par, m, i, n, "east" if sign == 1 else "west", -sign * span, 0
                        )
                    keys = [i for s, path in paths for i, n in path]
                    dx = origin - min(coords[i][0] for i in keys)
                    for i in keys:
                        x, y, o = coords[i]
                        coords[i] = (x + dx, y, o)
                    origin = max(coords[i][0] for i in keys) + spread
                if perf_counter() >= deadline:
                    return
                if len(coords) == len({c[:2] for c in coords.values()}):
                    yield placement(par, m.comps, coords)

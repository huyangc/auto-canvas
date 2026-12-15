"""Electrical supports for compensated outputs and local control accessories.

No placement, net naming or expected number of amplifier stages is used.
"""

from collections import defaultdict
from math import fsum

from .corridors import chains
from .port_paths import reverse
from .topology import CONTROL


def stages(m):
    """An RC line joins a driven pole to that driver's own drain/collector."""
    hubs = defaultdict(list)
    for path, v in chains(m):
        if any(m.types[i] not in ("resistor", "capacitor", "inductor") for i, n in path):
            continue
        u = path[0][1]
        drivers = []
        for i, n in m.gates.items():
            if i not in m.vertical or n not in (u, v) or u == v:
                continue
            out = m.nodes[i].get("D", m.nodes[i].get("C"))
            if out != (v if n == u else u):
                continue
            drivers.append((i, out, n, path if n == u else reverse(path, v)[0]))
        if len(drivers) != 1:
            continue
        i, out, n, p = drivers[0]
        if not m.above[n] or not m.below[n] or n in m.rails or out in m.rails:
            continue
        hubs[out].append((n, i, tuple(p)))
    return hubs


def controls(m):
    """A dedicated grounded source only, not the arbitrary hosts of a shared bias."""
    for i, gate in m.gates.items():
        if gate in m.rails or len(m.taps[gate]) != 2:
            continue
        for j, pin in m.taps[gate]:
            if j == i or m.types[j] not in ("voltage-source", "current-source"):
                continue
            if any(x in m.rails for x in m.nodes[j].values()):
                yield i, j, pin


def coupling_cost(m, p):
    """Use fixed pin spans. Allow local feedback along or across a stack."""

    def port(i, k):
        return p.pin_world(i, k)

    def pin(i, net):
        return port(i, next(k for k, v in m.nodes[i].items() if v == net))

    def excursion(x, a, b):
        return max(0, x - max(a, b), min(a, b) - x)

    offsets = []
    for pole, channels in stages(m).items():
        for tap, driver, path in channels:
            # Only compare a return channel to the main closest tap, not
            # to other inputs on that electrical node.
            start = pin(path[0][0], tap)
            entry = port(driver, "D" if "D" in m.nodes[driver] else "C")
            hosts = [
                pin(i, tap)
                for i, z in m.taps[tap]
                if i in m.gates and z not in CONTROL and i != driver
            ]

            def routing(host):
                left, high = host
                right, low = entry
                y = [p.pos_of(k)[1] for k, n in path]
                x = [p.pos_of(k)[0] for k, n in path]

                def deviation(v, a, b):
                    return (
                        sum(excursion(z, a, b) for z in v) / len(v)
                        + sum(abs(s - t) for s, t in zip(v, v[1:]))
                        - abs(v[-1] - v[0])
                    )

                shape = deviation(x, left, right) + deviation(y, high, low)
                reach = max(0, abs(start[0] - left) + abs(start[1] - high) - 130)
                return min(3.0, shape / 90 + reach / 170)

            if hosts:
                offsets.append(min(routing(h) for h in hosts))
    access = []
    for i, j, pin2 in controls(m):
        pt = port(i, "G" if "G" in m.nodes[i] else "B")
        end = port(j, pin2)
        direction = p.pin_dir(i, "G" if "G" in m.nodes[i] else "B")
        behind = (end[0] - pt[0]) * (1 if direction == "east" else -1) < -5
        dist = abs(pt[0] - end[0]) + abs(pt[1] - end[1])
        access.append(min(3.0, max(0, dist - 85) / 150 + int(behind)))
    return dict(
        channels=len(offsets),
        coupling=round(fsum(offsets), 4),
        controls=len(access),
        source=round(fsum(access), 4),
    )


def traces(m, p, routes):
    """Measure ink that has left its own terminals' envelope.

    Two dead bands absorb mandatory escape lengths and room for terminals.
    Each net is counted independently, using final merged orthogonal lines.
    """
    outside = detour = tight = 0
    xs, ys = zip(*(p.pos_of(i) for i in range(len(m.comps))))
    for n, segments in routes:
        points = [p.pin_world(i, k) for i, k in m.taps[n]]
        if len(points) < 2:
            continue
        px, py = zip(*points)
        env = (min(px) - 46, min(py) - 46, max(px) + 46, max(py) + 46)
        box = (min(xs) - 52, min(ys) - 52, max(xs) + 52, max(ys) + 52)

        def beyond(bounds, a, b):
            axis = int(a[0] == b[0])
            v = a[1 - axis]
            low, high = sorted((a[axis], b[axis]))
            if not bounds[1 - axis] <= v <= bounds[3 - axis]:
                return high - low
            return high - low - max(0, min(high, bounds[axis + 2]) - max(low, bounds[axis]))

        extra = sum(beyond(env, *s) for s in segments)
        outside += sum(beyond(box, *s) for s in segments)
        delta = sum(abs(b[0] - a[0]) + abs(b[1] - a[1]) for a, b in segments) - (
            max(px) - min(px) + max(py) - min(py)
        )
        detour += min(extra, max(0, delta))
        tight = max(tight, min(extra, max(0, delta)))
    return dict(exterior=outside, excursion=detour, worst=tight)

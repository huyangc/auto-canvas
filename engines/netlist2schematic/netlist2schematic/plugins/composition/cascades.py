"""Order complementary through-stacks by which one drives the next.

Only actual driver ports inform horizontal ordering. A shared command
may align two control pins but never establishes a driver by itself.
"""

from itertools import product
from time import perf_counter

from .geometry import core, placement, snap
from .passages import dual_commands
from .topology import CONTROL
from .towers import arrangements, build, slots


def cascades(par, m, g, deadline):
    if len(m.vertical) != len(m.comps):
        return
    candidates = list(dual_commands(m))
    if not candidates:
        return
    units = build(m, g)
    groups = {k: j for j, q in enumerate(units) if not q.second for k in q.first}
    # Do not change the phase of a cross-coupled or differential arm.
    paths = []
    for a, b in candidates:
        if a not in groups or groups[a] != groups.get(b):
            continue
        path = units[groups[a]].first
        first, last = path.index(a), path.index(b)
        if first >= last:
            return
        paths.append(path[first : last + 1])
    if not paths or len(set(k for path in paths for k in path)) != sum(map(len, paths)):
        return
    # A single directional command should not displace another branch
    # merely because the two happen to be clocked together.
    if not any(len(path) > 2 for path in paths):
        return
    plans = list(slots(m, g, units))
    combos = sorted(arrangements(m, g, units, deadline), key=lambda z: z[:2])

    def support(x):
        return sum(
            len(path) * (x[k] >= x[path[0]])
            for path in paths
            for k, pin in m.taps[m.gates[path[0]]]
            if k in x and pin not in CONTROL
        )

    ordered = sorted(combos, key=lambda z: (support(z[2]), z[:2]))
    for pitch, step in [(168, 96), (148, 104), (132, 96), (180, 112)]:
        for alt, row, arr in product(range(3), plans, ordered[:4]):
            if perf_counter() >= deadline:
                return
            _, tier = row
            x = {k: snap(x * pitch) for k, x in arr[2].items()}
            y = {k: step * v for k, v in tier.items()}
            seats = core(par, m, x, y, False)
            for path in paths:
                src = m.gates[path[0]]
                origins = [x[k] for k, pin in m.taps[src] if k in x and pin not in CONTROL]
                inlet = int(sum(origins) > len(origins) * x[path[0]])
                for i in path:
                    face = inlet
                    if alt == 1 and i not in (path[0], path[-1]):
                        targets = [x[k] for k, p in m.taps[m.gates[i]] if x[k] != x[i]]
                        if targets:
                            face = int(sum(targets) > len(targets) * x[i])
                    if alt == 2:
                        face = 0
                    pin = "D" if "D" in m.nodes[i] else "C"
                    seats[i] = x[i] - par.pin_pos(m.types[i], face, pin)[0], y[i], face
            if len({s[:2] for s in seats.values()}) == len(m.names):
                yield placement(par, m.comps, seats)

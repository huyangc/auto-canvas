"""Synthesize two-sided fan blocks and split-band amplifier sections.

Relationships specify axes, polarity, handedness and access. No saved
coordinates or sketch annotations participate in generation.
"""

from itertools import product

from .corridors import reserve
from .geometry import placement, snap, vertical_center
from .stacks import columns
from .topology import CONTROL


def cross_block(par, m, groups, owner, floating, paths):
    """A balanced interlocked pair with an inner trunk and outer taps."""
    for i, j, kind in m.peers:
        if kind != "cross" or i not in owner or j not in owner:
            continue
        signals = (m.gates[j], m.gates[i])
        if not any(p[0][1] in signals and end in signals for p, end in paths):
            continue
        if owner[i] == owner[j]:
            continue
        assignment = {owner[i]: -1, owner[j]: 1}
        for side, n in zip((-1, 1), signals):
            hosts = [
                h
                for h, p in m.taps[n]
                if p not in CONTROL
                and h in owner
                and owner[h] not in floating
                and owner[h] not in (owner[i], owner[j])
            ]
            for h in sorted(hosts, key=lambda k: (-len(groups[owner[k]]), m.keys[k])):
                if owner[h] not in assignment:
                    assignment[owner[h]] = side * (
                        1 + 2 * sum(1 for x in assignment.values() if x * side > 0)
                    )
            for h, p in m.taps[n]:
                if (
                    p in CONTROL
                    and h in owner
                    and h not in (i, j)
                    and owner[h] not in assignment
                    and owner[h] not in floating
                ):
                    assignment[owner[h]] = side * (
                        1 + 2 * sum(1 for x in assignment.values() if x * side > 0)
                    )
        if len(assignment) < 4:
            continue
        others = [k for k in range(len(groups)) if k not in floating and k not in assignment]
        for width, anchor in product((118, 138), (False, True)):
            coords = {k: value * width / 2 for k, value in assignment.items()}
            for k in others:
                coords[k] = min(coords.values()) - width
            for k, ends in floating.items():
                coords[k] = (min(coords[t] for t in ends) + max(coords[t] for t in ends)) / 2
            xs = {h: 400 + snap(coords[k]) for h, k in owner.items()}
            ys = {h: 100 + snap(106 * (vertical_center(m, h) - 0.5)) for h in owner}
            for k, n in zip((i, j), signals):
                # A one-port load above a split can attach to the principal
                # column or the midpoint of its own fan.
                if anchor:
                    for h, p in m.taps[n]:
                        if h in owner and owner[h] in floating and p not in CONTROL:
                            xs[h] = xs[k]
                for h in m.below[n]:
                    if h != k and h in m.gates and m.vertical[h][1] not in m.rails:
                        ys[k] = ys[h]
            feed = m.nodes[i].get("S", m.nodes[i].get("E"))
            if feed == m.nodes[j].get("S", m.nodes[j].get("E")) and feed not in m.rails:
                tail = [k for k, p in m.taps[feed] if k in ys and k not in (i, j) and p not in CONTROL]
                if len(tail) == 1 and feed == m.vertical[i][1]:
                    ys[tail[0]] = ys[i] + 110
            slots = reserve(par, m, xs, ys, anchor, paths)
            if slots is not None:
                pl = placement(par, m.comps, slots)
                pl.corridor = True
                pl.paired_columns = True
                yield pl


def midpoint_bands(par, m, owner, floating, orders, paths):
    """Separate the bias return, the fork and a downstream stage into bands.

    The first section is a diode reference driven by its own current source.
    The passive crossover is on the transfer-node channel, never under a gate.
    """
    if not paths or not any(k == "fork" for _, _, k in m.peers):
        return
    for order in orders:
        if len(order) < 3:
            continue
        terminal = order[-1]
        if not any(
            i not in m.gates and owner[i] == terminal and b in m.rails
            for i, (a, b) in m.vertical.items()
        ):
            continue
        x = columns(order, floating)
        for dx, dy in ((92, 86), (100, 96), (110, 98)):
            xs = {i: 100 + snap(x[k] * dx) for i, k in owner.items()}
            ys = {i: 100 + snap((vertical_center(m, i) - 0.5) * dy) for i in owner}
            for i, k in owner.items():
                if k == terminal:
                    ys[i] -= snap(dy * 0.6)
            slots = reserve(par, m, xs, ys, False, paths)
            if not slots:
                continue
            # Shift the output devices one track toward their load. Only
            # adjust empty space between the final legs, never symbol sizes.
            pl = placement(par, m.comps, slots)
            pl.corridor = True
            pl.paired_columns = True
            yield pl

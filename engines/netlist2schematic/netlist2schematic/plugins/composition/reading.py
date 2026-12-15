"""Frozen geometry measurements for comparing complete diagrams of a single circuit.

All inputs share one typed net incidence list. Missing relations have zero
*support*, never an imputed perfect percentage. Units are canvas points.
"""

from collections import Counter
from itertools import combinations

from .topology import CONTROL

VERSION = "port-reading-1"
PITCH = 100.0


def trace_cost(metrics):
    return metrics["wirelength"] + 32 * metrics["bends"] + 95 * metrics["crossings"]


def measure(m, pl):
    x, y, axis, gate_x = {}, {}, {}, {}
    for i in range(len(m.comps)):
        x[i], y[i] = pl.pos_of(i)
        if i in m.gates:
            pin = "D" if "D" in m.nodes[i] else "C"
            axis[i] = pl.pin_world(i, pin)[0]
            gate_x[i] = pl.pin_world(i, "G" if pin == "D" else "B")[0]
        else:
            axis[i] = x[i]
    values = Counter()
    sample = Counter()

    def add(key, value):
        values[key] += float(value)
        sample[key] += 1

    plane = set()
    for a, b, kind in m.peers:
        if kind == "gate" and len([i for i, p in m.taps[m.gates[a]] if p in CONTROL]) > 2:
            continue
        if x[a] > x[b]:
            a, b = b, a
        add("pair_skew", min(2, abs(y[a] - y[b]) / PITCH))
        if y[a] == y[b]:
            unrelated = [i for i in m.gates if y[a] == y[i] and x[a] < x[i] < x[b]]
            add("insertions", len(unrelated) if kind != "gate" else min(1, len(unrelated)))
            add("pair_span", max(0, (abs(axis[a] - axis[b]) - 158) / PITCH))
            if kind != "fork" or all(len(m.taps[m.gates[i]]) == 1 for i in (a, b)):
                inward = kind != "fork"
                add("facing", int((gate_x[a] > x[a]) != inward) + int((gate_x[b] < x[b]) != inward))
        if kind == "fork":
            p = "S" if "S" in m.nodes[a] else "E"
            common = m.nodes[a][p]
            others = [i for i, pin in m.taps[common] if i not in (a, b) and pin not in CONTROL]
            if len(others) == 1:
                add("tail", min(2, abs(axis[others[0]] - (axis[a] + axis[b]) / 2) / PITCH))
    for n, taps in m.taps.items():
        if n in m.rails:
            continue
        up, down = m.above[n], m.below[n]
        if len(up) == len(down) == 1:
            i, j = up[0], down[0]
            active = i in m.gates and j in m.gates
            if active or len(taps) == 2:
                add("stack" if active else "attachment_axis", min(2, abs(axis[i] - axis[j]) / PITCH))
                add("inversion" if active else "attachment_order", int(y[j] <= y[i]))
                if active:
                    plane.add((i, j))
        if len(taps) > 1:
            for i, pin in taps:
                if i in m.gates:
                    continue
                u, v = pl.pin_world(i, pin)
                distance = min(
                    abs(u - a) + abs(v - b)
                    for h, p in taps
                    if (i, pin) != (h, p)
                    for a, b in [pl.pin_world(h, p)]
                )
                add("attachment_span", max(0, (distance - 118) / PITCH))
    for (a, b), (i, j) in combinations(sorted(plane), 2):
        if y[a] == y[i] and y[b] == y[j]:
            add("order_swaps", int((axis[a] - axis[i]) * (axis[b] - axis[j]) < 0))
    for side in (-1, 1):
        aligned = [i for i, (a, b) in m.vertical.items() if m.rails.get(a if side == -1 else b) == side]
        if aligned:
            common = Counter(y[i] for i in aligned).most_common(1)[0][0]
            for i in aligned:
                if i not in m.gates:
                    pin = next(p for p, v in m.nodes[i].items() if m.rails.get(v) == side)
                    add("supply_turn", int(pl.pin_dir(i, pin) != ("north" if side == -1 else "south")))
                if len(aligned) > 1:
                    add("rail_skew", min(1, abs(y[i] - common) / PITCH))
    for i, gate in m.gates.items():
        if gate in m.rails:
            continue
        if len(m.taps[gate]) == 1:
            col = [
                j
                for j in x
                if j != i and abs(y[j] - y[i]) < 36 and (x[j] - x[i]) * (gate_x[i] - x[i]) > 0
            ]
            add("blocked_input", int(any(abs(x[j] - x[i]) < 94 for j in col)))
            add("flow", int(gate_x[i] > x[i]))
    add("extent", (max(x.values()) - min(x.values()) + max(y.values()) - min(y.values())) / PITCH)
    return {
        "version": VERSION,
        "support": dict(sample),
        "raw": dict(values),
        "penalty": round(sum(v * WEIGHT[k] for k, v in values.items()), 3),
    }


WEIGHT = {
    "stack": 165,
    "inversion": 210,
    "pair_skew": 134,
    "insertions": 187,
    "pair_span": 53,
    "facing": 47,
    "tail": 106,
    "attachment_axis": 78,
    "attachment_order": 68,
    "attachment_span": 42,
    "supply_turn": 106,
    "rail_skew": 59,
    "order_swaps": 255,
    "blocked_input": 52,
    "flow": 9,
    "extent": 14,
}

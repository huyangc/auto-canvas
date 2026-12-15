"""Non-compensatory check on the two actual drawings. No routing or IO."""

from collections import defaultdict
from itertools import combinations

from .reading import PITCH
from .topology import CONTROL, LEAD

VERSION = "role-retention-4"


def local_sets(m):
    """Peer membership is local. Shared control or ground alone is insufficient."""
    for a, b, role in m.peers:
        if role == "gate" and sum(p in CONTROL for _, p in m.taps[m.gates[a]]) > 2:
            continue
        yield role, (a, b)
    groups = defaultdict(list)
    for i in m.gates:
        p = "S" if "S" in m.nodes[i] else "E"
        node = m.nodes[i][p]
        if node not in m.rails:
            groups[m.types[i], node].append(i)
    for members in groups.values():
        if len(members) > 2 and len({m.gates[i] for i in members}) > 1:
            yield "fan", tuple(members)


def attached_outputs(m):
    """Follow corresponding drain-to-control taps, ignoring shared rails."""
    for i, j in combinations(m.gates, 2):
        if m.types[i] != m.types[j] or m.gates[i] != m.gates[j] or m.gates[i] in m.rails:
            continue
        term = "D" if "D" in m.nodes[i] else "C"
        a, b = m.nodes[i][term], m.nodes[j][term]
        if a == b or a in m.rails or b in m.rails:
            continue
        first, second = ([k for k, p in m.taps[n] if p in CONTROL] for n in (a, b))
        if len(first) == len(second) == 1:
            u, v = first[0], second[0]
            if m.types[u] == m.types[v] and len({i, j, u, v}) == 4:
                yield i, j, u, v


def links(m):
    """Protect a visible single R/L continuation across two conduction pins."""
    for i, kind in enumerate(m.types):
        if kind not in ("resistor", "inductor"):
            continue
        endpoints = []
        for n in m.nodes[i].values():
            if n in m.rails:
                break
            active = [(k, p) for k, p in m.taps[n] if p in LEAD and k in m.gates]
            if len(active) != 1 or any(
                k != i and k not in m.gates and m.types[k] != "capacitor" for k, _ in m.taps[n]
            ):
                break
            endpoints.append(active[0])
        if len(endpoints) == 2 and endpoints[0][0] != endpoints[1][0]:
            yield i, endpoints


def protect(m, old, new, before, after):
    """Return explicit reasons a smaller drawing would dismantle legible units."""
    issues = []

    def lost(key, ids):
        issues.append({"reason": key, "members": [m.names[i] for i in ids]})

    def bounds(p, ids):
        points = [p.pos_of(i) for i in ids]
        ys = [y for x, y in points]
        # A narrow corridor can intentionally stagger symbols within one tier.
        if max(ys) - min(ys) > PITCH / 3:
            return None
        return min(x for x, y in points), max(x for x, y in points), (min(ys) + max(ys)) / 2

    def intact(p, ids):
        box = bounds(p, ids)
        if box is None:
            return False
        l, r, y = box
        return not any(
            k not in ids and abs(y - p.pos_of(k)[1]) <= PITCH / 3 and l < p.pos_of(k)[0] < r
            for k in m.gates
        )

    for role, ids in local_sets(m):
        if intact(old, ids) and not intact(new, ids):
            lost("split_" + role, ids)

    def flanking(p, ids):
        hosts = bounds(p, ids[:2])
        arms = bounds(p, ids[2:])
        return hosts and arms and arms[0] < hosts[0] and arms[1] > hosts[1]

    for ids in attached_outputs(m):
        if flanking(old, ids):
            if not flanking(new, ids):
                lost("output_flanks", ids)
            else:

                def matching(p):
                    a, b, u, v = (p.pos_of(i)[0] for i in ids)
                    return (b - a) * (v - u) > 0

                if matching(old) and not matching(new):
                    lost("output_identity", ids)
    for k, ends in links(m):
        (a, ap), (b, bp) = ends

        def deviation(p):
            x, y = p.pos_of(k)
            xa, ya = p.pin_world(a, ap)
            xb, yb = p.pin_world(b, bp)
            if min(ya, yb) < y < max(ya, yb) and all(
                p.pin_dir(k, pin) in ("north", "south") for pin in m.nodes[k]
            ):
                return max(xa, xb, x) - min(xa, xb, x)
            return float("inf")

        if deviation(old) <= PITCH * 0.1 and deviation(new) > PITCH * 0.5:
            lost("broken_series_axis", (a, k, b))
    a, b = before["v1"]["raw"], after["v1"]["raw"]
    worse = any(b.get(k, 0) > a.get(k, 0) for k in ("flow", "blocked_input"))
    r, s = before["metrics"], after["metrics"]
    if (
        worse
        and s["wirelength"] > r["wirelength"]
        and s["bends"] > r["bends"]
        and after["stage_errors"] >= before["stage_errors"]
    ):
        lost("input_access_with_longer_path", ())
    return issues

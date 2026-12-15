"""Explain long straight inter-stage spans by actual, ordered signal returns.

Only topology establishes possible relations. Never use the generated
geometry to decide whether one version should be evaluated on fewer roles.
"""

from collections import defaultdict
from itertools import combinations

from .channel_reading import stages
from .retention import attached_outputs
from .topology import CONTROL


def feedback_pairs(m):
    """A single return between a control and the driver's own output stack."""
    for pole, paths in stages(m).items():
        if len(paths) != 1 or len(m.above[pole]) != 1 or len(m.below[pole]) != 1:
            continue
        tap, driver, path = paths[0]
        if len(path) < 2 or len(set(i for i, _ in path)) != len(path):
            continue
        up, down = m.above[pole][0], m.below[pole][0]
        if driver in (up, down):
            yield pole, up, down, tap, path


def occupied(m, p, x, y, arc):
    """Credit only the corridor actually occupied, with a floor on unused space.

    An ordered horizontal return meets a straight column on either side.
    Count the vertical intervals of consecutive tap-side devices between
    the two output devices. Gaps in an unrelated column earn no credit.
    """
    _pole, up, down, tap, path = arc
    if abs(x[up] - x[down]) > 12 or y[up] >= y[down]:
        return 0
    row = y[path[0][0]]
    if not y[up] + 45 <= row <= y[down] - 45:
        return 0
    column = (x[up] + x[down]) / 2
    sign = 1 if column > x[path[0][0]] else -1
    for i, entry in path:
        if abs(y[i] - row) > 8:
            return 0
        if not any(
            node == entry and p.pin_dir(i, k) == ("west" if sign == 1 else "east")
            for k, node in m.nodes[i].items()
        ):
            return 0
    steps = [x[i] for i, _ in path] + [column]
    if not all(32 <= (b - a) * sign <= 125 for a, b in zip(steps, steps[1:])):
        return 0
    anchors = []
    for i in m.above[tap]:
        for j in m.below[tap]:
            if abs(x[i] - x[j]) > 12 or not y[i] < row < y[j] or y[j] - y[i] > 190:
                continue
            # With a common load, the arm connected to that load can
            # have a second, co-level driver closer to the entrance.
            arms = [k for k in m.above[tap] if abs(y[k] - y[i]) <= 12] + [
                k for k in m.below[tap] if abs(y[k] - y[j]) <= 12
            ]
            if not any(34 <= (steps[0] - x[k]) * sign <= 125 for k in arms):
                continue
            anchors.append((i, j))
    if len(anchors) != 1:
        return 0

    top, bottom = anchors[0]
    # Follow incidence, rather than just counting symbols in the same x-band.
    chain = {top, bottom}
    for current, side, reach in [(top, 0, m.above), (bottom, 1, m.below)]:
        while True:
            node = m.vertical[current][side]
            if node in m.rails:
                break
            neighbors = [j for j in reach[node] if abs(x[j] - x[current]) <= 12 and j not in chain]
            if len(neighbors) != 1 or abs(y[neighbors[0]] - y[current]) > 150:
                break
            current = neighbors[0]
            chain.add(current)
    marks = sorted(y[i] for i in chain if y[up] + 52 <= y[i] <= y[down] - 52)
    # Each consecutive row occupies up to one 96-unit tier. No double counting.
    return sum(min(96, b - a) for a, b in zip([y[up]] + marks, marks))


def shared_feeds(m, g):
    """A small shunt capacitor is not a second source of bias current."""
    settled = {i for i, _, _ in g.centers}
    for k, arm in enumerate(g.arms):
        if k in settled or not set(arm.members) <= m.gates.keys():
            continue
        i, j = arm.members
        node = m.nodes[i].get("S", m.nodes[i].get("E"))
        if node in m.rails or node != m.nodes[j].get("S", m.nodes[j].get("E")):
            continue
        terms = {
            u
            for u, pin in m.taps[node]
            if pin not in CONTROL and u not in arm.members and m.types[u] != "capacitor"
        }
        if len(terms) == 1:
            v = next(iter(terms))
            if m.types[v] == "current-source" and v in m.vertical:
                yield i, j, v


def receivers(m):
    """Paired controlled devices at the ends of two matched fanout legs."""
    pairs = set()
    for _, _, u, v in attached_outputs(m):
        pair = tuple(sorted((u, v)))
        if pair in pairs:
            continue
        # A bipolar receiver can terminate at the common collector rail.
        shared = any(
            m.nodes[u].get(t) == m.nodes[v].get(t) and m.nodes[u].get(t) in m.rails
            for t in ("S", "E", "C")
        )
        if shared:
            pairs.add(pair)
            yield pair


def dual_commands(m):
    """A shared control on a complementary through-stack belongs on one side."""
    levels = defaultdict(list)
    for i, n in m.gates.items():
        if n not in m.rails and i in m.vertical:
            levels[n].append(i)
    for group in levels.values():
        for i, j in combinations(group, 2):
            if m.types[i] == m.types[j]:
                continue
            visited = set()
            for upper, lower in ((i, j), (j, i)):
                start = upper
                while start not in visited:
                    visited.add(start)
                    n = m.vertical[start][1]
                    if n in m.rails or len(m.above[n]) != 1 or len(m.below[n]) != 1:
                        break
                    start = m.below[n][0]
                    if start == lower:
                        yield upper, lower
                        break
                    if start not in m.gates:
                        break
                visited.clear()


def fork_windows(m, g):
    """Index paired flanks sharing the two distinct branch nodes of a fork.

    Both flanks must have the same control. A diode connected reference
    still represents a current mirror and receives no allowance for space.
    """
    neighbors = defaultdict(set)
    for h in g.joins:
        if h.junction != "common":
            neighbors[h.top].add(h.bottom)
            neighbors[h.bottom].add(h.top)
    centers = {k for k, _, _ in g.centers if g.arms[k].origin == "fork"}
    done = set()
    for k in centers:
        if k in done:
            continue
        group = {k}
        stack = [k]
        while stack:
            for n in neighbors[stack.pop()] - group:
                stack.append(n)
                group.add(n)
        done.update(group)
        if len(group & centers) != 1:
            continue
        posts = [g.arms[a].members for a in group - {k} if set(g.arms[a].members) <= m.gates.keys()]
        if len(posts) < 2:
            continue
        for other in group - {k}:
            a, b = g.arms[other].members
            if not {a, b} <= m.gates.keys() or m.gates[a] != m.gates[b]:
                continue
            if any(m.gates[i] in m.vertical[i] for i in (a, b)):
                continue
            yield frozenset((a, b)), (g.arms[k].members, posts)


def interior_span(x, y, i, j, window):
    """How much separation is legitimately occupied by a centered, related pair?"""
    if not window:
        return 0
    crossbar, posts = window
    a, b = sorted(crossbar, key=x.__getitem__)
    left, right = sorted((i, j), key=x.__getitem__)
    # A fork for which the flanks wander into adjoining regions is
    # still expensive, even if a single row looks centered.
    for u, v in posts:
        lo, hi = sorted((x[u], x[v]))
        if abs(lo - x[left]) > 16 or abs(hi - x[right]) > 16:
            return 0
    if abs(y[a] - y[b]) > 10 or abs(y[i] - y[j]) > 10:
        return 0
    if abs(x[i] + x[j] - x[a] - x[b]) > 48:
        return 0
    span = x[b] - x[a]
    if not 66 <= span <= 162:
        return 0
    if min(x[a] - x[left], x[right] - x[b]) < 60:
        return 0
    return min(158, span + 48)

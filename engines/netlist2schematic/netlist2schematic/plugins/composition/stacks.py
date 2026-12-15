"""Vertical path cover and global horizontal ordering of transistor columns."""

from collections import defaultdict
from itertools import combinations, permutations
from time import perf_counter

from .topology import ACTIVE, CONTROL


def stack_cover(m):
    """Resolve a supply fan locally, never pair devices through a rail."""
    next_edge, centered, previous = {}, [], set()
    fork = {frozenset((i, j)) for i, j, kind in m.peers if kind == "fork"}
    for net in m.depth:
        if net in m.rails:
            continue
        left, right = m.above[net], m.below[net]
        if not left or not right:
            continue
        if len(left) == 1 or len(right) == 1:
            single, fan = (left, right) if len(left) == 1 else (right, left)
            if len(fan) > 1 and (
                frozenset(fan) in fork
                or (
                    len({m.types[i] for i in fan}) == 1
                    and not any(m.types[i] == m.types[single[0]] for i in fan)
                    and len({m.vertical[i] for i in fan}) == len(fan)
                )
            ):
                centered.append((single[0], fan))
                continue

        def priority(pair):
            i, j = pair
            a, b = m.types[i], m.types[j]
            return (
                a == b,
                a in ACTIVE and b in ACTIVE,
                (a in ACTIVE) == (b in ACTIVE),
                any(kind == "cross" and (j in (x, y) or i in (x, y)) for x, y, kind in m.peers),
                a not in {"capacitor", "diode"},
                b not in {"capacitor", "diode"},
                m.keys[i],
                m.keys[j],
            )

        for i, j in sorted(((x, y) for x in left for y in right), key=priority, reverse=True):
            if i not in next_edge and j not in previous:
                next_edge[i] = j
                previous.add(j)
    chains = []
    for i in sorted(set(m.vertical) - previous, key=lambda k: m.keys[k]):
        chain = [i]
        while chain[-1] in next_edge:
            chain.append(next_edge[chain[-1]])
        chains.append(chain)
    owner = {i: k for k, chain in enumerate(chains) for i in chain}
    floating = {}
    for i, fan in centered:
        if len(chains[owner[i]]) == 1 and owner[i] not in [owner[h] for h in fan]:
            floating[owner[i]] = tuple(owner[x] for x in fan)
    # Nested forks inherit the coordinate of their own children, even
    # when those children are themselves shared tail sources.
    ordered = {}
    while floating:
        ready = [i for i, group in floating.items() if not set(group) & floating.keys()]
        if not ready:
            break
        for i in ready:
            ordered[i] = floating.pop(i)
    return chains, owner, ordered


def columns(order, floating):
    x = {k: n for n, k in enumerate(order)}
    for k, group in floating.items():
        x[k] = (min(x[j] for j in group) + max(x[j] for j in group)) / 2
    return x


def objective(m, owner, floating):
    """Hyperedge span, overlapping intervals and actual complementary tap order."""
    spans, bonds, targets, exposed = [], [], [], set()
    for net, taps in m.taps.items():
        if net in m.rails:
            continue
        members = {owner[i] for i, _ in taps if i in owner}
        conduct = {owner[i] for i, p in taps if p not in CONTROL and i in owner}
        controls = {owner[i] for i, p in taps if p in CONTROL and i in owner}
        if len(members) > 1:
            spans.append((tuple(members), 1.8 if conduct else 1.1))
        if len(conduct) > 1:
            spans.append((tuple(conduct), 2.5))
        if len(taps) == 1:
            exposed.update(controls)
        for g in controls - conduct:
            if len(conduct) == 1:
                targets.append((next(iter(conduct)), g))
    for i, j, kind in m.peers:
        if i in owner and j in owner and owner[i] != owner[j]:
            bonds.append((owner[i], owner[j], {"cross": 9, "fork": 8, "gate": 2.6}[kind]))
    # A bridge is local even if it contains several series members.
    neighbors = defaultdict(set)
    for i in m.links:
        for n in m.nodes[i].values():
            if n not in m.rails:
                neighbors[i].update(k for k, _ in m.taps[n] if k != i)
    for i in m.links:
        hosts = {owner[h] for h in neighbors[i] if h in owner}
        for j in neighbors[i]:
            if j in neighbors:
                hosts.update(owner[h] for h in neighbors[j] if h in owner)
        if len(hosts) > 1:
            spans.append((tuple(hosts), 1.15))
    inputs = {
        owner[i]
        for i in m.gates
        if i in owner and m.gates[i] not in m.rails and len(m.taps[m.gates[i]]) == 1
    }
    diffuser = {owner[i] for i, j, kind in m.peers if kind == "fork" and i in owner}
    diffuser.update(owner[j] for i, j, kind in m.peers if kind == "fork" and j in owner)
    shared = defaultdict(list)
    for k in floating:
        i = next(i for i in m.vertical if owner[i] == k)
        u, v = m.vertical[i]
        shared[m.depth[u] + m.depth[v]].append(k)
    by_tier = [tuple(pair) for group in shared.values() for pair in combinations(group, 2)]

    def cost(order):
        x = columns(order, floating)
        total = sum((1 if k in diffuser else 0.12) * x[k] for k in inputs)
        total += sum(12 * max(0, 1.25 - abs(x[i] - x[j])) for i, j in by_tier)
        for group, w in spans:
            xs = [x[j] for j in group]
            width = max(xs) - min(xs)
            total += w * (width + 0.4 * max(0, width - len(group) + 1) ** 2)
        total += sum(w * abs(x[a] - x[b]) for a, b, w in bonds)
        total += sum(0.65 * (x[a] > x[b]) for a, b in targets)
        total += sum(0.75 * min(x[k], len(order) - 1 - x[k]) for k in exposed)
        return total

    return cost


def order_stacks(m, chains, owner, floating, deadline):
    """Bounded whole-column insertion search with multiple starts."""
    order = tuple(k for k in range(len(chains)) if k not in floating)
    cost = objective(m, owner, floating)
    seen = {}
    if len(order) <= 6:
        for j, test in enumerate(permutations(order)):
            if j % 32 == 0 and j and perf_counter() >= deadline:
                break
            seen[test] = cost(test)
    else:
        starts = (order, order[::-1], tuple(sorted(order, key=lambda k: -len(chains[k]))))
        for start in starts:
            now = start
            for _ in range(8):
                score = seen.setdefault(now, cost(now))
                best = now
                for j, k in enumerate(now):
                    if perf_counter() >= deadline:
                        break
                    rest = now[:j] + now[j + 1 :]
                    for i in range(len(now)):
                        trial = rest[:i] + (k,) + rest[i:]
                        if trial not in seen:
                            seen[trial] = cost(trial)
                        if seen[trial] < score:
                            score, best = seen[trial], trial
                if now == best or perf_counter() >= deadline:
                    break
                now = best
    return sorted(seen, key=lambda k: (seen[k], k))[:12]

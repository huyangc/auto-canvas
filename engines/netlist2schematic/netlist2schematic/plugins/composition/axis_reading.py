"""V10 evaluation. Apply the same independent port relations to both drawings."""

from collections import Counter, defaultdict

from .arms import frame_contacts, links
from .passages import (
    feedback_pairs,
    fork_windows,
    interior_span,
    occupied,
    receivers,
    shared_feeds,
)
from .signal_order import frontage
from .topology import CONTROL

VERSION = "branch-projection-10"


def supply_alignment(levels):
    """Compare only repeatable rows. A displaced singleton gets no discount.

    Keep a separate reading of deviation from a single top rail. Two
    distinct supply tiers require at least two connections apiece and
    room for a complete active stack between them. The price for a
    separate band is smaller, but nonzero. Numbers use drawing units.
    """
    counts = Counter(levels)
    common = min(
        counts,
        key=lambda v: (-counts[v], sum(min(1.5, abs(s - v) / 95) for s in levels), v),
    )
    peaks = [h for h in counts if counts[h] > 1]
    separate = len(peaks) >= 2 and max(peaks) - min(peaks) >= 300
    for v in levels:
        distance = min(1.5, abs(v - common) / 95)
        yield distance, distance * (0.2 if separate and counts[v] > 1 else 1.0)


def reading(m, p, g):
    x = {}
    y = {}
    face = {}
    for i, n in enumerate(m.nodes):
        x[i], y[i] = p.pos_of(i)
        if i in m.gates:
            x[i] = p.pin_world(i, "D" if "D" in n else "C")[0]
            face[i] = int(p.pin_dir(i, "G" if "G" in n else "B") == "east")
    # These are penalties in fixed canvas units with explicit supports.
    # Neither placement-dependent scale nor the canvas viewBox is used.
    cost = Counter()
    obs = Counter()

    def add(key, err):
        obs[key] += 1
        cost[key] += float(err)

    # A local axis is evaluated at the drain/collector, including when
    # one of the transistors has been reflected about its symbol origin.
    for arm in g.arms:
        left, right = sorted(arm.members, key=x.__getitem__)
        pitch = abs(x[left] - x[right])
        add("tier", min(abs(y[left] - y[right]) / 100, 1.5))
        weight = arm.origin in ("cross", "fork")
        if weight:
            add(
                "inner",
                sum(
                    i not in (left, right)
                    and x[left] < x[i] < x[right]
                    and abs(y[i] - y[left]) < 42
                    and abs(y[i] - y[right]) < 42
                    for i in m.gates
                ),
            )
            add("distance", max(0, pitch - 165) / 100)
        if left in m.gates:
            if arm.origin == "cross" or (
                m.gates[left] == m.gates[right] and m.gates[left] not in m.rails
            ):
                add("face", 1 if pitch == 0 else 1 - face[left] + face[right])
            elif arm.origin == "fork" and m.gates[left] != m.gates[right]:
                add("face", 1 if pitch == 0 else face[left] + 1 - face[right])
    for h in g.joins:
        a, b = g.arms[h.top].members
        i, j = g.arms[h.bottom].members[:: (-1 if h.flipped else 1)]
        add("flip", int(h.junction != "common" and (x[a] - x[b]) * (x[i] - x[j]) < 0))
        if h.junction != "forked":
            add("spine", min(2, abs(x[a] + x[b] - x[i] - x[j]) / 200))
        else:
            offset = abs(x[a] + x[b] - x[i] - x[j]) / 2
            add("fan", min(2.0, offset / 150))
    for a, b, sign, role in links(m, g):
        u, v = g.arms[a].members
        j, k = g.arms[b].members[::sign]
        if role == 2 and not all(len(m.taps[m.gates[t]]) <= 3 for t in (u, v)):
            continue
        span = abs(x[u] + x[v] - x[j] - x[k]) / 2
        relayed = role == 1 and any(
            m.gates.get(i) == m.gates.get(t) and i in m.gates for i, t in ((u, j), (v, k))
        )
        if role == 0 or relayed or not any(i in m.gates for i in g.arms[b].members):
            add("bank", min(1.8, span / 150))
        elif role == 1:
            add("bank", min(0.84, span / 240))
        if relayed or role == 0:
            add("swap", int((x[u] - x[v]) * (x[j] - x[k]) < 0))
    spans_by_pair = dict(fork_windows(m, g))
    for i, j, kind in m.peers:
        if kind != "gate" or sum(p in CONTROL for k, p in m.taps[m.gates[i]]) != 2:
            continue
        bay = interior_span(x, y, i, j, spans_by_pair.get(frozenset((i, j))))
        add("mirror", max(0, abs(x[i] - x[j]) - 146 - bay) / 120)
    for a, e, k in g.centers:
        i, j = g.arms[a].members
        add("axis", min(1.5, abs(x[i] + x[j] - 2 * x[k]) / 200))
        add("tail_span", max(0, abs(y[k] - (y[i] + y[j]) / 2) - 137) / 100)
    spans = {}
    for arc in feedback_pairs(m):
        credit = occupied(m, p, x, y, arc)
        spans[arc[0]] = credit
        add("passage", int(not credit))
    for i, j, k in shared_feeds(m, g):
        add("axis", min(1.5, abs(x[i] + x[j] - 2 * x[k]) / 200))
        add("tail_span", max(0, abs(y[k] - (y[i] + y[j]) / 2) - 137) / 100)
    for i, j in receivers(m):
        add("receiver", min(1, abs(y[i] - y[j]) / 95))
    frontage(m, g, x, y, face, add)
    for i, j, n in frame_contacts(m):
        if i not in m.gates or j not in m.gates:
            if i in m.gates or j in m.gates:
                add("service", min(1.4, abs(x[i] - x[j]) / 115))
                add("unused", max(0, abs(y[i] - y[j]) - spans.get(n, 0) - 150) / 100)
        if i in m.gates and j in m.gates:
            add("series", min(1.5, abs(x[i] - x[j]) / 100))
            add("reverse", int(y[i] >= y[j]))
            add("unused", max(0, abs(y[i] - y[j]) - spans.get(n, 0) - 156) / 100)
    rail_levels = defaultdict(list)
    for i, link in m.vertical.items():
        if link[0] in m.rails:
            rail_levels[link[0]].append(y[i])
    for levels in rail_levels.values():
        if len(levels) > 1:
            for global_distance, regional in supply_alignment(levels):
                add("supply", global_distance)
                add("regional_supply", regional)
    # At a fork, one pole can legitimately align to either continuation.
    # Penalize loss of *all* straight continuations, not each side tap.
    through = defaultdict(set)
    for h in g.joins:
        if h.junction != "forked":
            continue
        a, b = g.arms[h.top].members
        i, j = g.arms[h.bottom].members[:: (-1 if h.flipped else 1)]
        if m.types[a] == m.types[i]:
            for k, left in ((a, i), (b, j)):
                if len(m.above[m.vertical[k][1]]) > 1:
                    through[left].add(k)
                else:
                    through[k].add(left)
    for i, targets in through.items():
        add("trunk", min(1.6, min(abs(x[k] - x[i]) for k in targets) / 118))
    for i, link in m.vertical.items():
        if i not in m.gates and set(link) & m.rails.keys():
            for pin, net in m.nodes[i].items():
                if net in m.rails:
                    continue
                dist = [
                    sum(abs(u - v) for u, v in zip(p.pin_world(i, pin), p.pin_world(h, z)))
                    for h, z in m.taps[net]
                    if h != i
                ]
                if dist:
                    add("drift", max(0, min(dist) - spans.get(net, 0) - 115) / 100)
    for i, gate in m.gates.items():
        if gate in m.rails or len(m.taps[gate]) != 1:
            continue
        sign = 2 * face[i] - 1
        add("choked", int(any(0 < sign * (x[k] - x[i]) < 110 and abs(y[k] - y[i]) < 50 for k in x)))
    charge = sum(v * WEIGHTS[k] for k, v in cost.items())
    return dict(
        version=VERSION,
        raw=dict(cost),
        support=dict(obs),
        penalty=round(charge, 3),
        uncertain=g.uncertain,
    )


WEIGHTS = dict(
    entrance=98,
    direction=284,
    control_axis=145,
    inlet=76,
    narrow=114,
    passage=88,
    receiver=180,
    command=128,
    bank=126,
    swap=120,
    mirror=64,
    tier=175,
    inner=160,
    distance=42,
    face=62,
    flip=255,
    spine=102,
    fan=72,
    supply=0,
    regional_supply=85,
    trunk=160,
    service=87,
    axis=196,
    tail_span=65,
    series=175,
    reverse=290,
    unused=48,
    drift=50,
    choked=42,
)

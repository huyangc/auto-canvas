"""Infer corresponding arms through non-supply ports. No positions or signal names."""

from collections import defaultdict
from dataclasses import dataclass
from itertools import combinations, product

from .topology import CONTROL


@dataclass(frozen=True)
class Arm:
    members: tuple
    origin: str

    def ends(self, m, k):
        return tuple(m.vertical[i][k] for i in self.members)


@dataclass(frozen=True)
class Join:
    top: int
    bottom: int
    flipped: bool
    junction: str  # 'through', 'forked' or 'common'


@dataclass
class Graph:
    arms: list
    joins: list
    centers: list
    uncertain: int


def local_key(m, pair):
    return tuple(sorted((m.types[k], m.keys[k]) for k in pair))


def roots(m):
    """Fork and reciprocal pairs are roots. Do not infer a pair from common power."""
    for a, b, kind in m.peers:
        if not {a, b} <= m.vertical.keys():
            continue
        if kind == "gate" and sum(p in CONTROL for i, p in m.taps[m.gates[a]]) != 2:
            continue
        yield (a, b), kind


def aligned_terms(m, pair, used):
    for end in (0, 1):
        ns = [m.vertical[i][end] for i in pair]
        if ns[0] == ns[1] or set(ns) & m.rails.keys():
            continue
        left, right = defaultdict(list), defaultdict(list)
        for n, terms in zip(ns, (left, right)):
            for k, p in m.taps[n]:
                if k in used or k not in m.vertical or p in CONTROL:
                    continue
                terms[m.types[k], m.vertical[k].index(n)].append(k)
        for key in sorted(left.keys() & right.keys()):
            a, b = left[key], right[key]
            if len(a) == len(b) == 1 and a != b:
                yield (a[0], b[0]), "arm" if a[0] in m.gates else "attachment"


def consumers(m, pair, used):
    """A signal node can control a second, reflected stage on either side."""
    for end in (0, 1):
        u, v = [m.vertical[k][end] for k in pair]
        if u == v or u in m.rails or v in m.rails:
            continue

        def loads(node):
            bucket = defaultdict(list)
            for i, p in m.taps[node]:
                if p not in CONTROL or i in used or i not in m.vertical:
                    continue
                d = m.nodes[i].get("D", m.nodes[i].get("C"))
                if d == node:
                    continue
                role = sum(pin in CONTROL for k, pin in m.taps[d])
                bucket[m.types[i], bool(role)].append(i)
            return bucket

        left, right = loads(u), loads(v)
        if sum(map(len, left.values())) == sum(map(len, right.values())) == 1:
            a, b = next(iter(left.values()))[0], next(iter(right.values()))[0]
            if m.types[a] == m.types[b]:
                yield (a, b), "receive"
        else:
            for key in sorted(left.keys() & right.keys()):
                if len(left[key]) == len(right[key]) == 1:
                    yield (left[key][0], right[key][0]), "receive"


def correspondence(m):
    """Give priority to reciprocal and tail pairs, then extend both legs.

    Only the highest-priority unambiguous tier owns each device. Matched
    collectors, loads and second-stage control inputs retain separate roles.
    Every wave considers all competing parents before assigning a member.
    """
    arms, seen, ambiguous = [], set(), set()

    def apply(candidates):
        grouped = defaultdict(set)
        options = {}
        for pair, mark in candidates:
            if seen.intersection(pair):
                continue
            if mark == "gate" and any(i in reserved for i in pair):
                continue
            ordered = tuple(sorted(pair, key=m.keys.__getitem__))
            for i in pair:
                grouped[i].add(frozenset(pair))
            options.setdefault(frozenset(pair), (ordered, mark))
        for pair, origin in sorted(options.values(), key=lambda e: local_key(m, e[0])):
            if any(len(grouped[i]) != 1 for i in pair):
                ambiguous.update(pair)
            else:
                arms.append(Arm(pair, origin))
                seen.update(pair)

    reserved = set()
    roots_here = list(roots(m))
    for kinds in (("fork", "cross"), ("gate",)):
        for arm in arms:
            for end in (0, 1):
                u, v = arm.ends(m, end)
                if u != v or u in m.rails:
                    continue
                extra = [i for i, p in m.taps[u] if p not in CONTROL and i not in arm.members]
                if len(extra) == 1:
                    reserved.add(extra[0])
        start = len(arms)
        apply((z, k) for z, k in roots_here if k in kinds)
        while len(arms) > start:
            pending = arms[start:]
            start = len(arms)
            apply(item for arm in pending for item in aligned_terms(m, arm.members, seen))
        for _ in range(len(m.gates)):
            start = len(arms)
            apply(item for arm in arms for item in consumers(m, arm.members, seen))
            if start == len(arms):
                break
            while len(arms) > start:
                pending = arms[start:]
                start = len(arms)
                apply(item for arm in pending for item in aligned_terms(m, arm.members, seen))
    joins = []
    centers = []
    for a, arm in enumerate(arms):
        for end in (0, 1):
            u, v = arm.ends(m, end)
            if u != v or u in m.rails:
                continue
            extra = [i for i, p in m.taps[u] if p not in CONTROL and i not in arm.members]
            if (
                len(extra) == 1
                and extra[0] in m.vertical
                and extra[0] not in seen
                and m.vertical[extra[0]][1 - end] == u
            ):
                centers.append((a, end, extra[0]))
        u, v = arm.ends(m, 1)
        if u in m.rails or v in m.rails:
            continue
        for b, second in enumerate(arms):
            if b == a:
                continue
            x, y = second.ends(m, 0)
            if {u, v} != {x, y}:
                continue
            junction = (
                "through"
                if all(len(m.above[n]) == len(m.below[n]) == 1 for n in (u, v))
                else "forked"
            )
            if u == v:
                if len(m.above[u]) != 2 or len(m.below[u]) != 2:
                    continue
                junction = "common"
            joins.append(Join(a, b, x != u, junction))
    return reinforce(m, Graph(arms, joins, centers, len(ambiguous - seen)))


def reinforce(m, g):
    """A divider may inject another conduction leg at a matched tap.
    A common gate at *corresponding* taps can disambiguate an extension;
    one common gate without the two tap roles cannot.
    """
    used = {i for e in g.arms for i in e.members} | {k for _, _, k in g.centers}
    arms = list(g.arms)
    joins = list(g.joins)
    while True:
        pending = {}
        claims = defaultdict(set)
        for j, a in enumerate(arms):
            for end in (0, 1):
                u, v = a.ends(m, end)
                if u == v or u in m.rails or v in m.rails:
                    continue
                pool = m.below if end else m.above
                left, right = (
                    [k for k in pool[n] if k in m.gates and k not in used] for n in (u, v)
                )
                if not left or not right:
                    continue
                opts = [
                    (i, k)
                    for i, k in product(left, right)
                    if m.types[i] == m.types[k]
                    and (
                        (m.gates[i] == m.gates[k] and m.gates[i] not in m.rails)
                        or (len(left) == len(right) == 1 and (m.types[a.members[0]] == m.types[i]))
                    )
                ]
                if len(opts) != 1:
                    continue
                pair = opts[0]
                key = frozenset(pair)
                for i in pair:
                    claims[i].add(key)
                pending.setdefault(key, []).append((pair, j, end))
        extra = False
        for key, cuts in sorted(pending.items(), key=lambda it: local_key(m, it[0])):
            if any(len(claims[k]) > 1 for k in key):
                continue
            pair = cuts[0][0]
            ix = len(arms)
            arms.append(Arm(pair, "arm"))
            for cells, j, end in cuts:
                nodes = arms[j].ends(m, end)
                direct = all(len(m.above[n]) == len(m.below[n]) == 1 for n in nodes)
                joins.append(
                    Join(
                        j if end else ix,
                        ix if end else j,
                        pair != cells,
                        "through" if direct else "forked",
                    )
                )
            extra = True
            used.update(pair)
        if not extra:
            return Graph(arms, joins, g.centers, g.uncertain)


def frame_contacts(m):
    """Direct series contacts include an embedded rail device and exclude side gaps."""
    for u in m.depth:
        if u in m.rails:
            continue
        a, b = m.above[u], m.below[u]
        if len(a) == len(b) == 1:
            yield a[0], b[0], u


def links(m, g):
    """Bilateral cross-stage port evidence. Exclude shared bias and rail nets."""
    for (a, p), (b, q) in combinations(enumerate(g.arms), 2):
        points = []
        for k, other in ((0, 0), (0, 1), (1, 0), (1, 1), (2, 0), (2, 1), (0, 2), (1, 2), (2, 2)):
            if (k == 2 and p.members[0] not in m.gates) or (
                other == 2 and q.members[0] not in m.gates
            ):
                continue
            t = tuple(m.gates[i] for i in p.members) if k == 2 else p.ends(m, k)
            u = tuple(m.gates[i] for i in q.members) if other == 2 else q.ends(m, other)
            if t[0] == t[1] or set(t) != set(u) or set(t) & m.rails.keys():
                continue
            # Orient by conduction before using paired control wires or gate coupling.
            points.append((int(k == 2) + int(other == 2), 1 if t == u else -1))
        if not points:
            continue
        c = min(points)[0]
        signs = {d for kind, d in points if kind == c}
        if len(signs) == 1:
            yield a, b, signs.pop(), c

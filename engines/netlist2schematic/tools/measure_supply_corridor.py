"""Measure signal returns in a verified native bridge winner.

Run with one or more flow-winner.json exports. This is a geometric diagnostic,
not a replacement for electrical, pin, visibility or editor transaction checks.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
from math import isfinite
from pathlib import Path


def _returns(lines, sign, edge):
    """Clip one signal to an open half-plane and follow connected pieces.

    Two different boundary x coordinates must reach the same exterior piece.
    In particular, neither a long port stub nor two separate stubs qualify.
    Split T joints, same-net crossings and overlaps before measuring length.
    """
    edges = []
    contacts = set()
    for (x, y), (z, w) in lines:
        if x != z and y != w:
            raise ValueError('The signal trace must be orthogonal')
        a, b = sign * (y - edge), sign * (w - edge)
        if max(a, b) <= 0:
            continue
        u, v = (x, max(a, 0)), (z, max(b, 0))
        edges.append(tuple(sorted((u, v))))
        contacts.update(p for p in (u, v) if p[1] == 0)
    if len(contacts) < 2:
        return []

    points = {p for line in edges for p in line}
    for (x, a), (z, b) in edges:
        if x != z:
            continue
        for (left, y), (right, w) in edges:
            if y == w and left <= x <= right and a <= y <= b:
                points.add((x, y))
    adjacency = defaultdict(set)
    for start, end in edges:
        axis = int(start[0] != end[0])
        ordered = sorted(p for p in points if p[axis] == start[axis] and start <= p <= end)
        for u, v in zip(ordered, ordered[1:]):
            adjacency[u].add(v)
            adjacency[v].add(u)

    excursions = []
    while contacts:
        root = min(contacts)
        seen, stack = {root}, [root]
        while stack:
            for other in adjacency[stack.pop()]:
                if other not in seen:
                    seen.add(other)
                    stack.append(other)
        contacts -= seen
        exits = [x for x, y in seen if y == 0]
        if len(exits) >= 2:
            length = sum(abs(p[0] - q[0]) + abs(p[1] - q[1])
                         for p in seen for q in adjacency[p] if p < q)
            excursions.append(dict(x1=min(exits), x2=max(exits), width=max(exits)-min(exits),
                                   length=length, depth=max(y for _, y in seen)))
    return excursions


def _side(item):
    if item['symbol'] == 'vdd-port':
        return -1
    if item['symbol'] == 'vee-port' or item['net'].casefold().rstrip('!') == 'vss':
        return 1
    if item['symbol'] == 'ground':
        return 2
    raise ValueError('Unknown supply symbol')


def measure(winner, stub=24):
    """The 24-unit reference is frozen at the baseline native STUB_LEN."""
    if not winner['validation']['valid'] or not isfinite(stub) or stub < 0:
        raise ValueError('Expected a verified export and a finite nonnegative reference')
    roles, taps, symbols, caps = {}, defaultdict(list), Counter(), defaultdict(list)
    for item in winner['power']:
        net = item['net']
        side = _side(item)
        if roles.setdefault(net, side) != side:
            raise ValueError('Supply role changed on a single net')
        symbols[net] += 1
        # Both VEE and named VSS use the editor's downward cap, 20 units
        # below its contact. An independent VSS carries the engine ground
        # origin (10 units below contact), a merged VSS already the cap's.
        caps[side].append(item['anchor'][1] + 20 if side == 1 else item['origin'][1])
    reference = defaultdict(list)
    for component in winner['components']:
        for pin in component['pins']:
            net = pin['net']
            if net in roles:
                side = roles[net]
                reference[side].append(pin['at'][1] + (-stub if side == -1 else stub))
                taps[net].append(pin['at'])

    def trace(boundaries):
        result = []
        for sign in (-1, 1):
            key = 2 if sign == 1 and 1 not in boundaries else sign
            if key not in boundaries:
                continue
            edge = sign * max(sign*y for y in boundaries[key])
            for net, lines in winner['routes'].items():
                if net not in roles:
                    result.extend(dict(**p, net=net, side=sign, ref=edge)
                                  for p in _returns(lines, sign, edge))
        return result

    return dict(reference_stub=stub, signal_returns=trace(reference),
                symbol_returns=trace(caps),
                supplies=[dict(net=net, taps=len(taps[net]), markers=symbols[net],
                               same_height=len({p[1] for p in taps[net]}) == 1)
                          for net in sorted(symbols)])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('winners', type=Path, nargs='+')
    args = parser.parse_args()
    for file in args.winners:
        print(json.dumps(dict(file=str(file), **measure(json.loads(file.read_bytes())))))

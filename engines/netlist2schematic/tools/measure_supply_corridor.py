"""Measure signal returns in a verified native bridge winner.

Run with one or more flow-winner.json exports. For a web job, include its
native-plan.json and private/adapter-profile.json in their original folders.
Without these, symbol positions are nominal and cannot resolve split ground.
This diagnostic is independent of electrical and editor transaction checks.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
from math import isfinite
from pathlib import Path


def _extent(points, adjacency):
    length = sum(abs(p[0] - q[0]) + abs(p[1] - q[1])
                 for p in points for q in adjacency[p] if p < q and q in points)
    return length, max(y for _, y in points)


def _through_tree(points, adjacency):
    """Remove one-way exterior branches while preserving every contact."""
    degree = {p: len(adjacency[p]) for p in points}
    leaves = [p for p, count in degree.items() if p[1] and count == 1]
    while leaves:
        p = leaves.pop()
        del degree[p]
        for q in adjacency[p]:
            if q in degree:
                degree[q] -= 1
                if q[1] and degree[q] == 1:
                    leaves.append(q)
    return _extent(degree, adjacency)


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
            # Keep the original exterior-component measure comparable. Also
            # report the tree connecting the exits alone, excluding port spurs.
            length, depth = _extent(seen, adjacency)
            through, reach = _through_tree(seen, adjacency)
            excursions.append(dict(x1=min(exits), x2=max(exits), width=max(exits)-min(exits),
                                   length=length, depth=depth,
                                   through_length=through, through_depth=reach))
    return excursions


def _side(item):
    if item['symbol'] == 'vdd-port':
        return -1
    if item['symbol'] == 'vee-port' or item['net'].casefold().rstrip('!') == 'vss':
        return 1
    if item['symbol'] == 'ground':
        return 2
    raise ValueError('Unknown supply symbol')


# For old records without a symbol profile, use the shipped library's outer
# ground bar 11.046512 units below its origin (21.046512 below the contact).
GROUND_BAR_Y = 11.046512


def _library_offsets(profile):
    """Outermost horizontal bar centre relative to a library symbol's contact."""
    offsets = {'positive-cap': -20, 'negative-cap': 20, 'ground': 10 + GROUND_BAR_Y}
    for symbol_id in ('ground', 'vdd-port'):
        symbol = profile.get('definitions', {}).get(symbol_id, {}).get('symbol')
        if not symbol:
            continue  # Old exports only included marker styles.
        levels = []
        for shape in symbol['primitives']:
            if shape['kind'] == 'line' and shape['from']['y'] == shape['to']['y']:
                levels.append(shape['from']['y'])
            if shape['kind'] == 'polygon':
                ys = [p['y'] for p in shape['points']]
                levels.append((min(ys) + max(ys)) / 2)
        if not levels:
            raise ValueError('Library supply symbol has no horizontal bar')
        pin_y = symbol['pins'][0]['at']['y']
        if symbol_id == 'ground':
            offsets['ground'] = max(levels) - pin_y
        else:
            offsets['positive-cap'] = min(levels) - pin_y
            offsets['negative-cap'] = -offsets['positive-cap']
    return offsets


def _native_styles(winner, plan, profile):
    """Use the resolved editor artwork, including redrawn formal power ports."""
    styles, counts, bars = {}, Counter(), {}
    objects = {edit['object']['id']: edit['object'] for edit in plan.get('edits', [])
               if edit['kind'] == 'upsert_drafting_object'}
    markers = plan['powerMarkers'] + plan.get('powerPresentation', {}).get('glyphs', [])
    for marker in markers:
        style = marker['style']
        if style not in ('positive-cap', 'negative-cap', 'ground'):
            continue
        net = profile['net_names'][marker['netId']]
        if styles.setdefault(net, style) != style:
            raise ValueError('Ambiguous native symbol styles for one supply')
        counts[net] += 1
        if marker.get('strokes'):
            # Glyphs are anchored to terminals or junctions. The export stores
            # absolute points even when those owners have nonzero local offsets.
            strokes = [objects[stroke['objectId']] for stroke in marker['strokes']]
            anchor = strokes[0]['anchor']['fallbackPosition']
            segments = [(s['from']['fallbackPosition'], s['to']['fallbackPosition']) for s in strokes]
            ys = [a['y'] for a, b in segments if a['y'] == b['y'] and a['x'] != b['x']]
            if not ys:
                raise ValueError('Native supply glyph has no horizontal stroke')
            key = net, anchor['x'], anchor['y']
            if key in bars:
                raise ValueError('Duplicate native supply glyph')
            bars[key] = min(ys) if style == 'positive-cap' else max(ys)
    if counts != Counter(p['net'] for p in winner['power']):
        raise ValueError('Native marker counts disagree with the selected winner')
    return styles, bars


def measure(winner, stub=24, *, plan=None, profile=None):
    """The 24-unit reference is frozen at the baseline native STUB_LEN."""
    if not winner['validation']['valid'] or not isfinite(stub) or stub < 0:
        raise ValueError('Expected a verified export and a finite nonnegative reference')
    if (plan is None) != (profile is None):
        raise ValueError('Reading resolved supply markers needs both plan and profile')
    styles, bars = _native_styles(winner, plan, profile) if plan is not None else ({}, {})
    offsets = _library_offsets(profile) if styles else {}
    roles, taps, symbols, caps = {}, defaultdict(list), Counter(), defaultdict(list)
    for item in winner['power']:
        net = item['net']
        side = _side(item)
        if roles.setdefault(net, side) != side:
            raise ValueError('Supply role changed on a single net')
        symbols[net] += 1
        # Direct library symbols keep their regular offsets. Redrawn glyphs
        # can be shortened individually to clear signal wires.
        if styles:
            role = {'positive-cap': -1, 'negative-cap': 1, 'ground': 2}[styles[net]]
            x, y = item['anchor']
            caps[role].append(bars.pop((net, x, y), y + offsets[styles[net]]))
        elif side == 1:
            caps[side].append(item['anchor'][1] + 20)
        else:
            caps[side].append(item['origin'][1] + (GROUND_BAR_Y if side == 2 else 0))
    if bars:
        raise ValueError('Native supply glyph does not match the selected winner')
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
                symbol_basis='native-plan' if plan is not None else 'nominal',
                symbol_returns=trace(caps),
                supplies=[dict(net=net, taps=len(taps[net]), markers=symbols[net],
                               same_height=len({p[1] for p in taps[net]}) == 1)
                          for net in sorted(symbols)])


def measure_file(file):
    file = Path(file)
    winner = json.loads(file.read_bytes())
    if file.parent.name == 'engine-result':
        plan = file.parent.parent/'native-plan.json'
        profile = file.parent.parent/'private'/'adapter-profile.json'
        if plan.is_file() and profile.is_file():
            return measure(winner, plan=json.loads(plan.read_bytes()),
                           profile=json.loads(profile.read_bytes()))
    return measure(winner)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('winners', type=Path, nargs='+')
    args = parser.parse_args()
    for file in args.winners:
        print(json.dumps(dict(file=str(file), **measure_file(file))))

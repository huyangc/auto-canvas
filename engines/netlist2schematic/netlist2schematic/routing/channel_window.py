"""Allocate a transverse signal lane between two rigid sets of symbols.

The generator may see only a narrow slit between two device rows. A lead
has to approach the slit too. Test a bounded, integral number of additional
pitches and solve the entire board from its ports for each distinct pose.
"""
from copy import copy, deepcopy
from itertools import pairwise
from math import ceil, inf

from netlist2schematic.plugins.composition.signal_slot import Request, _envelopes
from netlist2schematic.routing.routing_rules import check_deadline


def _projections(rows, scene, pins, deadline):
    """Order possible channels by access distance and required opening."""
    d = scene.options.cross_clearance
    xs, ys = zip(*(p.escape for p in pins))
    left, right = min(xs), max(xs)
    if right - left < 5 * d:
        return []
    boxes = [(rows[i], top, bottom) for i, a, b, top, bottom in _envelopes(scene)
             if a <= right and left <= b]
    found = []
    for a, b in pairwise(sorted(set(rows))):
        check_deadline(deadline, 'channel_cut')
        if b - a < 3 * d:
            continue
        top = max((bottom for y, _, bottom in boxes if y <= a), default=-inf)
        bottom = min((top for y, top, _ in boxes if y >= b), default=inf)
        if not -4 * d <= bottom - top < 2 * d:
            continue
        cut = (a + b) / 2
        distance = max(0, min(ys) - cut, cut - max(ys))
        if distance <= 8 * d:
            found.append((distance + max(0, top - bottom), cut, top, bottom))
    return sorted(found)


def _can_span(guides, motion, scene, net, shifts, cut, gap):
    """Only external vertical leads may straddle the new channel.

    A pin escape or a local module link intersecting the cut is rigid.
    For a complete external guide, translating y levels keeps all branch
    identities, direction and incidence unchanged. Revalidate on the
    resulting scene before using any such guide to seed the solver.
    """
    def rigid(segment, delta):
        return all((gap if y > cut else 0) == delta for _, y in segment)

    if not any(guide['routes'].get(net) for guide in guides.values()):
        return False
    for p in scene.pins[net]:
        if not rigid(p.stub, shifts[p.component]):
            return False
    for key, guide in guides.items():
        if any(not rigid(segment, motion[key])
               for segment in guide['internal_routes'].get(net, ())):
            return False
    return True


def _lift_guides(guides, sides, motion, seeds, cut, gap):
    # Internal paths move rigidly, even when an escape extends across
    # the split. External hints between moving parts are only estimates.
    # Only an indivisible, fully constrained net retains its external leads.
    def level(point):
        return point[0], point[1] + (gap if point[1] > cut else 0)

    shifted = deepcopy(guides)
    for key, guide in shifted.items():
        dy = motion[key]

        def lift(p):
            return p[0], p[1] + dy

        def lift_lines(lines):
            return [(lift(a), lift(b)) for a, b in lines]

        guide['ports'] = [lift(p) for p in guide['ports']]
        internal = {n: lift_lines(lines) for n, lines in guide['internal_routes'].items()}
        guide['internal_routes'] = internal
        for name, segments in guide['routes'].items():
            if len(sides.get(name, ())) <= 1:
                guide['routes'][name] = lift_lines(segments)
            elif name in seeds:
                guide['routes'][name] = [(level(a), level(b)) for a, b in segments]
            else:
                guide['routes'][name] = internal.get(name, [])
    return shifted


def _translate(pl, index, scene, seeds, groups, cut, gap):
    """Respect real positions, including passive offsets from bookkeeping cells."""
    if not getattr(pl, 'row_y', None) or any(c.get('fixed') for c in pl.comps):
        return None
    shifts = [gap if pl.pos_of(i)[1] > cut else 0 for i in range(len(pl.comps))]
    guides = getattr(pl, 'passive_module_guides', {})
    offsets = getattr(pl, 'passive_local_offsets', None)
    if (offsets or guides) and not groups:
        return None
    motion = {}
    for group in groups:
        if any(name not in index for name in group['members']):
            return None
        delta = {shifts[index[name]] for name in group['members']}
        if len(delta) != 1:
            return None
        motion[group['id']] = delta.pop()
    if any(key not in motion or not {'ports', 'routes', 'internal_routes'} <= guide.keys()
           for key, guide in guides.items()):
        return None
    sides = {n: {shifts[p.component] for p in pins} for n, pins in scene.pins.items()}
    for net in seeds:
        if len(sides[net]) > 1 and not _can_span(guides, motion, scene, net, shifts, cut, gap):
            return None

    pose = copy(pl)
    pose.row_y = [v + gap if v > cut else v for v in pl.row_y]
    if offsets:
        pose.passive_local_offsets = [list(pair) for pair in offsets]
        for i, delta in enumerate(shifts):
            pose.passive_local_offsets[i][1] += pl.pos_of(i)[1] + delta - pose.pos_of(i)[1]
    if guides:
        pose.passive_module_guides = _lift_guides(guides, sides, motion, seeds, cut, gap)
    # Some placement classes derive real positions from axes plus local
    # offsets. Accept only the exact translation used to lift the anchors.
    for i, delta in enumerate(shifts):
        x, y = pl.pos_of(i)
        if tuple(pose.pos_of(i)) != (x, y + delta):
            return None
    return pose


def _overlapping(scene, net, spans, seeds, clearance):
    """Two returns on the same side with a common horizontal projection."""
    xs = [p.escape[0] for p in scene.pins[net]]
    start, end = min(xs), max(xs)
    for (other, side), reach in spans.items():
        # A short tap next to a board-spanning signal is not a second
        # full track. Reserve two pitches first only for comparable loads.
        primary = spans.get((net, side), 0)
        if (other == net or other in seeds or primary < 6 * clearance
                or reach < max(6 * clearance, primary / 2)):
            continue
        peer = [p.escape[0] for p in scene.pins[other]]
        if min(end, max(peer)) - max(start, min(peer)) >= 4 * clearance:
            return True
    return False


def windows(pl, index, scene, spans, seeds, groups, deadline, *, wide_first=False):
    """Use the largest transverse demand to choose at most two nearby seams."""
    if not getattr(pl, 'row_y', None) or any(c.get('fixed') for c in pl.comps):
        return
    d = scene.options.cross_clearance
    g = scene.options.grid_step
    pitch = max(d, scene.options.center_spacing)
    eligible = [(v, n) for (n, side), v in spans.items() if n not in seeds and v >= 6 * d]
    if not eligible:
        return
    _, net = min(eligible, key=lambda e: (-e[0], sorted(p.escape for p in scene.pins[e[1]])))
    rows = [pl.pos_of(i)[1] for i in range(len(pl.comps))]
    cuts = _projections(rows, scene, scene.pins[net], deadline)[:2]
    shared = _overlapping(scene, net, spans, seeds, d)
    priority = shared or wide_first
    for wider in (priority, not priority):
        for cost, cut, top, bottom in cuts[:1 if wider else 2]:
            check_deadline(deadline, 'channel_window')
            slack = 2 * pitch if wider else (pitch if top <= bottom else 0)
            y = ceil((top + slack / 2) / g) * g
            gap = ceil((max(top + slack, y) - bottom) / g) * g
            if not 0 < gap <= 5 * d:
                continue
            pose = _translate(pl, index, scene, seeds, groups, cut, gap)
            if pose is not None:
                yield pose, Request(net, cut, gap, y, -cost, shared), wider

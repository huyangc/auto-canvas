"""Free one internal alignment for a long run between outward pin exits.

At this stage the column composer has real terminal geometry but no fixed
coordinates. Estimate channel demand from device intervals alone. Each cut
translates two intact sets of rows, never individual pins or a drawn wire.
"""
from copy import copy
from dataclasses import dataclass
from math import ceil, isfinite

from netlist2schematic.routing.routing_rules import check_deadline


def _envelopes(scene):
    """The limiting extent of a device toward a proposed horizontal track."""
    d = scene.options.cross_clearance
    g = scene.options.grid_step
    for i, (left, top, right, bottom) in scene.body_rects:
        yield i, left, right, top - g, bottom + g
    for pins in scene.pins.values():
        for p in pins:
            (x, y), (u, v) = p.stub
            yield p.component, min(x, u) - d, max(x, u) + d, min(y, v) - d, max(y, v) + d
    for i, (_, (left, top, right, bottom)) in zip(scene.marker_components, scene.marker_rects):
        yield i, left, right, top - d, bottom + d


def separated(pl, cut, gap):
    if not gap:
        return pl
    proposal = copy(pl)
    proposal.row_y = [y if y <= cut else y + gap for y in pl.row_y]
    return proposal


def slots(pl, scene, region, deadline):
    if (not getattr(pl, 'row_y', None) or any(c.get('fixed') for c in pl.comps)
            or getattr(pl, 'passive_module_guides', None)
            or getattr(pl, 'passive_local_offsets', None)):
        return
    rows = [pl.pos_of(i)[1] for i in range(len(pl.comps))]
    g = scene.options.grid_step
    d = scene.options.cross_clearance
    envelopes = tuple(_envelopes(scene))
    best = None
    for pins in scene.pins.values():
        lanes = {}
        for p in pins:
            x, y = p.escape
            side = p.direction[1]
            if not side or not region.upper < y < region.lower:
                continue
            # Include only real aligned terminals on a common display row.
            key = side, y, rows[p.component]
            lanes.setdefault(key, []).append((x, p.component))
        for (side, y, row), members in lanes.items():
            check_deadline(deadline, 'channel_demand')
            left, a = min(members)
            right, b = max(members)
            span = right - left
            edge = region.upper if side < 0 else region.lower
            if (span < 8 * d or a == b or not isfinite(edge)
                    or abs(y - edge) > 9 * d):
                continue
            # An actual obstruction in the landing strip, with room for
            # the new lane on this side of all stationary devices.
            needed = 0
            for i, l, r, t, u in envelopes:
                if i in (a, b) or r < left or right < l:
                    continue
                if side * (rows[i] - row) > 0:
                    needed = max(needed, y - t if side > 0 else u - y)
                elif t < y < u:
                    break
            else:
                gap = ceil(needed / g) * g
                if 0 < gap <= min(5 * d, span / 5):
                    cut = row if side > 0 else max(v for v in rows if v < row)
                    item = (span - 2 * gap - abs(y - edge), -gap, cut, span)
                    if best is None or item > best:
                        best = item
    if best:
        _, neg, cut, span = best
        yield separated(pl, cut, -neg), -neg
        # A strip just wide enough for empty space may require a step
        # around the first junction. Also reserve one crossing pitch for
        # the perpendicular approach, within the same expansion limit.
        pitch = ceil(max(scene.options.center_spacing, d) / g) * g
        wider = pitch - neg
        if wider <= min(5 * d, span / 5):
            yield separated(pl, cut, wider), wider


@dataclass(frozen=True)
class Request:
    """A common access lane on the inner side of aligned lateral exits."""
    net: str
    cut: float
    gap: float
    y: float
    priority: float
    shared: bool = False


def demand(pl, scene, region, seeds, allow_space, deadline):
    """Project whole symbols, exits and supplies onto a horizontal cut.

    A lane can serve the complete bundle of a multi-terminal net. Endpoints
    on different rows still participate in the same ordinary tree search.
    """
    if not getattr(pl, 'row_y', None):
        return []
    rows = [pl.pos_of(i)[1] for i in range(len(pl.comps))]
    d = scene.options.cross_clearance
    g = scene.options.grid_step
    boxes = tuple(_envelopes(scene))
    offers = []
    for net, pins in scene.pins.items():
        check_deadline(deadline, 'internal_tracks')
        if net in seeds:
            continue
        groups = {}
        for p in pins:
            if p.direction[0]:
                groups.setdefault((p.escape[1], rows[p.component]), []).append(p.escape[0])
        for (y, row), xx in groups.items():
            a, b = min(xx), max(xx)
            width = b - a
            if width < 7 * d or min(abs(region.lower - y), abs(region.upper - y)) > 10 * d:
                continue
            if not any(x < b and a < u and v <= y <= q for _, (x, v, u, q) in scene.body_rects):
                continue
            down = y - region.upper <= region.lower - y
            cut = row if down else max((z for z in rows if z < row), default=None)
            if cut is None:
                continue
            top, bottom = -float('inf'), float('inf')
            for i, l, r, t, u in boxes:
                if r < a or l > b:
                    continue
                if rows[i] <= cut:
                    top = max(top, u)
                else:
                    bottom = min(bottom, t)
            if not isfinite(top - bottom):
                continue
            top, bottom = ceil(top / g) * g, -ceil(-bottom / g) * g
            distance = abs((top if down else bottom) - y)
            gap = max(0, ceil((top - bottom) / g) * g)
            if (distance > 10 * d or gap > min(5 * d, width / 5)
                    or (gap and not allow_space)):
                continue
            offers.append(Request(net, cut, gap, top if down else bottom + gap,
                                  width - 2 * gap - distance))
            # Several blocked columns may need a parallel approach. Offer
            # another pitch for the pair of orthogonal approaches when free.
            if allow_space and not gap and bottom - top < d and width > 16 * d:
                load = 0
                for other, peers in scene.pins.items():
                    if net == other or len(peers) < 2:
                        continue
                    sides = {rows[p.component] <= cut for p in peers if a <= p.escape[0] <= b}
                    if len(sides) > 1:
                        load += 1
                    if load == 3:
                        break
                pitch = ceil(max(2, load) * d / g) * g
                if pitch <= min(5 * d, width / 5):
                    offers.append(Request(net, cut, pitch, top if down else bottom + pitch,
                                          width - 2 * pitch - distance, shared=load > 1))
    def order(req):
        points = sorted(pin.point for pin in scene.pins[req.net])
        return -req.priority, req.gap, req.y, req.cut, points

    return sorted(offers, key=order)[:3]

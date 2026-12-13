"""Share the straight part of a bridge approach with an adjacent rail load."""
from dataclasses import dataclass

from ...routing.routing_rules import EPS, merge_runs
from .placement import (ACTIVE, VECTORS, _geometry, _point_exit, _translated, snap)


@dataclass(frozen=True)
class Tap:
    net: str
    end: int
    host: tuple
    exit: tuple
    direction: tuple
    point: tuple

    def shared(self, segments, deadline=None):
        """Length of the actual continuous run shared after the host's escape."""
        axis = int(bool(self.direction[1]))
        start = self.exit[axis]
        sign = self.direction[axis]
        limit = abs(self.point[axis] - start)
        for a, b in merge_runs(segments, deadline=deadline):
            if a[1-axis] != b[1-axis] or a[1-axis] != self.exit[1-axis]:
                continue
            if a[axis] <= start <= b[axis]:
                far = b[axis] if sign > 0 else a[axis]
                return min(limit, (far - start) * sign)
        return 0.

    def estimate(self, frame, group, key, metrics, deadline=None):
        # The incumbent can turn away after sharing part of the bridge. Count
        # that run on both sides of the comparison, even for an off-axis port.
        guide = frame.passive_module_guides[group['id']]
        port = guide['ports'][self.end]
        shared = self.shared(guide['routes'].get(self.net, ()), deadline)
        axis = int(bool(self.direction[1]))
        # A return leg can shorten the terminal span without shortening the
        # guide. Only discount the portion also billed in the host span.
        forward = (port[axis] - self.exit[axis]) * self.direction[axis]
        span = min(shared, max(0., forward))
        cost = metrics['estimated_cost'] - shared - span
        gap = sum(abs(x - y) for x, y in zip(self.point, port))
        return ((*key[:-1], cost, gap),
                dict(metrics, shared_approach=shared, shared_span=span, tap_error=gap,
                     standalone_cost=metrics['estimated_cost'], estimated_cost=cost))

    def trial(self, par, frame, comps, index, group, options, deadline):
        vector = self.direction if self.end == 0 else tuple(-n for n in self.direction)
        geo = _geometry(par, frame, comps, index, group, vector, options, deadline=deadline)
        delta = tuple(a - b for a, b in zip(self.point, geo[6]['ports'][self.end]))
        if any(abs(snap(x, options.grid_step) - x) > EPS for x in delta):
            return
        trial = _translated(frame, geo, delta, options.grid_step)
        guide = trial.passive_module_guides[group['id']]
        guide['routes'].setdefault(self.net, []).extend(
            [(self.host, self.exit), (self.exit, self.point)])
        yield trial


def find_tap(par, frame, comps, index, group, plan, options, deadline=None):
    """Project a single incident bridge port onto an existing host exit ray."""
    if (group['role'] != 'rail_attachment' or len(group['members']) != 1
            or group.get('source_node_anchor') or group.get('slot_ports')):
        return None
    live = [n for n in group['ends'] if group['anchors'][n]]
    if len(live) != 1 or len(group['anchors'][live[0]]) != 1:
        return None
    net, = live
    end = group['ends'].index(net)
    marker = par.power_marker_sym(group['ends'][1-end])
    if not marker:
        return None
    anchor, = group['anchors'][net]
    i = index[anchor[0]]
    if comps[i]['symbol'] not in ACTIVE:
        return None
    bridges = [b for b in plan['groups'] if b['role'] == 'bridge' and net in b['ends']]
    if len(bridges) != 1:
        return None
    bridge, = bridges
    if (any(len(bridge['anchors'][n]) != 1 for n in bridge['ends'])
            or tuple(bridge['anchors'][net][0]) != tuple(anchor)):
        return None
    guide = frame.passive_module_guides.get(bridge['id'])
    if not guide or not guide.get('ports'):
        return None
    direction = VECTORS[frame.pin_dir(i, anchor[1])]
    down = marker in ('ground', 'vee-port')
    if direction[1] and (direction[1] > 0) != down:
        return None
    axis = int(bool(direction[1]))
    origin = _point_exit(par, frame, index, anchor, options)
    point = list(origin)
    point[axis] = guide['ports'][bridge['ends'].index(net)][axis]
    if (point[axis] - origin[axis]) * direction[axis] <= EPS:
        return None
    # A projected coordinate alone does not prove that this is the same wire.
    lo, hi = sorted((point[axis], origin[axis]))
    for a, b in merge_runs(guide['routes'].get(net, ()), deadline=deadline):
        if (a[1-axis] == b[1-axis] == origin[1-axis]
                and min(a[axis], b[axis]) <= lo and max(a[axis], b[axis]) >= hi):
            return Tap(net, end, frame.pin_world(i, anchor[1]), origin, direction, tuple(point))
    return None

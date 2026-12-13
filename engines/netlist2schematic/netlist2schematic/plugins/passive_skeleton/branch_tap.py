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

    def shared(self, port):
        """Usable common prefix before either module's own terminal stub."""
        axis = int(bool(self.direction[1]))
        if abs(port[1-axis] - self.point[1-axis]) > EPS:
            return 0.
        distance = (port[axis] - self.exit[axis]) * self.direction[axis]
        return max(0., min(distance, abs(self.point[axis] - self.exit[axis])))

    def estimate(self, frame, group, key, metrics):
        # _score bills both the guide and the increment to the host span.
        # A coincident prefix of a unique-host approach extends neither.
        port = frame.passive_module_guides[group['id']]['ports'][self.end]
        shared = self.shared(port)
        cost = metrics['estimated_cost'] - 2 * shared
        gap = sum(abs(x - y) for x, y in zip(self.point, port))
        return ((*key[:-1], cost, gap),
                dict(metrics, shared_approach=shared, tap_error=gap,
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

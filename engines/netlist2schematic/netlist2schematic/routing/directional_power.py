"""Experimental, direction-correct supply leads for otherwise invalid layouts.

No symbol or net is changed. The existing explicit-power schema and validator
remain authoritative. Connections are derived afresh from current coordinates,
so placement transactions and spacing retries cannot inherit stale endpoints.
"""
from __future__ import annotations

from math import ceil, floor
from netlist2schematic.common.retained_strategies import strategy_mode

from netlist2schematic.common.sa_geometry import geometry_symbol


def experimental_connections(par, nets, placement, comp_index, options, *, enabled=None, deadline=None):
    if enabled is None:
        enabled = strategy_mode('NETLIST2SCHEMATIC_RSI_POWER') == 'directional'
    if not enabled or getattr(placement, 'power_connections', None) is not None:
        return None
    from netlist2schematic.routing.routing_rules import check_deadline
    check_deadline(deadline, 'directional supply discovery')
    # Free two-terminal devices can rotate under the existing preflight. Do not
    # change their trial scene merely because SA temporarily points a rail pin
    # inwards. Activate for vertically constrained transistors or explicitly
    # fixed components, where a permitted mirror cannot fix the opposing exit.
    fixed = set(getattr(placement, 'fixed', ())) | set(getattr(placement, 'fixed_cells', {}))
    constrained = {'nmos', 'pmos', 'npn', 'pnp'}
    opposing = []
    recessed = {}
    for net, members in nets.items():
        check_deadline(deadline, 'directional supply ports')
        symbol = par.power_marker_sym(net)
        if symbol not in ('vdd-port', 'ground'):
            continue
        for cid, pin in members:
            i = comp_index[cid]
            if placement.comps[i]['symbol'] not in constrained and i not in fixed and cid not in fixed:
                continue
            direction = tuple(par.DIR_VEC[placement.pin_dir(i, pin)])
            legacy_dy = -1 if symbol == 'vdd-port' else 1
            if direction[0] and options.protect_supply_caps:
                from netlist2schematic.routing.supply_ink import needs_outward_run
                if needs_outward_run(par, placement.comps[i], pin, recessed):
                    opposing.append((cid, pin))
            elif direction[1]*legacy_dy < 0:
                opposing.append((cid, pin))
    if not opposing:
        return None
    terminals = [(net,cid,pin,par.power_marker_sym(net),comp_index[cid],
                  tuple(par.DIR_VEC[placement.pin_dir(comp_index[cid],pin)]))
                 for net,members in nets.items() if par.power_marker_sym(net)
                 for cid,pin in members]

    from netlist2schematic.routing.routing_rules import (
        _inflate, _escape, _in_corridor, segment_hits_rect, point_segment_distance)
    step = options.grid_step
    bodies = []
    for i, comp in enumerate(placement.comps):
        check_deadline(deadline, 'directional supply bodies')
        x, y = placement.pos_of(i)
        b = par.GEO_DOC[geometry_symbol(comp)]['orientations'][placement.orient[i]]['viewBoxAABB']
        bodies.append(_inflate((x+b['x'], y+b['y'], x+b['x']+b['width'], y+b['y']+b['height']), options.halo))
    pins = [(net, comp_index[cid], pin, tuple(placement.pin_world(comp_index[cid], pin)))
            for net, members in nets.items() for cid, pin in members]
    records, markers = [], []
    for net, cid, pin, symbol, i, direction in sorted(terminals):
        check_deadline(deadline, 'directional supply connections')
        point = tuple(placement.pin_world(i, pin))
        body = bodies[i]
        escape = _escape(point, direction, body, step)
        geometry = par.GEO_DOC[symbol]['orientations'][0]
        marker_pin = geometry['pins'][0]
        marker_direction = tuple(par.DIR_VEC[marker_pin['direction']])
        if marker_direction not in ((0, -1), (0, 1)):
            raise ValueError('Directional supply experiment requires a vertical marker port')
        desired = (0, -marker_direction[1])
        b, local = geometry['viewBoxAABB'], marker_pin['at']
        relative = _inflate((b['x']-local['x'], b['y']-local['y'],
                             b['x']+b['width']-local['x'], b['y']+b['height']-local['y']), options.halo)
        target_y = (step*floor((body[1]-relative[3]-step)/step) if desired[1] < 0
                    else step*ceil((body[3]-relative[1]+step)/step))
        lanes = [step*floor((body[0]-relative[2]-step)/step),
                 step*ceil((body[2]-relative[0]+step)/step)]
        if direction == desired:
            candidates = [[point, (point[0], target_y)]]
        elif direction[0]:
            lane = lanes[0 if direction[0] < 0 else 1]
            candidates = [[point, (lane, point[1]), (lane, target_y)]]
        else:
            candidates = [[point, escape, (lane, escape[1]), (lane, target_y)] for lane in lanes]

        def rank(points):
            check_deadline(deadline, 'directional supply candidate')
            segments = list(zip(points, points[1:]))
            anchor = points[-1]
            rect = (anchor[0]+relative[0], anchor[1]+relative[1],
                    anchor[0]+relative[2], anchor[1]+relative[3])
            def overlap(a, b):
                return max(a[0],b[0]) <= min(a[2],b[2]) and max(a[1],b[1]) <= min(a[3],b[3])
            hits = sum(overlap(rect, other) for other in [*bodies, *markers])
            hits += sum(segment_hits_rect(a,b,other) and not (j == i and _in_corridor(a,b,other,(point,escape)))
                        for a,b in segments for j,other in enumerate(bodies))
            hits += sum(segment_hits_rect(a,b,other) for a,b in segments for other in markers)
            hits += sum(other_net != net and point_segment_distance(p,a,b) < options.cross_clearance
                        for other_net,_,_,p in pins for a,b in segments)
            return hits, sum(abs(a[0]-b[0])+abs(a[1]-b[1]) for a,b in segments), anchor

        points = min(candidates, key=rank)
        anchor = points[-1]
        records.append({'component_id':cid, 'pin':pin, 'net':net, 'symbol':symbol,
                        'anchor':anchor, 'segments':list(zip(points, points[1:]))})
        markers.append((anchor[0]+relative[0], anchor[1]+relative[1],
                        anchor[0]+relative[2], anchor[1]+relative[3]))
    return records

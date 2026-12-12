"""Repair marker/body conflicts that cannot be fixed by moving guests."""
from copy import deepcopy
from math import ceil

from ...common.retained_strategies import strategy_mode
from ...routing.routing_rules import build_scene, check_deadline, static_shape_conflicts

FLAG = 'NETLIST2SCHEMATIC_RSI_SUPPLY_ROWS'


def reserve_supply_rows(par, frame, nets, index, options, fixed, deadline):
    """Open a channel across adjacent active rows before placing any module."""
    from .placement import expand_axis
    if strategy_mode(FLAG) != 'channel' or getattr(frame, 'passive_module_guides', None):
        return frame, []
    scene = build_scene(par, nets, frame, index, options=options, deadline=deadline)
    conflicts = static_shape_conflicts(scene, deadline)
    if not conflicts:
        return frame, []
    bodies = dict(scene.body_rects)
    required = {}
    for _, hit in conflicts:
        if hit['kind'] != 'marker_body_halo':
            continue
        marker = hit['marker']
        i, j = scene.marker_components[marker], hit['component']
        if i is None or i in frame.layout_guest_ids or j in frame.layout_guest_ids:
            continue
        first, last = frame.cell_of[i][0], frame.cell_of[j][0]
        if abs(first-last) != 1:
            continue
        cap, body = scene.marker_rects[marker][1], bodies[j]
        overlap = cap[3]-body[1] if first < last else body[3]-cap[1]
        boundary = max(first, last)
        gap = max(options.cross_clearance, options.center_spacing)
        amount = ceil((overlap+gap)/options.grid_step)*options.grid_step
        required[boundary] = max(required.get(boundary, 0), amount)
    if not required:
        return frame, []
    trial = deepcopy(frame)
    changes = []
    for boundary, amount in sorted(required.items()):
        check_deadline(deadline, 'reserve_supply_rows')
        if not expand_axis(trial, 1, boundary, amount, fixed):
            return frame, []
        changes.append(dict(axis='y', boundary=boundary, added=amount,
                            reason='active_supply_channel'))
    new_scene = build_scene(par, nets, trial, index, options=options, deadline=deadline)
    if static_shape_conflicts(new_scene, deadline):
        return frame, []
    return trial, changes

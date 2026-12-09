"""Optional separation of independent signal islands in passive/source drawings.

Power-marker identity is reused; no nets are contracted and every original pin
remains in the final routing scene. This is a bounded post-SA transaction.
"""
from copy import deepcopy
from math import ceil
from netlist2schematic.common.retained_strategies import strategy_mode
from statistics import median
from time import perf_counter

from netlist2schematic.plugins.preflight.placement_preflight import _fixed, _wire_estimate
from netlist2schematic.plugins.symmetry.symmetry_layout import _static_safe
from netlist2schematic.routing.routing_rules import RoutingOptions, build_scene, check_deadline
from netlist2schematic.routing.orthogonal_router import RoutingFailure

SYMBOLS = frozenset(('resistor', 'capacitor', 'inductor', 'diode',
                     'voltage-source', 'current-source'))


def signal_groups(par, comps, nets, index, *, deadline=None):
    """Connected components after excluding only the existing marked supplies."""
    check_deadline(deadline, 'signal group discovery')
    if not comps or any(c['symbol'] not in SYMBOLS for c in comps):
        return []
    parent = list(range(len(comps)))
    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for net, members in nets.items():
        check_deadline(deadline, 'signal group traversal')
        if par.power_marker_sym(net) or not members:
            continue
        first = index[members[0][0]]
        for name, _ in members[1:]:
            parent[root(index[name])] = root(first)
    result = {}
    for i in range(len(comps)):
        result.setdefault(root(i), []).append(i)
    return list(result.values())


def separate(par, placement, comps, nets, index, *, options=None, deadline=None):
    if strategy_mode('NETLIST2SCHEMATIC_RSI_ISLANDS') != 'separate':
        return placement, None
    groups = signal_groups(par, comps, nets, index)
    if len(groups) < 2:
        return placement, None
    report = dict(version='independent-signal-islands-v1', applied=False,
                  groups=[[comps[i]['id'] for i in group] for group in groups], trials=[])
    if _fixed(placement, comps) or getattr(placement, 'power_connections', None):
        report['reason'] = 'fixed_placement_or_explicit_power_geometry'
        return placement, report
    start = perf_counter()
    until = min(deadline, start + 1.) if deadline is not None else start + 1.
    options = options or RoutingOptions()
    before = _wire_estimate(placement, nets, index, par)
    report['estimated_wire_before'] = before
    best = placement
    best_key = None
    try:
        check_deadline(until, 'signal island separation')
        scene = build_scene(par, nets, placement, index, options=options, deadline=until)
        shapes = {i: [rect] for i, rect in scene.body_rects}
        for i, (_, rect) in zip(scene.marker_components, scene.marker_rects):
            shapes[i].append(rect)
        # Include the actual pin exits, not just the device origins.
        for pins in scene.pins.values():
            for pin in pins:
                for point in (pin.point, pin.escape):
                    shapes[pin.component].append((*point, *point))
        bounds = {i: (min(r[0] for r in rr), max(r[2] for r in rr)) for i, rr in shapes.items()}
        groups.sort(key=lambda g: (min(placement.pos_of(i)[0] for i in g),
                                   min(placement.pos_of(i)[1] for i in g)))
        spans = [(min(bounds[i][0] for i in g), max(bounds[i][1] for i in g)) for g in groups]
        if all(spans[k][1] + options.center_spacing <= spans[k+1][0] for k in range(len(spans)-1)):
            report['reason'] = 'already_separate'
            return placement, report
        pitch = median(b-a for a, b in zip(placement.column_x, placement.column_x[1:]) if b > a)
        grid = options.grid_step
        for compact in (False, True):
            check_deadline(until, 'signal island trial')
            trial = deepcopy(placement)
            cells = list(trial.cell_of)
            axis = []
            right = None
            for group in groups:
                used = sorted({placement.cell_of[i][1] for i in group})
                local = {c: (rank*pitch if compact else placement.column_x[c]-placement.column_x[used[0]])
                         for rank, c in enumerate(used)}
                left_edge = min(local[placement.cell_of[i][1]] + bounds[i][0]
                                - placement.column_x[placement.cell_of[i][1]] for i in group)
                origin = placement.column_x[used[0]] if right is None else ceil(
                    (right + max(options.cross_clearance*2, options.center_spacing*2) - left_edge)/grid)*grid
                if axis:
                    origin = max(origin, axis[-1] + grid)
                mapping = {c: len(axis)+rank for rank, c in enumerate(used)}
                axis.extend(origin+local[c] for c in used)
                right = max(origin+local[placement.cell_of[i][1]] + bounds[i][1]
                            - placement.column_x[placement.cell_of[i][1]] for i in group)
                for i in group:
                    cells[i] = (cells[i][0], mapping[cells[i][1]])
            trial.column_x, trial.cols = axis, len(axis)
            trial.set_state(cells, trial.orient)
            trial.row_of = [r for r, _ in cells]
            length = _wire_estimate(trial, nets, index, par)
            entry = dict(compact=compact, estimated_wire=length, accepted=False)
            report['trials'].append(entry)
            if length > before + 1e-7 or not trial.blocks_contiguous():
                entry['reason'] = 'estimate_or_structure_guard'
                continue
            if not _static_safe(par, trial, nets, index, options, until):
                entry['reason'] = 'static_geometry'
                continue
            check_deadline(until, 'signal island commit')
            key = (length, right-axis[0])
            if best_key is None or key < best_key:
                best, best_key = trial, key
                entry['accepted'] = True
                report.update(applied=True, reason='separated', compact=compact,
                              estimated_wire_after=length)
    except RoutingFailure as error:
        if error.diagnostics.get('reason') != 'quality_time_budget':
            raise
        report['stop_reason'] = 'local_deadline'
    report['seconds'] = perf_counter()-start
    report.setdefault('reason', 'no_legal_transaction')
    return best, report

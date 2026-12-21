"""Reserve one small horizontal channel below a bridge inside an active bay.

The unchanged second candidate remains a reference. The third candidate may
open one physically blocked bay, without moving logical cells, orientations,
columns or individual active devices. No router is used to choose the gap.
"""
from copy import deepcopy
from itertools import combinations
from math import ceil
from statistics import median
from time import perf_counter

from netlist2schematic.layout.series_alignment import CHANNELS, CONTROLS, _fixed_ids
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError
from netlist2schematic.routing.routing_rules import EPS, build_scene, check_deadline

VERSION = 'passive-bay-channel-v2'
FLAG = 'NETLIST2SCHEMATIC_RSI_BAY_CHANNEL'
MODE = 'reserve'


def refine_with_channel(par, frame, comps, nets, index, plan, options, *, deadline=None,
                        module_seconds=1.):
    """Keep 64 shared trials. Channel reservation only spends the first second's remainder."""
    from .normal_choice import refine_modules
    start = perf_counter()
    stop = start + module_seconds
    if deadline is not None:
        stop = min(stop, deadline)
    current, normal = refine_modules(par, frame, comps, nets, index, plan, options,
                                     deadline=stop, seconds=module_seconds)
    if normal['trials'] >= normal['max_trials']:
        channel = dict(version=VERSION, applied=False, trials=0, max_trials=1,
                       actions=[], stop_reason='shared_trial_budget', elapsed_seconds=0.,
                       logical_frame_preserved=True)
    else:
        current, channel = reserve_channel(par, current, comps, nets, index, plan, options,
                                           deadline=min(stop, start + 1.))
    channel['shared_trials'] = normal['trials'] + channel['trials']
    return current, normal, channel


def _proposals(frame, comps, index, plan, scene, deadline):
    boxes = dict(scene.body_rects)
    proposals = []
    required = 2 * max(scene.options.cross_clearance, scene.options.center_spacing) + 2 * scene.options.grid_step
    for group in plan['groups']:
        check_deadline(deadline, 'bay_channel_evidence')
        if (group['role'] != 'bridge'
                or group['id'] not in getattr(frame, 'passive_module_guides', {})
                or any(comps[index[n]]['symbol'] not in ('resistor', 'capacitor', 'inductor')
                       for n in group['members'])):
            continue
        bodies = [boxes[index[n]] for n in group['members']]
        box = (min(r[0] for r in bodies), min(r[1] for r in bodies),
               max(r[2] for r in bodies), max(r[3] for r in bodies))
        controls = [p for net in group['ends'] for p in scene.pins.get(net, ())
                    if p.pin == CONTROLS.get(comps[p.component]['symbol'])]
        for first, last in combinations(controls, 2):
            check_deadline(deadline, 'bay_channel_pair')
            if first.net == last.net or first.component == last.component:
                continue
            left, right = sorted((first, last), key=lambda p: p.escape)
            row = frame.cell_of[left.component][0]
            if (row <= 0 or frame.cell_of[right.component][0] != row
                    or abs(left.escape[1] - right.escape[1]) > EPS
                    or left.direction != (1, 0) or right.direction != (-1, 0)
                    or left.escape[0] >= right.escape[0]):
                continue
            # Both endpoint nets must already belong to upper and lower
            # conduction terminals. Common bias alone cannot define a bay.
            typed = [[frame.cell_of[index[n]][0] for n, p in group['anchors'][net]
                      if p in CHANNELS.get(comps[index[n]]['symbol'], ())]
                     for net in group['ends']]
            if not all(any(r < row for r in rows) and row in rows for rows in typed):
                continue
            if not (box[0] <= left.escape[0] + EPS and box[2] >= right.escape[0] - EPS
                    and frame.row_y[row-1] <= box[1] < box[3] < left.escape[1]):
                continue
            lower_top = min(boxes[p.component][1] for p in (left, right))
            gap = lower_top - box[3]
            if gap >= required - EPS:
                continue
            hosts = [t for ts in group['anchors'].values() for t in ts]
            fraction = median(int(frame.cell_of[index[n]][0] >= row) for n, _ in hosts)
            if fraction >= 1:
                continue  # Moving the complete bay down would not open it.
            step = scene.options.grid_step
            delta = ceil((required-gap)/(1-fraction)/step) * step
            cap = min(6*scene.options.cross_clearance, .75*(frame.row_y[row]-frame.row_y[row-1]))
            if delta > cap + EPS:
                continue
            proposals.append(dict(group=group['id'], row=row, delta=delta,
                gap_before=gap, required_gap=required, module_box=list(box),
                controls=[dict(component=p.component, pin=p.pin, net=p.net) for p in (left, right)],
                host_translation_fraction=fraction,
                evidence='two_inward_controls_below_bridge_between_upper_and_lower_conduction_ports'))
    return sorted(proposals, key=lambda p: (-(p['required_gap']-p['gap_before']),
                                           p['module_box'], p['row']))


def _hpwl(par, frame, nets, index):
    result = 0.
    for net, terminals in nets.items():
        if par.power_marker_sym(net) or len(terminals) < 2:
            continue
        points = [frame.pin_world(index[n], p) for n, p in terminals]
        result += sum(max(p[k] for p in points)-min(p[k] for p in points) for k in (0, 1))
    return result


def _open_channel(scene, group_box, controls, deadline):
    """Verify the proposed strip against the whole scene, not only its hosts.

    Two free horizontal tracks are evidence of available space, not a route or
    a promise that A* will use it. Fixed leads/pins retain the ordinary rules.
    """
    bodies = dict(scene.body_rects)
    left, right = sorted(controls, key=lambda p: p.escape)
    bottom = min(bodies[p.component][1] for p in controls)
    strip = (left.escape[0], group_box[3], right.escape[0], bottom)
    blockers = []
    for kind, rectangles in (('body', scene.body_rects), ('marker', scene.marker_rects)):
        for owner, rect in rectangles:
            check_deadline(deadline, 'bay_channel_clearance')
            if (min(strip[2], rect[2]) > max(strip[0], rect[0]) + EPS
                    and min(strip[3], rect[3]) > max(strip[1], rect[1]) + EPS):
                blockers.append(dict(kind=kind, owner=owner, rect=list(rect)))
    if blockers:
        return dict(clear=False, strip=list(strip), blockers=blockers)
    step = scene.options.grid_step
    lanes = [ceil((strip[1]+step)/step)*step,
             -ceil((-strip[3]+step)/step)*step]
    if lanes[1]-lanes[0] < scene.options.center_spacing-EPS:
        return dict(clear=False, strip=list(strip), blockers=[dict(kind='track_spacing')])
    failed = set()
    for nets in ((left.net, right.net), (right.net, left.net)):
        usable = True
        for net, y in zip(nets, lanes):
            check_deadline(deadline, 'bay_channel_tracks')
            good, _, owners = scene.edge_check(net, (strip[0], y), (strip[2], y), {})
            usable = usable and good
            failed.update(owners)
        if usable:
            return dict(clear=True, strip=list(strip), tracks=[
                dict(net=net, segment=[[strip[0], y], [strip[2], y]])
                for net, y in zip(nets, lanes)], blockers=[])
    return dict(clear=False, strip=list(strip), blockers=[
        dict(kind='fixed_access', owner=owner) for owner in sorted(failed)])


def _translate_guides(before, after, index, plan, translations):
    guides = {}
    groups = {g['id']: g for g in plan['groups']}
    for record in translations:
        gid = record['group']
        guide = deepcopy(before.passive_module_guides[gid])
        shift = record['translation']
        group = groups[gid]
        hosts = [t for ts in group['anchors'].values() for t in ts]
        uniform = all(all(abs(after.pin_world(index[n], p)[k]-before.pin_world(index[n], p)[k]-shift[k]) < EPS
                          for k in (0, 1)) for n, p in hosts)
        move = lambda p: tuple(p[k]+shift[k] for k in (0, 1))
        internal = guide.get('internal_routes', guide['routes'])
        fields = {'internal_routes': internal, 'routes': guide['routes'] if uniform else internal}
        for field, routes in fields.items():
            guide[field] = {net: [(move(a), move(b)) for a, b in segments]
                            for net, segments in routes.items()}
        guide['ports'] = [move(p) for p in guide['ports']]
        guides[gid] = guide
        record['external_guides_preserved'] = uniform
    after.passive_module_guides = guides


def reserve_channel(par, frame, comps, nets, index, plan, options, *, deadline):
    """One bounded, rollback-safe attempt inside the normal refinement window."""
    started = perf_counter()
    report = dict(version=VERSION, applied=False, trials=0, max_trials=1,
                  actions=[], stop_reason='no_blocked_bay', logical_frame_preserved=True)
    try:
        check_deadline(deadline, 'bay_channel_start')
        scene = build_scene(par, nets, frame, index, options=options, deadline=deadline)
        proposals = _proposals(frame, comps, index, plan, scene, deadline)
        if not proposals:
            return frame, report
        report['eligible_bays'] = len(proposals)
        proposal = proposals[0]
        report['trials'] = 1
        trial = deepcopy(frame)
        trial.row_y = [v+(proposal['delta'] if row >= proposal['row'] else 0)
                       for row, v in enumerate(frame.row_y)]
        from .module_connections import rebase_after_axis_expansion, check_guides, complete_routes
        translations = rebase_after_axis_expansion(frame, trial, index, plan, grid_step=options.grid_step)
        _translate_guides(frame, trial, index, plan, translations)
        if any(trial.pos_of(i) != frame.pos_of(i) for i in _fixed_ids(frame, comps)):
            report['stop_reason'] = 'fixed_position'
            return frame, report
        from .placement import _guest_guards
        if not _guest_guards(par, trial, comps, index, plan['groups']):
            report['stop_reason'] = 'leaf_guard'
            return frame, report
        before_cost, after_cost = _hpwl(par, frame, nets, index), _hpwl(par, trial, nets, index)
        report['estimated_wire_span'] = dict(before=before_cost, after=after_cost, maximum_ratio=1.15)
        if after_cost > 1.15*before_cost + EPS:
            report['stop_reason'] = 'estimated_span_guard'
            return frame, report
        from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
        faults = _static_faults(par, trial, nets, index, options, deadline)
        if faults['count'] or faults['hard'] or check_guides(par, trial, nets, index, options, deadline):
            report['stop_reason'] = 'static_geometry'
            return frame, report
        after_scene = build_scene(par, nets, trial, index, options=options, deadline=deadline)
        new_boxes = dict(after_scene.body_rects)
        group = next(g for g in plan['groups'] if g['id'] == proposal['group'])
        new_gap = (min(new_boxes[p['component']][1] for p in proposal['controls'])
                   - max(new_boxes[index[n]][3] for n in group['members']))
        if new_gap < proposal['required_gap']-EPS:
            report['stop_reason'] = 'channel_still_obstructed'
            return frame, report
        controls = [next(p for p in after_scene.pins[item['net']]
                         if p.component == item['component'] and p.pin == item['pin'])
                    for item in proposal['controls']]
        boxes = [new_boxes[index[n]] for n in group['members']]
        group_box = (min(b[0] for b in boxes), min(b[1] for b in boxes),
                     max(b[2] for b in boxes), max(b[3] for b in boxes))
        clearance = _open_channel(after_scene, group_box, controls, deadline)
        report['channel_clearance'] = clearance
        if not clearance['clear']:
            report['stop_reason'] = 'channel_still_obstructed'
            return frame, report
        complete_routes(par, trial, nets, index, after_scene, deadline)
        check_deadline(deadline, 'bay_channel_commit')
        report.update(applied=True, stop_reason='channel_reserved',
                      row_y_before=list(frame.row_y), row_y_after=list(trial.row_y))
        report['actions'].append(dict(proposal, gap_after=new_gap, module_translations=translations))
        return trial, report
    except RoutingValidationError as error:
        report.update(stop_reason='module_geometry', violations=error.diagnostics.get('violations', [])[:3])
        return frame, report
    except RoutingFailure as error:
        if error.diagnostics.get('reason') != 'quality_time_budget':
            raise
        report['stop_reason'] = 'time_budget'
        return frame, report
    finally:
        report['elapsed_seconds'] = round(perf_counter()-started, 6)

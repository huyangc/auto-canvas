"""Optional port-facing arms inside otherwise unresolved passive islands.

A junction remains a real electrical node. Only an unbranched path from one
unambiguous control port to that junction is given an ordered drawing pose;
this never claims to recognize or reduce the whole multiport island.
"""
from collections import Counter
from copy import deepcopy
from hashlib import sha256
import os
from time import perf_counter

from ...recognition.transistor_topology import CONTROLS
from ...routing.routing_rules import check_deadline
from ...routing.orthogonal_router import RoutingFailure
from ..preflight.placement_preflight import _fixed, _wire_estimate, _static_faults
from ..passive_embedding.passive_embedding import VECTORS
from .modules import _node
from .placement import _geometry, _translated, _point_exit, _guest_guards
from .module_connections import check_guides
from .module_alternatives import frame_preserved

FLAG = 'NETLIST2SCHEMATIC_RSI_ATTACHMENTS'
VERSION = 'multiport-control-arms-v1'


def discover(plan, comps, nets):
    parts = {c['id']: c for c in comps}
    result, skipped = [], []
    for island in plan.get('skipped', ()):
        if island.get('reason') != 'closed_or_multiport_passive_module' or len(island.get('ports', ())) < 3:
            continue
        own = set(island['members'])
        ports = set(island['ports'])
        for start in sorted(ports):
            host = [(n, p) for n, p in nets[start] if n not in own]
            pending = [n for n, _ in nets[start] if n in own]
            if (len(host) != 1 or len(pending) != 1
                    or host[0][1] != CONTROLS.get(parts[host[0][0]]['symbol'])):
                continue
            current, name, leaves, visited = start, pending[0], [], set()
            while name not in visited:
                part = parts[name]
                if part['symbol'] not in ('resistor', 'capacitor', 'inductor', 'diode'):
                    break
                ends = list(part['nodes'].values())
                if len(ends) != 2 or len(set(ends)) != 2 or current not in ends:
                    break
                other = next(n for n in ends if n != current)
                leaves.append(dict(kind='part', device=name, symbol=part['symbol'],
                    ends=[current, other], pins=deepcopy(part['nodes'])))
                visited.add(name)
                if other in ports:
                    break
                terminals = nets[other]
                if len(terminals) != 2:
                    # Stop at the first real branch, never cross it or erase a tap.
                    if len(terminals) > 2:
                        tree = leaves[0] if len(leaves) == 1 else _node('series', (start, other), leaves)
                        group = dict(id='arm-'+sha256(repr((start, other, sorted(visited))).encode()).hexdigest()[:16],
                            members=sorted(visited), module=tree, ends=[start, other],
                            anchors={start: [list(host[0])], other: []},
                            boundary_ports={n: [list(t) for t in nets[n] if t[0] in visited]
                                            for n in (start, other)},
                            role='multiport_control_arm', host=list(host[0]), junction=other,
                            island=sorted(own), evidence='unique_control_port_to_first_real_passive_junction')
                        result.append(group)
                    break
                following = [n for n, _ in terminals if n != name]
                if len(following) != 1 or following[0] not in own:
                    break
                current, name = other, following[0]
    counts = Counter(n for g in result for n in g['members'])
    accepted = []
    for group in result:
        if any(counts[n] != 1 for n in group['members']):
            skipped.append(dict(members=group['members'], reason='shared_arm_ambiguity'))
        else:
            accepted.append(group)
    return accepted, skipped


def _error(par, frame, index, group, options):
    direction = VECTORS[frame.pin_dir(index[group['host'][0]], group['host'][1])]
    axis = 0 if direction[0] else 1
    previous = _point_exit(par, frame, index, group['host'], options)
    tree = group['module']
    leaves = tree['children'] if tree['kind'] == 'series' else [tree]
    residual = 0.
    for leaf in leaves:
        pins = [next(p for p, n in leaf['pins'].items() if n == end) for end in leaf['ends']]
        a, b = [frame.pin_world(index[leaf['device']], p) for p in pins]
        residual += abs(a[1-axis]-previous[1-axis]) + abs(b[1-axis]-a[1-axis])
        residual += max(0., direction[axis]*(previous[axis]-a[axis]))
        residual += max(0., direction[axis]*(a[axis]-b[axis]))
        previous = b
    return residual


def refine(par, frame, comps, nets, index, plan, options, *, deadline, max_trials=24):
    if os.environ.get(FLAG, 'off') != 'port-arms':
        return frame, None
    groups, skipped = discover(plan, comps, nets)
    report = dict(version=VERSION, relations=groups, skipped=skipped, applied=False,
        trials=0, actions=[], rejections={}, stop_reason='no_supported_arm', active_frame_preserved=True)
    current = frame
    fixed = _fixed(frame, comps)
    started = perf_counter()
    try:
        for group in sorted(groups, key=lambda g: frame.pin_world(index[g['host'][0]], g['host'][1])):
            check_deadline(deadline, 'multiport arm')
            own = {index[n] for n in group['members']}
            if own & fixed:
                report['skipped'].append(dict(members=group['members'], reason='fixed_guest'))
                continue
            before = _error(par, current, index, group, options)
            if before < 1e-8:
                continue
            estimate = _wire_estimate(current, nets, index, par)
            base = deepcopy(current)
            if not hasattr(base, 'passive_local_offsets'):
                base.passive_local_offsets = [[0., 0.] for _ in comps]
            base.terminal_orientation_ids = set(getattr(base, 'terminal_orientation_ids', ())) | own
            direction = VECTORS[base.pin_dir(index[group['host'][0]], group['host'][1])]
            geometry = _geometry(par, base, comps, index, group, direction, options)
            start = _point_exit(par, base, index, group['host'], options)
            best, best_key = current, (before, estimate)
            for gap in (options.grid_step, options.cross_clearance, 2*options.cross_clearance):
                check_deadline(deadline, 'multiport arm trial')
                if report['trials'] >= max_trials:
                    report['stop_reason'] = 'trial_budget'
                    break
                report['trials'] += 1
                target = tuple(start[k]+direction[k]*gap-geometry[6]['ports'][0][k] for k in (0, 1))
                trial = _translated(base, geometry, target, options.grid_step)
                length = _wire_estimate(trial, nets, index, par)
                key = (_error(par, trial, index, group, options), length)
                reason = None
                if key >= best_key or length > estimate+1e-8:
                    reason = 'organization_or_length_guard'
                elif not frame_preserved(current, trial, own) or not _guest_guards(par, trial, comps, index, [group]):
                    reason = 'frame_or_leaf_guard'
                else:
                    faults = _static_faults(par, trial, nets, index, options, deadline)
                    if faults['count'] or faults['hard'] or check_guides(par, trial, nets, index, options, deadline):
                        reason = 'static_geometry'
                if reason:
                    report['rejections'][reason] = report['rejections'].get(reason, 0)+1
                    continue
                check_deadline(deadline, 'multiport arm validated')
                # These incomplete islands still use ordinary final routing.
                # Do not seed partial guides or alter module coverage counts.
                trial.passive_module_guides.pop(group['id'])
                best, best_key = trial, key
            if best is not current:
                current = best
                report['applied'] = True
                report['actions'].append(dict(members=group['members'], host=group['host'],
                    before_error=before, after_error=best_key[0], before_estimate=estimate,
                    after_estimate=best_key[1], positions={n:list(best.pos_of(index[n])) for n in group['members']}))
            if report['stop_reason'] == 'trial_budget':
                break
        else:
            report['stop_reason'] = 'completed' if groups else 'no_supported_arm'
    except RoutingFailure as error:
        if error.diagnostics.get('reason') != 'quality_time_budget':
            raise
        report['stop_reason'] = 'time_budget'
    report['elapsed_seconds'] = perf_counter()-started
    return current, report

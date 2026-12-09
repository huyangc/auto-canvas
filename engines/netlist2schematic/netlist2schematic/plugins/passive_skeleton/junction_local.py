"""Keep confirmed passive arms near their own real host ports.

The shared node is an ordinary bus between two local arms, not a requirement
that both module endpoints occupy one geometric point. No host is moved and
no routing exemption or new electrical connection is introduced.
"""
from copy import deepcopy
from itertools import product

from .placement import _geometry, _translated, _point_exit, _approach_paths, snap
from ..passive_embedding.passive_embedding import VECTORS
from ...routing.routing_rules import EPS, check_deadline


def organization(par, frame, index, groups, relation, options):
    common, distance = [], 0.
    for arm in relation['arms']:
        group = groups[arm['group']]
        ports = frame.passive_module_guides[group['id']]['ports']
        inner = group['ends'].index(relation['net'])
        common.append(ports[inner])
        exit_point = _point_exit(par, frame, index, arm['host'], options)
        distance += sum(abs(ports[1-inner][k]-exit_point[k]) for k in (0, 1))
    return dict(common_lane_error=abs(common[0][1]-common[1][1]),
                host_access_distance=distance)


def proposals(par, frame, comps, index, groups, relation, options, deadline):
    controls = sorted(relation['controls'], key=lambda t: frame.pin_world(index[t[0]], t[1]))
    control_points = [frame.pin_world(index[n], p) for n, p in controls]
    if (abs(control_points[0][1]-control_points[1][1]) > EPS
            or [frame.pin_dir(index[n], p) for n, p in controls] != ['east', 'west']):
        return
    arms = sorted(relation['arms'], key=lambda a: frame.pin_world(index[a['host'][0]], a['host'][1]))
    if [a['host'][0] for a in arms] != [t[0] for t in controls]:
        return
    directions = [VECTORS[frame.pin_dir(index[a['host'][0]], a['host'][1])] for a in arms]
    if directions[0] != directions[1] or directions[0][0]:
        return
    sign = directions[0][1]
    exits = [_point_exit(par, frame, index, arm['host'], options) for arm in arms]
    first = (max if sign > 0 else min)(p[1] for p in exits)
    for extra in (0, options.cross_clearance, 2*options.cross_clearance):
        check_deadline(deadline, 'junction_local_positions')
        y = snap(first+sign*extra, options.grid_step)
        state, choices, ports = frame, [], []
        for number, (arm, control) in enumerate(zip(arms, controls)):
            group = deepcopy(groups[arm['group']])
            saved = frame.passive_module_guides[group['id']].get('spacing', {})
            group.update(spacing_policy=saved.get('policy', 'compact'),
                         extra_keepout=saved.get('extra_keepout', 0))
            outer = group['ends'].index(arm['outer_net'])
            inward = (1 if number == 0 else -1, 0)
            vector = inward if outer == 0 else tuple(-v for v in inward)
            try:
                geometry = _geometry(par, state, comps, index, group, vector, options)
            except ValueError as error:
                if str(error) != 'A passive module has no compatible legal orientation':
                    raise
                return
            target = (exits[number][0]-geometry[6]['ports'][outer][0],
                      y-geometry[6]['ports'][outer][1])
            state = _translated(state, geometry, target, options.grid_step)
            guide = state.passive_module_guides[group['id']]
            ports.append(guide['ports'][1-outer])
            for net, terminal, port in ((arm['outer_net'], arm['host'], guide['ports'][outer]),
                                        (relation['net'], control, ports[-1])):
                choices.append((group['id'], net, _approach_paths(par, state, index, terminal, port, options)))
        # The arms must fit between their own hosts without reversing sides.
        if ports[0][0] > ports[1][0]+EPS:
            continue
        for paths in product(*(choice[2] for choice in choices)):
            check_deadline(deadline, 'junction_local_positions')
            trial = deepcopy(state)
            for (gid, net, _), path in zip(choices, paths):
                trial.passive_module_guides[gid]['routes'].setdefault(net, []).extend(
                    (a, b) for a, b in path if a != b)
            if ports[0] != ports[1]:
                trial.passive_module_guides[arms[0]['group']]['routes'].setdefault(
                    relation['net'], []).append(tuple(ports))
            yield trial

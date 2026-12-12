"""Two-ended slots for a bridge whose original short access guides failed.

A straight or L-shaped external guide is optional. Only the real module,
its internal wiring and fixed escapes are mandatory at insertion. External
connections that need a turn around an obstruction go to the normal router.
"""
from .module_alternatives import _bridge_targets
from .terminal_slots import _local_shapes, _interface_risk, _overlap, _shift_rect
from ...routing.routing_rules import build_scene, check_deadline, segment_hits_rect


def bridge_slots(par, frame, comps, nets, index, group, options, deadline):
    from .placement import (_anchor_geometry, _geometry, _translated, _point_exit,
                            _guest_forbidden_strips)
    if group['role'] != 'bridge' or group.get('source_node_anchor'):
        return
    ports = _anchor_geometry(par, frame, comps, index, group, options,
                             deadline=deadline, select_bridge_axis=False)
    if not ports or ports[2] is None:
        return
    anchors = [_point_exit(par, frame, index, anchor, options) for anchor in ports[1:3]]
    own = {index[name] for name in group['members']}
    scene = build_scene(par, nets, frame, index, options=options, deadline=deadline)
    forbidden = list(_guest_forbidden_strips(par, frame, comps, index, group))
    queue = []
    for vector in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        check_deadline(deadline, 'bridge_slots')
        try:
            geometry = _geometry(par, frame, comps, index, group, vector, options, deadline=deadline)
        except ValueError as exc:
            if str(exc) != 'A passive module has no compatible legal orientation':
                raise
            continue
        bodies, markers, stubs = _local_shapes(par, comps, geometry, options)
        targets = _bridge_targets(frame, index, group, geometry, anchors, scene, options,
                                  local_bodies=bodies+markers, deadline=deadline, find_gaps=True)
        for target in targets:
            check_deadline(deadline, 'bridge_slots')
            if any(_overlap(_shift_rect(body, target), strip) for body in bodies for strip in forbidden):
                continue
            def shift(pt):
                return target[0]+pt[0], target[1]+pt[1]
            moved = [(net, shift(a), shift(b)) for net, a, b in stubs]
            if any(segment_hits_rect(a, b, rect) for _, a, b in moved
                   for i, rect in scene.body_rects if i not in own):
                continue
            # Rank actual accessible port pairs, then prefer a straight
            # approach and a balanced position within their span.
            ends = [shift(point) for point in geometry[6]['ports']]
            distance = [sum(abs(p[k]-a[k]) for k in (0, 1)) for p, a in zip(ends, anchors)]
            bends = sum(p[0] != a[0] and p[1] != a[1] for p, a in zip(ends, anchors))
            risk = _interface_risk(scene, own, moved, options)
            key = (risk, sum(distance)+options.bend_cost*bends, max(distance), target, vector)
            queue.append((key, geometry))
    for key, geometry in sorted(queue, key=lambda pair:pair[0]):
        check_deadline(deadline, 'bridge_slots')
        trial = _translated(frame, geometry, key[-2], options.grid_step)
        guide = trial.passive_module_guides[group['id']]
        guide['deferred_access'] = True
        # Retain both interface identities for the existing local rescue.
        # No fictional host segment is added. complete_routes still checks
        # each seed for connectivity to *all* of the net's original pins.
        for net in group['ends']:
            guide['routes'].setdefault(net, [])
        yield trial

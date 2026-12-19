"""Bounded orthogonal module poses around their real connection endpoints.

Coordinates come from port exits and nearby obstacle edges. Only a complete
two-terminal module changes pose; the active frame and all other modules stay
fixed. These are placement guides, never routing exemptions.
"""
from copy import deepcopy
from itertools import product
from statistics import median

from ...routing.routing_rules import check_deadline, segment_hits_rect
from .placement import (_anchor_geometry, _geometry, _translated, _point_exit,
                        _approach_paths, _guest_forbidden_strips, snap)
from .terminal_slots import is_terminal, _targets, _local_shapes, _shift_rect, _overlap


def frame_preserved(before, after, own):
    return (before.cell_of == after.cell_of and before.column_x == after.column_x
        and before.row_y == after.row_y
        and all(before.pos_of(i) == after.pos_of(i) and before.orient[i] == after.orient[i]
                for i in range(len(before.comps)) if i not in own))


def _tapped_axis(group, ports, scene, index, own, axis):
    """Use the far ends of two unambiguous, facing stubs as a landing line."""
    cross = 1 - axis
    if len(group['ends']) != 2 or ports[0][cross] != ports[1][cross]:
        return None
    taps = []
    for net in group['ends']:
        anchors = group['anchors'][net]
        remaining = [p for p in scene.pins.get(net, ()) if p.component not in own]
        if len(anchors) != 1 or len(remaining) != 2:
            return None
        (name, pin), = anchors
        host, peer = remaining
        if (host.component, host.pin) != (index[name], pin):
            host, peer = peer, host
        if (host.component, host.pin) != (index[name], pin) or peer.component == host.component:
            return None
        sign = host.direction[cross]
        if not sign or peer.direction[cross] != -sign:
            return None
        if (abs(host.escape[axis] - peer.escape[axis]) > scene.options.cross_clearance
                or (peer.escape[cross] - host.escape[cross]) * sign < 0):
            return None
        taps.append((peer.escape[cross], sign, peer.escape[axis]))
    (a, left, start), (b, right, end) = taps
    span = ports[1][axis] - ports[0][axis]
    if a == b and left == right and (end-start)*span > 0 and abs(span) <= abs(end-start):
        return a - ports[0][cross], (start + end - ports[0][axis] - ports[1][axis]) / 2
    return None


def _bridge_targets(frame, index, group, geometry, anchors, scene, options, *,
                    local_bodies=(), deadline=None, find_gaps=False):
    own = {index[n] for n in group['members']}
    points = anchors
    ports, box = geometry[6]['ports'], geometry[5]
    axis = geometry[2]
    cross = 1-axis
    step = options.grid_step
    pitches = [b-a for values in (frame.column_x, frame.row_y) for a,b in zip(values,values[1:])]
    radius = max(geometry[3], median(pitches) if pitches else 120.)
    target = tuple((points[0][k]+points[1][k]-ports[0][k]-ports[1][k])/2 for k in (0,1))
    along = {target[axis], *(points[j][axis]-ports[j][axis] for j in (0,1))}
    transverse = {target[cross], *(p[cross] for p in points)}
    # Reserve the complete symbol envelope, including normal halos. Nearby
    # inner channels are examined alongside outer channels, not after them.
    obstacles = [r for i,r in scene.body_rects if i not in own]
    obstacles += [r for k,(_,r) in enumerate(scene.marker_rects) if scene.marker_components[k] not in own]
    for rect in obstacles:
        if rect[axis+2] < min(p[axis] for p in points)-radius or rect[axis] > max(p[axis] for p in points)+radius:
            continue
        transverse.update((rect[cross]-options.halo-box[cross+2]-step,
                           rect[cross+2]+options.halo-box[cross]+step))
        if find_gaps:
            # A free bay can be displaced along BOTH axes. Leave an exit
            # channel on either end of the translated rigid module.
            pad = options.halo + max(options.center_spacing, options.cross_clearance) + step
            along.update((rect[axis]-box[axis+2]-pad, rect[axis+2]-box[axis]+pad))
    from ...routing.interior import enabled
    if enabled() and group['role'] == 'bridge':
        # Keep whole module geometry, the old quota and static checks.
        tap = _tapped_axis(group, ports, scene, index, own, axis)
        if tap is not None:
            transverse.add(tap[0])
            along.add(tap[1])
    candidates = []
    for a,b in product(along,transverse):
        check_deadline(deadline, 'module_pose_targets')
        raw = [0.,0.];raw[axis]=a;raw[cross]=b
        raw = tuple(snap(v,step) for v in raw)
        if any(abs(raw[k]-target[k]) > radius for k in (0,1)):
            continue
        if local_bodies:
            moved = [_shift_rect(body, raw) for body in local_bodies]
            if any(_overlap(body, obstacle) for body in moved for obstacle in obstacles):
                continue
            if any(segment_hits_rect(a, b, body) for segments in scene.fixed_segments.values()
                   for a, b in segments for body in moved):
                continue
        distance = sum(abs(raw[k]+ports[j][k]-points[j][k]) for j in (0,1) for k in (0,1))
        if find_gaps:
            # Equal-length positions in a broad span should prefer its middle.
            distance += .25*sum(abs(raw[k]-target[k]) for k in (0,1))
        candidates.append((distance,raw))
    return list(dict.fromkeys(raw for _,raw in sorted(candidates)))[:12]


def alternatives(par, frame, comps, nets, index, group, options, scene, channels, deadline, *,
                 prefilter_bridge=False):
    """Try a few complete poses with endpoint-aware ordering, without A*."""
    group = deepcopy(group)
    saved = getattr(frame, 'passive_module_guides', {}).get(group['id'], {}).get('spacing', {})
    group['spacing_policy'] = saved.get('policy', group.get('spacing_policy', 'compact'))
    group['extra_keepout'] = saved.get('extra_keepout', group.get('extra_keepout', 0))
    _, anchor, other, live = _anchor_geometry(par,frame,comps,index,group,options,
        deadline=deadline, select_bridge_axis=False)
    terminal = is_terminal(group)
    if not terminal and (group['role'] != 'bridge' or other is None):
        return
    # Tail sources retain their node-centred, vertical role. An inline branch
    # must never be rotated by this optional local finishing step either.
    if group.get('source_node_anchor'):
        return
    first = group['ends'].index(live) if terminal else 0
    first_exit = _point_exit(par,frame,index,anchor,options)
    points = [first_exit, _point_exit(par,frame,index,other,options)] if other else None
    own = {index[n] for n in group['members']}
    existing = tuple((frame.pos_of(i),frame.orient[i]) for i in sorted(own))
    # A successfully inserted port-led module owns its approach direction.
    # Finishing may translate it, but must not silently straighten the source
    # branch again merely to save an internal bend in the wire estimator.
    shaped = saved.get('port_shape')
    queue = []
    for direction in ((1,0),(-1,0),(0,1),(0,-1)):
        check_deadline(deadline, 'module_pose_targets')
        outward = direction if first == 0 else tuple(-v for v in direction)
        if shaped and outward != tuple(shaped['outward']):
            continue
        # Reuse the same native template and permitted pin directions.
        try:
            geometry = _geometry(par,frame,comps,index,group,direction,options,deadline=deadline)
        except ValueError as error:
            if str(error) != 'A passive module has no compatible legal orientation':
                raise
            continue
        if terminal:
            targets = _targets(par,frame,comps,index,group,geometry,anchor,live,scene,channels,options,deadline,
                forbidden=_guest_forbidden_strips(par,frame,comps,index,group), max_states=32)[:4]
        else:
            bodies = _local_shapes(par, comps, geometry, options)[0] if prefilter_bridge else ()
            targets = _bridge_targets(frame,index,group,geometry,points,scene,options,
                                      local_bodies=bodies, deadline=deadline)
        for target in targets:
            trial = _translated(frame,geometry,target,options.grid_step)
            if tuple((trial.pos_of(i),trial.orient[i]) for i in sorted(own)) == existing:
                continue
            guide = trial.passive_module_guides[group['id']]
            distance = sum(abs(guide['ports'][first][k]-first_exit[k]) for k in (0,1))
            if other:
                distance += sum(abs(guide['ports'][1][k]-points[1][k]) for k in (0,1))
            queue.append((distance, tuple(sorted(trial.pos_of(i) for i in own)), direction, target, geometry))
    seen = set()
    for _,_,direction,target,geometry in sorted(queue, key=lambda item:item[:4]):
        check_deadline(deadline, 'module_pose_trials')
        trial = _translated(frame,geometry,target,options.grid_step)
        key = tuple((trial.pos_of(i),trial.orient[i]) for i in sorted(own))
        if key in seen:
            continue
        seen.add(key)
        guide = trial.passive_module_guides[group['id']]
        choices = [[(group['ends'][first],path)] for path in
                   _approach_paths(par,trial,index,anchor,guide['ports'][first],options)]
        if other:
            choices = [old+[(group['ends'][1],path)] for old,path in product(choices,
                _approach_paths(par,trial,index,other,guide['ports'][1],options))]
        for paths in choices:
            if prefilter_bridge and any(not scene.body_allowed(net, a, b, i, rect)
                    for net, path in paths for a, b in path
                    for i, rect in scene.body_rects if i not in own):
                continue
            candidate = deepcopy(trial)
            for net,path in paths:
                candidate.passive_module_guides[group['id']]['routes'].setdefault(net,[]).extend(
                    (a,b) for a,b in path if a!=b)
            yield candidate

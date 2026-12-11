"""Port-coupled module classes, independent of GT poses and circuit names.

The first active class is a two-port return from one transistor's control to
one of its channel pins. It may contain a lossless series/parallel module of
any size. It is a topological return, not a claim about feedback polarity.
Unresolved owners and multiport boundaries retain the ordinary packing path.
"""
from copy import deepcopy
from itertools import product
from math import ceil
from time import perf_counter

from ...common.retained_strategies import strategy_mode
from ...recognition.transistor_topology import CHANNELS, CONTROLS
from ..passive_embedding.passive_embedding import VECTORS

FLAG = 'NETLIST2SCHEMATIC_RSI_COUPLED_MODULES'
VERSION = 'port-coupled-modules-v1'


def enabled():
    return strategy_mode(FLAG) == 'local-return'


def identify(group, comps, index):
    """Match exact boundary pin roles; retain every other terminal on the net."""
    if group['role'] != 'bridge' or len(group['ends']) != 2:
        return dict(status='not_applicable', reason='preserve_inline_tail_or_multiport')
    if len(group['members']) < 2:
        return dict(status='not_applicable', reason='preserve_single_part_local_choices')
    ends = group['ends']
    sets = [set(tuple(t) for t in group['anchors'][net]) for net in ends]
    common = {n for n, p in sets[0]} & {n for n, p in sets[1]}
    matches = []
    for name in sorted(common):
        symbol = comps[index[name]]['symbol']
        control = CONTROLS.get(symbol)
        if control is None:
            continue
        for side in (0, 1):
            first = {p for n, p in sets[side] if n == name}
            last = {p for n, p in sets[1-side] if n == name}
            # A diode-connected/shared-channel endpoint does not establish a
            # unique local boundary role. Do not pick an arbitrary owner.
            if first == {control} and len(last) == 1 and last <= set(CHANNELS[symbol]):
                channel = next(iter(last))
                pair = [(name, control), (name, channel)]
                if side:
                    pair.reverse()
                matches.append(dict(owner=name, control=[name, control], channel=[name, channel],
                                    control_end=side, host_ports=[list(t) for t in pair]))
    if len(matches) != 1:
        return dict(status='ambiguous' if matches else 'not_applicable',
                    reason='multiple_local_owners' if matches else 'no_unique_control_channel_owner',
                    possible_owners=[m['owner'] for m in matches])
    return dict(version=VERSION, status='matched', template='local_control_return',
                evidence='same_transistor_control_and_distinct_channel_boundary',
                variants=['channel_side_horizontal', 'control_side_vertical'],
                boundary_ports=deepcopy(group['boundary_ports']),
                all_hosts=deepcopy(group['anchors']), **matches[0])


def prepare(plan, comps, index):
    result = deepcopy(plan)
    rows = []
    for group in result['groups']:
        record = identify(group, comps, index)
        rows.append(dict(group=group['id'], **record))
        if record['status'] == 'matched':
            group['coupling'] = record
    result['coupled_templates'] = dict(version=VERSION, groups=rows,
        matched=sum(r['status'] == 'matched' for r in rows),
        note='Relative interfaces only; no net merges, GT coordinates, or routing exemptions')
    return result


def restore_intent(frame, group):
    """Later finishing consumes the accepted relation, not the old net box."""
    result = deepcopy(group)
    saved = getattr(frame, 'passive_module_guides', {}).get(group['id'], {}).get('spacing', {})
    if saved.get('coupling', {}).get('status') == 'matched':
        result['coupling'] = deepcopy(saved['coupling'])
        # Cached old host tuples predate this intent and must not override it.
        result.pop('slot_ports', None)
    return result


def _poses(par, frame, comps, index, group, options):
    from .placement import _geometry, _point_exit
    from ..attachment.attachment_physical import body_rect
    record = group.get('coupling', {})
    if record.get('status') != 'matched':
        return []
    control, channel = record['control'], record['channel']
    ci = index[record['owner']]
    cd, dd = (VECTORS[frame.pin_dir(ci, terminal[1])] for terminal in (control, channel))
    # Current transistor grammar is upright/mirrored; rotated symbols safely
    # keep the existing alternatives instead of obtaining a false template.
    if not cd[0] or not dd[1]:
        return []
    side = record['control_end']
    directions = [(-cd[0] if side == 0 else cd[0], 0),
                  (0, dd[1] if side == 0 else -dd[1])]
    exits = [_point_exit(par, frame, index, t, options) for t in record['host_ports']]
    body = body_rect(par, frame, ci)
    pad = 2*options.halo + options.center_spacing + options.grid_step
    queue = []
    for number, direction in enumerate(directions):
        geometry = _geometry(par, frame, comps, index, group, direction, options)
        ports, envelope = geometry[6]['ports'], geometry[5]
        if number == 0:
            x = exits[1-side][0] - ports[1-side][0]
            y = (body[1]-pad-envelope[3] if dd[1] < 0 else body[3]+pad-envelope[1])
        else:
            x = (body[0]-pad-envelope[2] if cd[0] < 0 else body[2]+pad-envelope[0])
            y = exits[side][1] - ports[side][1]
        for extra in (0, options.center_spacing):
            target = (x, y+dd[1]*extra) if number == 0 else (x+cd[0]*extra, y)
            distance = sum(abs(target[k]+ports[j][k]-exits[j][k]) for j in (0, 1) for k in (0, 1))
            queue.append((distance, number, extra, target, geometry))
    preferred=record.get('reservation_variant')
    return sorted(queue,key=lambda item:(preferred is not None and record['variants'][item[1]]!=preferred,*item[:3]))


def reserve_space(par, frame, comps, nets, index, groups, options, fixed, actions, deadline=None):
    """Reserve a local module corridor while retaining rows and branch identity.

    Only a coherent physical axis suffix may move; fixed devices veto it.
    Two shape classes, at most three bounded expansions each. This is a body
    precheck, not an exception to subsequent pin/guide/routing verification.
    """
    from .placement import _translated, expand_axis
    from ..attachment.attachment_physical import body_rect
    from ...routing.routing_rules import build_scene, _inflate
    for group in groups:
        record=group.get('coupling')
        if not record:
            continue
        choices=[]
        for number in (0,1):
            trial=deepcopy(frame);steps=[]
            for _ in range(4):
                if deadline is not None and perf_counter()>=deadline:
                    return False
                pose=next((p for p in _poses(par,trial,comps,index,group,options) if p[1]==number and p[2]==0),None)
                if pose is None:break
                distance,_,_,target,geometry=pose
                owner=index[record['owner']]
                axis=1 if number==0 else 0
                terminal=record['channel'] if number==0 else record['control']
                sign=VECTORS[trial.pin_dir(owner,terminal[1])][axis]
                proposed=_translated(trial,geometry,target,options.grid_step)
                boxes=[_inflate(body_rect(par,proposed,index[n]),options.halo) for n in group['members']]
                scene=build_scene(par,nets,trial,index,options=options)
                obstacles=[(i,r) for i,r in scene.body_rects if i not in trial.layout_guest_ids]
                obstacles += [(scene.marker_components[k],r) for k,(_,r) in enumerate(scene.marker_rects)
                              if scene.marker_components[k] not in trial.layout_guest_ids]
                conflicts=[(i,r,b) for i,r in obstacles for b in boxes
                           if all(min(r[k+2],b[k+2])>max(r[k],b[k])+1e-8 for k in (0,1))]
                if not conflicts:
                    choices.append((sum(a['added'] for a in steps),distance,number,trial,steps))
                    break
                possible=[]
                for other,rect,box in conflicts:
                    gap=trial.cell_of[other][1-axis]-trial.cell_of[owner][1-axis]
                    if other==owner or gap*sign<=0:
                        possible=[];break
                    amount=(box[axis+2]-rect[axis] if sign>0 else rect[axis+2]-box[axis])+options.center_spacing
                    amount=ceil(amount/options.grid_step)*options.grid_step
                    boundary=max(trial.cell_of[owner][1-axis],trial.cell_of[other][1-axis])
                    possible.append((amount,boundary))
                if not possible or len(steps)>=3:break
                amount,boundary=max(possible)
                if not expand_axis(trial,axis,boundary,amount,fixed):break
                steps.append(dict(axis='x' if axis==0 else 'y',boundary=boundary,added=amount,
                    reason='coupled_return_corridor',group=group['id'],variant=record['variants'][number]))
        if not choices:
            return False
        _,_,number,best,steps=min(choices,key=lambda row:row[:3])
        frame.column_x=list(best.column_x);frame.row_y=list(best.row_y)
        group['coupling']['reservation_variant']=record['variants'][number]
        actions.extend(steps)
    return True


def proposals(par, frame, comps, index, group, options):
    """Ordinary real-net guides; caller verifies and charges every trial."""
    from .placement import _translated, _approach_paths
    record=group.get('coupling',{})
    for _, number, _, target, geometry in _poses(par,frame,comps,index,group,options):
        trial = _translated(frame, geometry, target, options.grid_step)
        guide = trial.passive_module_guides[group['id']]
        guide['spacing']['coupling'] = dict(record, variant=record['variants'][number])
        choices = [_approach_paths(par, trial, index, t, guide['ports'][j], options)
                   for j, t in enumerate(record['host_ports'])]
        for paths in product(*choices):
            candidate = deepcopy(trial)
            for net, path in zip(group['ends'], paths):
                candidate.passive_module_guides[group['id']]['routes'].setdefault(net, []).extend(
                    (a, b) for a, b in path if a != b)
            yield candidate

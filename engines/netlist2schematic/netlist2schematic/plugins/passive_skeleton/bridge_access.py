"""Bounded two-ended module shapes in the existing, immutable active frame.

Hosts are real terminals, not selected device names. Straight and bent series
shapes compete for the same finishing quota and still need the caller's full
static/guide checks. This module never routes or changes electrical topology.
"""
from collections import defaultdict
from copy import deepcopy
from itertools import product
from heapq import nsmallest

from ...routing.routing_rules import check_deadline, canonical_topology
from ...common.sa_geometry import geometry_symbol
from .module_geometry import template
from .placement import _geometry, _point_exit, _translated, _approach_paths, snap
from .terminal_slots import _local_shapes, _shift_rect, _overlap

FLAG = 'NETLIST2SCHEMATIC_RSI_BRIDGE_ACCESS'
VERSION = 'two-ended-module-access-v1'
DIRECTIONS = ((1, 0), (-1, 0), (0, 1), (0, -1))


def _chain(children):
    if len(children) == 1:
        return children[0]
    return dict(kind='series', children=children,
                ends=[children[0]['ends'][0], children[-1]['ends'][1]])


def bent_geometry(par, frame, comps, index, group, first, second, cut, options, *, deadline=None):
    """Compose two series submodules around a real, unbranched internal node."""
    check_deadline(deadline, 'bridge_access_shapes')
    node = group['module']
    if node['kind'] != 'series' or first[0]*second[0]+first[1]*second[1] != 0:
        return None
    children = node['children']
    if not 0 < cut < len(children):
        return None
    halves = [_chain(children[:cut]), _chain(children[cut:])]
    if halves[0]['ends'][1] != halves[1]['ends'][0]:
        return None
    layouts = [template(par, frame, comps, index, tree, direction, options,
                        spacing=group.get('spacing_policy', 'compact'),
                        extra_keepout=group.get('extra_keepout', 0),deadline=deadline)
               for tree, direction in zip(halves, (first, second))]
    if any(layout is None for layout in layouts):
        return None
    a, b = layouts
    # The immutable escapes already belong to the halves. Extra corner space
    # avoids folding their symbol bodies onto each other; no halo is reduced.
    pad = snap(max(options.center_spacing, options.cross_clearance), options.grid_step)
    corner = tuple(a['ports'][1][k]+pad*first[k] for k in (0, 1))
    delta = tuple(corner[k]+pad*second[k]-b['ports'][0][k] for k in (0, 1))
    def move(p):
        check_deadline(deadline, 'bridge_access_shapes')
        return tuple(p[k]+delta[k] for k in (0, 1))
    positions = {**a['positions'], **{i:move(p) for i,p in b['positions'].items()}}
    orientations = {**a['orientations'], **b['orientations']}
    wires = defaultdict(list)
    for net, segments in a['wires'].items():
        check_deadline(deadline, 'bridge_access_shapes')
        wires[net].extend(segments)
    for net, segments in b['wires'].items():
        wires[net].extend((move(p), move(q)) for p,q in segments)
    wires[halves[0]['ends'][1]].extend(((a['ports'][1], corner), (corner, move(b['ports'][0]))))
    boxes = [a['envelope'], _shift_rect(b['envelope'], delta)]
    box = (min(r[0] for r in boxes), min(r[1] for r in boxes),
           max(r[2] for r in boxes), max(r[3] for r in boxes))
    ports = [a['ports'][0], move(b['ports'][1])]
    extent = sum(abs(ports[1][k]-ports[0][k]) for k in (0, 1))
    spacing = dict(a['spacing'], bridge_shape=dict(version=VERSION, kind='series_elbow',
        cut=cut, directions=[list(first), list(second)]))
    check_deadline(deadline, 'bridge_access_shapes')
    return (positions, orientations, 0 if first[0] else 1, extent,
            2*options.halo+max(options.center_spacing, options.cross_clearance), box,
            dict(routes=dict(wires), ports=ports, group=group['id'], spacing=spacing))


def geometries(par, frame, comps, index, group, options, *, deadline=None):
    for direction in DIRECTIONS:
        check_deadline(deadline, 'bridge_access_shapes')
        try:
            geo = _geometry(par, frame, comps, index, group, direction, options,deadline=deadline)
        except ValueError as error:
            if str(error) != 'A passive module has no compatible legal orientation':
                raise
            continue
        geo[6]['spacing']['bridge_shape'] = dict(version=VERSION, kind='straight')
        yield geo
    node = group['module']
    if node['kind'] == 'series':
        # At most two topology-derived cuts. Large composite paths do not
        # multiply the fixed finishing budget or get split into loose parts.
        for cut in sorted({1, len(node['children'])-1}):
            for first in DIRECTIONS:
                for second in DIRECTIONS:
                    check_deadline(deadline, 'bridge_access_shapes')
                    if first[0]*second[0]+first[1]*second[1]:
                        continue
                    geo = bent_geometry(par, frame, comps, index, group, first, second, cut, options,
                                        deadline=deadline)
                    if geo is not None:
                        yield geo


def host_exits(par, frame, index, group, options):
    return [sorted(((tuple(_point_exit(par, frame, index, t, options)), tuple(t))
                    for t in group['anchors'][net]), key=lambda item:item[0])
            for net in group['ends']]


def nearest_pairs(ends, deadline):
    def bounded_pairs():
        for pair in product(*ends):
            check_deadline(deadline, 'bridge_access_host_pairs')
            yield pair
    return nsmallest(4, bounded_pairs(), key=lambda pair:(
        sum(abs(pair[0][0][k]-pair[1][0][k]) for k in (0, 1)), pair[0][0], pair[1][0]))


def alternatives(par, frame, comps, nets, index, group, options, scene, channels, deadline):
    if group['role'] != 'bridge' or not all(group['anchors'][n] for n in group['ends']):
        return
    group = deepcopy(group)
    saved = frame.passive_module_guides[group['id']].get('spacing', {})
    group['spacing_policy'] = saved.get('policy', group.get('spacing_policy', 'compact'))
    group['extra_keepout'] = saved.get('extra_keepout', group.get('extra_keepout', 0))
    ends = host_exits(par, frame, index, group, options)
    # Nearest pairs and node medians generate positions. Every actual host is
    # retained when choosing access contacts; a multi-terminal node is not
    # mistaken for one arbitrarily selected MOS pin.
    pairs = nearest_pairs(ends, deadline)
    median_points = [tuple(sorted(p[k] for p,t in hosts)[len(hosts)//2] for k in (0, 1))
                     for hosts in ends]
    own = {index[n] for n in group['members']}
    obstacles = [r for i,r in scene.body_rects if i not in own]
    obstacles += [r for k,(_,r) in enumerate(scene.marker_rects) if scene.marker_components[k] not in own]
    queue = []
    for number, geo in enumerate(geometries(par, frame, comps, index, group, options,deadline=deadline)):
        check_deadline(deadline, 'bridge_access_shapes')
        ports = geo[6]['ports']
        bodies = _local_shapes(par, comps, geo, options)[0]
        targets = set()
        for points in [tuple(item[0] for item in pair) for pair in pairs]+[median_points]:
            translations = [tuple(points[j][k]-ports[j][k] for k in (0, 1)) for j in (0, 1)]
            # Mixed endpoint coordinates expose inner L-shaped corridors.
            for x,y in product((translations[0][0], translations[1][0], sum(t[0] for t in translations)/2),
                               (translations[0][1], translations[1][1], sum(t[1] for t in translations)/2)):
                targets.add((snap(x, options.grid_step), snap(y, options.grid_step)))
        from .module_alternatives import _bridge_targets
        for pair in pairs:
            targets.update(_bridge_targets(frame, index, group, geo,
                [item[0] for item in pair], scene, options, local_bodies=bodies, deadline=deadline))
        for target in sorted(targets):
            check_deadline(deadline, 'bridge_access_targets')
            moved = [_shift_rect(body, target) for body in bodies]
            if any(_overlap(body, obstacle) for body in moved for obstacle in obstacles):
                continue
            contacts = [min(hosts, key=lambda item:(sum(abs(target[k]+ports[j][k]-item[0][k])
                         for k in (0, 1)), item[0])) for j,hosts in enumerate(ends)]
            absolute_ports = [tuple(target[k]+p[k] for k in (0, 1)) for p in ports]
            routes = {net:[(tuple(a[k]+target[k] for k in (0,1)),
                           tuple(b[k]+target[k] for k in (0,1))) for a,b in ss]
                      for net,ss in geo[6]['routes'].items()}
            # Match the existing estimator's wire/bend units before spending
            # its four-legal-position quota. Exact conflicts are checked later.
            for j in (0,1):
                access = list(_approach_paths(par, frame, index, contacts[j][1], absolute_ports[j], options))
                def path_cost(path):
                    return sum(abs(a[0]-b[0])+abs(a[1]-b[1]) for a,b in path)+options.bend_cost*max(0,len(path)-1)
                if access:
                    routes.setdefault(group['ends'][j], []).extend(min(access, key=path_cost))
            length = bends = extension = 0
            for segments in routes.values():
                topology = canonical_topology(segments, deadline=deadline)
                length += sum(abs(a[0]-b[0])+abs(a[1]-b[1]) for a,b in topology['runs'])
                for p, neighbors in topology['adjacency'].items():
                    if len(neighbors)==2:
                        a,b=tuple(neighbors)
                        bends += (a[0]==p[0]) != (b[0]==p[0])
            def hpwl(points):
                return sum(max(p[k] for p in points)-min(p[k] for p in points) for k in (0,1))
            for net in group['ends']:
                hosts=[frame.pin_world(index[n],pin) for n,pin in group['anchors'][net]]
                guests=[]
                for n,pin in group['boundary_ports'][net]:
                    i=index[n]
                    offset=par.pin_pos(geometry_symbol(comps[i]),geo[1][i],pin)
                    guests.append(tuple(target[k]+geo[0][i][k]+offset[k] for k in (0,1)))
                extension += hpwl(hosts+guests)-hpwl(hosts)
            # Break ties by all-host distance and geometry, never identifiers.
            spread = sum(abs(target[k]+ports[j][k]-p[k]) for j,hosts in enumerate(ends)
                         for p,t in hosts for k in (0, 1))/sum(map(len, ends))
            queue.append((length+options.bend_cost*bends+extension, spread, target, number, geo, contacts))
    seen = set()
    for _,_,target,_,geo,contacts in sorted(queue, key=lambda item:item[:4]):
        check_deadline(deadline, 'bridge_access_trials')
        trial = _translated(frame, geo, target, options.grid_step)
        key = tuple((trial.pos_of(i), trial.orient[i]) for i in sorted(own))
        if key in seen:
            continue
        seen.add(key)
        guide = trial.passive_module_guides[group['id']]
        paths = [_approach_paths(par, trial, index, contacts[j][1], guide['ports'][j], options)
                 for j in (0, 1)]
        for pair in product(*paths):
            if any(not scene.body_allowed(group['ends'][j], a, b, i, rect)
                   for j,path in enumerate(pair) for a,b in path
                   for i,rect in scene.body_rects if i not in own):
                continue
            candidate = deepcopy(trial)
            for j,path in enumerate(pair):
                candidate.passive_module_guides[group['id']]['routes'].setdefault(group['ends'][j], []).extend(
                    (a,b) for a,b in path if a != b)
            yield candidate

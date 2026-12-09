"""Bounded atomic placement of a single real multiport passive junction.

Only star trees with unique external roles are supported. A control arm fixes
the local frame; other unbranched arms keep their real order and diverge from
the actual common node. Cycles and additional internal junctions are excluded.
"""
from copy import deepcopy
from hashlib import sha256
from itertools import permutations
from math import ceil
import os
from time import perf_counter

from ...common.passive_coordinates import PASSIVE
from ...recognition.transistor_topology import CONTROLS, CHANNELS
from ...routing.routing_rules import check_deadline
from ...routing.orthogonal_router import RoutingFailure
from ..preflight.placement_preflight import _fixed, _wire_estimate, _static_faults
from ..passive_embedding.passive_embedding import VECTORS
from .modules import _node
from .placement import _geometry, _translated, _point_exit, _guest_guards
from .module_connections import check_guides
from .module_alternatives import frame_preserved

VERSION='single-passive-junction-v1'


def discover(par, plan, comps, nets):
    parts={c['id']:c for c in comps}
    relations,skipped=[],[]
    for island in plan.get('skipped',()):
        if island.get('reason')!='closed_or_multiport_passive_module' or len(island.get('ports',()))<3:
            continue
        own=set(island['members']);ports=set(island['ports'])
        if any(parts[n]['symbol'] not in PASSIVE for n in own):
            continue
        internal={net for n in own for net in parts[n]['nodes'].values()}-ports
        junctions=[net for net in internal if len(nets[net])>2]
        if len(junctions)!=1 or len(nets[junctions[0]]) not in (3,4):
            skipped.append(dict(members=sorted(own),reason='requires_single_three_or_four_arm_junction'))
            continue
        hub=junctions[0];arms=[];covered=set()
        for name,_ in nets[hub]:
            current=hub;visited=set();leaves=[]
            while name in own and name not in visited and name not in covered:
                part=parts[name];ends=list(part['nodes'].values())
                if len(ends)!=2 or len(set(ends))!=2 or current not in ends:
                    break
                other=next(n for n in ends if n!=current)
                visited.add(name)
                leaves.append(dict(kind='part',device=name,symbol=part['symbol'],
                    ends=[current,other],pins=deepcopy(part['nodes'])))
                if other in ports:
                    hosts=[list(t) for t in nets[other] if t[0] not in own]
                    marker=par.power_marker_sym(other)
                    if marker:
                        kind='rail';host=None
                    elif hosts and sum(parts[n]['symbol'] not in PASSIVE for n,_ in hosts)==1:
                        # A tapped conduction node still has one active role.
                        # Preserve all passive taps in anchors and in the net;
                        # they neither become hosts nor disappear from scoring.
                        host=next(t for t in hosts if parts[t[0]]['symbol'] not in PASSIVE)
                        symbol=parts[host[0]]['symbol']
                        kind=('control' if host[1]==CONTROLS.get(symbol) else
                              'channel' if host[1] in CHANNELS.get(symbol,()) else 'ambiguous')
                    elif not hosts and len(nets[other])==1:
                        kind='open';host=None
                    else:
                        kind='ambiguous';host=None
                    if kind=='ambiguous':
                        break
                    tree=leaves[0] if len(leaves)==1 else _node('series',(hub,other),leaves)
                    arms.append(dict(id='junction-'+sha256(repr((hub,other,sorted(visited))).encode()).hexdigest()[:16],
                        members=sorted(visited),ends=[hub,other],module=tree,kind=kind,host=host,
                        anchors={hub:[],other:hosts if not marker else []},marker=marker))
                    covered.update(visited)
                    break
                if other==hub or len(nets[other])!=2:
                    break
                following=[n for n,_ in nets[other] if n!=name]
                if len(following)!=1:
                    break
                current,name=other,following[0]
        controls=[a for a in arms if a['kind']=='control']
        if (covered!=own or len(arms)!=len(ports) or len(controls)!=1
                or not any(a['kind']=='channel' for a in arms)
                or sum(a['kind']=='open' for a in arms)>1):
            skipped.append(dict(members=sorted(own),reason='ambiguous_or_incomplete_external_roles'))
            continue
        relations.append(dict(junction=hub,members=sorted(own),arms=arms,control=controls[0]['id'],
            evidence='single_real_junction_unique_control_and_conduction_anchors'))
    return relations,skipped


def proposals(par,frame,comps,index,relation,options,deadline):
    control=next(a for a in relation['arms'] if a['id']==relation['control'])
    outward=VECTORS[frame.pin_dir(index[control['host'][0]],control['host'][1])]
    inward=tuple(-v for v in outward)
    geo=_geometry(par,frame,comps,index,control,inward,options)
    point=_point_exit(par,frame,index,control['host'],options)
    other=[a for a in relation['arms'] if a is not control]
    # Role and real port coordinates determine priority; IDs only identify data.
    other.sort(key=lambda a:(a['kind'],tuple(frame.pin_world(index[a['host'][0]],a['host'][1]))
                            if a['host'] else (0.,0.),a['marker'] or ''))
    directions=[v for v in ((1,0),(-1,0),(0,1),(0,-1)) if v!=inward]
    queue=[]
    # A straight template reserves room along its own axis. Orthogonal arms
    # also need a common empty corner, otherwise their body halos can overlap.
    geometries={(a['id'],v):_geometry(par,frame,comps,index,a,v,options) for a in other for v in directions}
    width=max(max(abs(g[5][1-g[2]]),abs(g[5][3-g[2]])) for g in [geo,*geometries.values()])
    keepout=ceil(max(options.cross_clearance,width+options.halo+options.grid_step)/options.grid_step)*options.grid_step
    def place_arm(state,arm,geometry,hub,direction):
        target=tuple(hub[k]+direction[k]*keepout for k in (0,1))
        state=_translated(state,geometry,target,options.grid_step)
        guide=state.passive_module_guides[arm['id']]
        segment=(hub,guide['ports'][0])
        guide['routes'].setdefault(relation['junction'],[]).append(segment)
        guide['internal_routes'].setdefault(relation['junction'],[]).append(segment)
        return state
    for gap in (options.grid_step,options.cross_clearance,2*options.cross_clearance):
        hub=tuple(point[k]+outward[k]*(gap+keepout)-geo[6]['ports'][1][k] for k in (0,1))
        for axes in permutations(directions,len(other)):
            check_deadline(deadline,'passive junction proposals')
            if any(a['kind']=='rail' and direction!=(0,1 if a['marker'] in ('ground','vee-port') else -1)
                   for a,direction in zip(other,axes)):
                continue
            trial=place_arm(frame,control,geo,hub,inward)
            for arm,direction in zip(other,axes):
                geometry=geometries[(arm['id'],direction)]
                trial=place_arm(trial,arm,geometry,hub,direction)
            queue.append((_wire_estimate(trial,comps_to_nets(comps),index,par),
                          tuple(sorted(trial.pos_of(index[n]) for n in relation['members'])),trial))
    seen=set()
    for _,_,trial in sorted(queue,key=lambda item:item[:2]):
        identity=tuple((trial.pos_of(index[n]),trial.orient[index[n]]) for n in relation['members'])
        if identity not in seen:
            seen.add(identity)
            yield trial


def comps_to_nets(comps):
    from .placement import comps_to_nets as convert
    return convert(comps)


def refine(par,placement,comps,nets,index,plan,options,*,deadline,max_trials=24):
    if os.environ.get('NETLIST2SCHEMATIC_RSI_ATTACHMENTS','off')!='junction-arms':
        return placement,None
    relations,skipped=discover(par,plan,comps,nets)
    report=dict(version=VERSION,relations=relations,skipped=skipped,applied=False,actions=[],
        trials=0,rejections={},stop_reason='no_supported_junction',active_frame_preserved=True)
    current=placement;fixed=_fixed(placement,comps);start=perf_counter()
    try:
        for relation in sorted(relations,key=lambda r:tuple(sorted(placement.pin_world(index[a['host'][0]],a['host'][1])
                for a in r['arms'] if a['host']))):
            check_deadline(deadline,'passive junction')
            own={index[n] for n in relation['members']}
            if own & fixed:
                report['skipped'].append(dict(members=relation['members'],reason='fixed_guest'))
                continue
            before=_wire_estimate(current,nets,index,par)
            base=deepcopy(current)
            if not hasattr(base,'passive_local_offsets'):
                base.passive_local_offsets=[[0.,0.] for _ in comps]
            base.terminal_orientation_ids=set(getattr(base,'terminal_orientation_ids',())) | own
            best,best_cost=current,before
            for trial in proposals(par,base,comps,index,relation,options,deadline):
                check_deadline(deadline,'passive junction trial')
                if report['trials']>=max_trials:
                    report['stop_reason']='trial_budget';break
                report['trials']+=1
                cost=_wire_estimate(trial,nets,index,par)
                reason=None
                if cost>=best_cost-1e-8:
                    reason='estimated_length_guard'
                elif not frame_preserved(current,trial,own) or not _guest_guards(par,trial,comps,index,relation['arms']):
                    reason='frame_or_leaf_guard'
                else:
                    faults=_static_faults(par,trial,nets,index,options,deadline)
                    if faults['count'] or faults['hard'] or check_guides(par,trial,nets,index,options,deadline):
                        reason='static_geometry'
                if reason:
                    report['rejections'][reason]=report['rejections'].get(reason,0)+1
                    continue
                check_deadline(deadline,'passive junction validated')
                # Partial multiport networks never become prevalidated routing.
                for arm in relation['arms']:
                    trial.passive_module_guides.pop(arm['id'])
                best,best_cost=trial,cost
            if best is not current:
                current=best;report['applied']=True
                report['actions'].append(dict(members=relation['members'],junction=relation['junction'],
                    before_estimate=before,after_estimate=best_cost,
                    positions={n:list(best.pos_of(index[n])) for n in relation['members']}))
            if report['stop_reason']=='trial_budget':break
        else:
            report['stop_reason']='completed' if relations else 'no_supported_junction'
    except RoutingFailure as error:
        if error.diagnostics.get('reason')!='quality_time_budget':raise
        report['stop_reason']='time_budget'
    report['elapsed_seconds']=perf_counter()-start
    return current,report

"""Freeze conservative research relations from round-zero topology evidence.

This measurement adapter never reads a candidate, GT coordinates or quality
scores. It does not infer functional regions from a bounding box. Unresolved
region/attachment roles remain unknown in the frozen evaluator.
"""
from __future__ import annotations
import argparse
from collections import defaultdict
from itertools import combinations
from pathlib import Path
import sys

from rsi_experiment import digest, file_hash, read, save

VERSION = 'topology-only-measurement-adapter-v2'
ACTIVE = {'nmos', 'pmos', 'npn', 'pnp'}


def inventory(document, evidence, power_nets):
    devices = {c['id']: {'kind': c['symbol'], 'nodes': c['nodes']} for c in document['components']}
    active = {n for n,d in devices.items() if d['kind'] in ACTIVE}
    incidence = defaultdict(list)
    for name,d in devices.items():
        for pin,net in d['nodes'].items(): incidence[net].append((name,pin))
    ref = lambda item: item[0]+'.'+item[1]
    axis = lambda pin: 'horizontal' if pin in ('G','B') else 'vertical'
    def ports(name):
        return ('D','G','S') if devices[name]['kind'] in ('nmos','pmos') else ('C','B','E')
    def identity(kind, members):
        return kind+':'+digest(sorted(members))[:16]

    leaves, unresolved, pairs = [], [], set()
    for s in evidence['structures']:
        if s['kind'] not in ('differential_pair','current_mirror','cross_coupled'):
            continue
        names = sorted(s['devices'])
        if len(names)!=2 or any(n not in active for n in names):
            unresolved.append({'id':s['id'], 'reason':'not a unique two-device leaf'});continue
        a,b=names; ap,bp=ports(a),ports(b); an,bn=devices[a]['nodes'],devices[b]['nodes']
        same_type=devices[a]['kind']==devices[b]['kind']
        tail=s.get('roles',{}).get('tail',[])
        if s['kind']=='differential_pair':
            tails=[n for n in tail if n in devices and an[ap[2]] in devices[n]['nodes'].values()]
            source_members=[n for n,p in incidence[an[ap[2]]] if n in active and p==ports(n)[2]]
            ok=(same_type and an[ap[2]]==bn[bp[2]] and an[ap[2]] not in power_nets
                and an[ap[1]]!=bn[bp[1]] and an[ap[0]]!=bn[bp[0]] and bool(tails)
                and set(source_members)==set(names))
        elif s['kind']=='current_mirror':
            ok=(same_type and an[ap[2]]==bn[bp[2]] and an[ap[1]]==bn[bp[1]]
                and (an[ap[0]]==an[ap[1]] or bn[bp[0]]==bn[bp[1]]))
        else:
            ok=(same_type and an[ap[1]]==bn[bp[0]] and bn[bp[1]]==an[ap[0]]
                and an[ap[0]]!=bn[bp[0]])
        if not ok:
            unresolved.append({'id':s['id'],'reason':'frozen role failed port evidence audit'});continue
        pair=tuple(names)
        if pair in pairs: continue
        pairs.add(pair)
        allowed=set(tail) & set(devices)
        connected={net for n in names for net in devices[n]['nodes'].values()}-set(power_nets)
        independent=[n for n,d in devices.items() if n not in names and n not in allowed
                     and not connected.intersection(d['nodes'].values())]
        leaves.append(dict(id=identity('leaf',names),members=names,allowed_members=sorted(allowed),
            independent_members=sorted(independent),evidence=s['kind']+': verified real ports'))

    alignment=[]
    for net,members in sorted(incidence.items()):
        # A fork, gate feedback or passive branch does not establish a unique
        # coaxial conduction obligation merely because two pins share a net.
        if net in power_nets or len(members)!=2: continue
        (a,pa),(b,pb)=members
        if a==b or a not in active or b not in active: continue
        qa,qb=ports(a),ports(b)
        if pa not in (qa[0],qa[2]) or pb not in (qb[0],qb[2]): continue
        if pa==qa[2] and pb==qb[2]: continue  # Common tail, not series.
        if pa==qa[0] and pb==qb[0] and devices[a]['kind']==devices[b]['kind']: continue
        alignment.append(dict(id=identity('axis',[ref(m) for m in members]),a=ref(members[0]),
            b=ref(members[1]),evidence='unique direct conduction net; no other visible port'))

    orders=[]
    for left,right in combinations(alignment,2):
        ends=[[left['a'],left['b']],[right['a'],right['b']]]
        if len({p.rsplit('.',1)[0] for e in ends for p in e})!=4:continue
        for flip in (False,True):
            second=ends[1][::-1] if flip else ends[1]
            upper=tuple(sorted([ends[0][0].rsplit('.',1)[0],second[0].rsplit('.',1)[0]]))
            lower=tuple(sorted([ends[0][1].rsplit('.',1)[0],second[1].rsplit('.',1)[0]]))
            if upper in pairs and lower in pairs:
                ps=[ends[0][0],second[0],ends[0][1],second[1]]
                orders.append(dict(id=identity('order',ps),pins=ps,evidence='two confirmed pairs joined by unique conduction nets'))
                break

    attachments={n for n,d in devices.items() if len(d['nodes'])==2 and n not in active}
    terminal=[]; parallel=[]
    for name in sorted(attachments):
        hosts=[]
        for pin,net in devices[name]['nodes'].items():
            others=[m for m in incidence[net] if m[0]!=name]
            if net not in power_nets and len(incidence[net])==2 and len(others)==1 and others[0][0] in active:
                hosts.append((pin,others[0]))
        if len(hosts)==1:
            pin,host=hosts[0]
            terminal.append(dict(id=identity('terminal',[name,ref(host)]),host=ref(host),
                attachment=name+'.'+pin,axis=axis(host[1]),evidence='one exclusive active port'))
    groups=defaultdict(list)
    for name in sorted(attachments):
        nodes=set(devices[name]['nodes'].values())
        if len(nodes)==2:groups[tuple(sorted(nodes))].append(name)
    for nodes,names in groups.items():
        if len(names)>1:
            parallel.append(dict(id=identity('parallel',names),members=names,
                same_net_pins=[n+'.'+next(p for p,v in devices[n]['nodes'].items() if v==nodes[0]) for n in names],
                evidence='exact same two nets; arrangement axis unresolved'))

    # Functional regions, complete chains and attachment ownership cannot be
    # certified from these small predicates. Null prevents automatic promotion.
    if len(active)>=4:
        unresolved.append({'category':'regions','reason':'functional-region ownership not independently audited'})
    if attachments:unresolved.append({'category':'series','reason':'chain endpoint roles/axis not independently audited'})
    if parallel:unresolved.append({'category':'parallel','reason':'parallel topology does not specify horizontal or vertical arrangement'})
    return dict(format='schematic-relations-v1', topology_hash=digest(devices),
        evidence_source='frozen round-zero topology plus explicit port predicates; no positions',
        regions=[] if len(active)<4 else None,
        leaf_pairs=None if any(x.get('id') for x in unresolved) else sorted(leaves,key=lambda r:r['id']),
        alignment=sorted(alignment,key=lambda r:r['id']), order=sorted(orders,key=lambda r:r['id']),
        series=None if attachments else [], parallel=None if parallel else [], terminal=terminal,
        signal_nets=sorted(set(incidence)-set(power_nets)),
        audit=dict(version=VERSION,mode='conservative_partial',unresolved=unresolved,
                   verified_leaf_relations=leaves,parallel_groups=parallel,
                   not_a_full_functional_recognition_accuracy_claim=True))


def main():
    p=argparse.ArgumentParser(__doc__);p.add_argument('--experiment',type=Path,required=True)
    args=p.parse_args();root=args.experiment;protocol=read(root/'protocol.json')
    destination=root/'measurement-relations-v2'
    if destination.exists():raise ValueError('Frozen measurement inventory already exists; never overwrite')
    sys.path.insert(0,protocol['baseline_engine'])
    from netlist2schematic.netlist.netlist_core import to_document
    from netlist2schematic.layout import place_and_route as par
    records={}
    for path in sorted((root/'relations').glob('*.json')):
        if file_hash(path)!=protocol['relations_sha256'].get(path.name):
            raise ValueError('Original topology evidence changed: '+path.name)
        evidence=read(path);doc=to_document(evidence['devices'])
        records[path.name]=inventory(doc,evidence,{n for n in doc['nets'] if par.power_marker_sym(n)})
    destination.mkdir()
    for name,value in records.items():save(destination/name,value)
    adapter=destination/'adapter-source.py'
    adapter.write_bytes(Path(__file__).read_bytes())
    evaluator=Path(protocol['evaluator']);base=evaluator.parent.parent
    files=[evaluator,evaluator.with_name('decision.py'),base/'step14-multiobjective/evaluate.py',
        base/'step15-supplement-analysis/core_interference.py',base/'step07-role-aware/measure_regions.py',
        base/'step08-wire-tracing/measure_wires.py',adapter]
    save(destination/'manifest.json',dict(version=VERSION,source_protocol_sha256=file_hash(root/'protocol.json'),
        source_evidence={p.name:file_hash(p) for p in sorted((root/'relations').glob('*.json'))},
        relations={name:file_hash(destination/name) for name in records},
        evaluator_files={str(p.resolve()):file_hash(p) for p in files}))
    print('Frozen',len(records),'partial inventories; unresolved roles remain unknown')


if __name__=='__main__':main()

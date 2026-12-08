"""Freeze topology-selected supplements before running continuation strategies."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

from rsi_experiment import digest, family_groups, file_hash, read, save
from rsi_bridge_supplement import loaded_inline_candidate


def signal_groups(par, doc):
    adjacency={c['id']:set() for c in doc['components']}
    for net,terminals in doc['nets'].items():
        if par.power_marker_sym(net):continue
        names={t[0] for t in terminals}
        for name in names:adjacency[name].update(names-{name})
    unseen=set(adjacency);groups=[]
    while unseen:
        todo=[min(unseen)];group=set()
        while todo:
            name=todo.pop()
            if name in group:continue
            group.add(name);todo.extend(adjacency[name]-group)
        unseen-=group;groups.append(sorted(group))
    return groups


def main():
    parser=argparse.ArgumentParser(__doc__)
    parser.add_argument('--experiment',type=Path,required=True)
    parser.add_argument('--dataset',type=Path,required=True)
    parser.add_argument('--problem',choices=('inline','islands'),required=True)
    args=parser.parse_args();engine=Path(__file__).resolve().parents[1]
    sys.path[:0]=[str(engine),str(args.dataset/'tools')]
    from collect import audit_export,topology
    from catalog import fetch
    from tests.test_series_alignment import PAR
    from netlist2schematic.netlist.netlist_core import to_document
    from netlist2schematic.recognition.circuit_structures import analyze_structures
    from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
    dest=args.experiment/'layout-continuation'/('supplement-'+args.problem)
    if (dest/'selection-plan.json').exists():raise ValueError('Selection is already frozen; do not restart silently')
    dest.mkdir(parents=True,exist_ok=True)
    manifest=read(args.dataset/'manifest.json');protocol=read(args.experiment/'protocol.json')
    sources={c['source_id'] for c in manifest['cases']}
    for path in args.experiment.glob('layout-followup/*/manifest.json'):
        sources.update(c['source_id'] for c in read(path).get('cases',[]))
    inventories={p.stem:read(p)['devices'] for p in (args.experiment/'relations').glob('*.json')}
    entries={e['id']:e for p in (args.dataset/'provenance').glob('catalog-*.json') for e in read(p)['entries']}
    eligible=[e for e in entries.values() if e['id'] not in sources and 3<=e.get('componentCount',0)<=20]
    words=r'cascode|low.noise|LNA|induct|degenerat|RF' if args.problem=='inline' else r'filter|resonan|passive|RLC|impedance|matching|tank|ladder'
    ranked=sorted(eligible,key=lambda e:(not bool(re.search(words,e['name'],re.I)),digest([args.problem+'-continuation-v1',e['id']])))[:128]
    quotas=Counter(problem_case=2,counterexample=2)
    save(dest/'selection-plan.json',dict(problem=args.problem,quotas=dict(quotas),ranked=[e['id'] for e in ranked],
        keyword_priority=words,max_downloads=128,main_sha256=file_hash(args.dataset/'manifest.json'),
        note='No optimizer outcomes used; second qualifying problem case is transfer, first is development'))
    caches={}
    for path in args.experiment.glob('layout-followup/*/download-cache/*/download.json'):caches.setdefault(path.parent.name,path.parent)
    screen=args.dataset.parent/(args.dataset.name+'-screening-cache')
    for path in screen.glob('*/download.json'):caches.setdefault(path.parent.name,path.parent)
    command=[r'D:\auto-canvas-huyangc\.local\preview\runtime\node.exe',str(args.dataset/'tools/gallery_abstract_export.mjs'),
        'serve',str(args.dataset),str(args.dataset/'runtime'),str(args.dataset/'runtime/abstract-api.mjs')]
    counts=Counter();selected=[];excluded=[]
    with (dest/'export.log').open('w',encoding='utf-8') as log:
        node=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=log,text=True,
            encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        try:
            for entry in ranked:
                identifier=entry['id'];folder=dest/'download-cache'/identifier;folder.mkdir(parents=True,exist_ok=True)
                try:
                    old=caches.get(identifier)
                    for name in ('download.json','abstract-export.json'):
                        if old and (old/name).exists():shutil.copy2(old/name,folder/name)
                    if not (folder/'download.json').exists():
                        (folder/'download.json').write_bytes(fetch('https://analog-canvas.tokenzhang.com/api/gallery/'+identifier+'?download=1'))
                    download=read(folder/'download.json')
                    if download['entry']['previewRevision']!=entry['previewRevision']:raise ValueError('catalog_revision_changed')
                    (folder/'project.json').write_text(download['projectText'],encoding='utf-8')
                    if not (folder/'abstract-export.json').exists():
                        node.stdin.write(json.dumps({'input':str(folder/'project.json')})+'\n');node.stdin.flush()
                        save(folder/'abstract-export.json',json.loads(node.stdout.readline()))
                    export=read(folder/'abstract-export.json')
                    if export.get('netlist'):(folder/'input.cir').write_text(export['netlist'],encoding='utf-8')
                    devices,audit=audit_export(export,folder/'input.cir')
                    if not 1<=len(devices)<=20:raise ValueError('outside_size_limit')
                    doc=to_document(devices);plan=compile_plan(PAR,devices,doc['components'],doc['nets'],analyze_structures(devices))
                    if args.problem=='inline':
                        positive=loaded_inline_candidate(plan,devices,doc['components'])
                        control=any(g['role']=='bridge' for g in plan['groups'])
                    else:
                        pure=all(d['cls'] in ('PASSIVE','VSRC','ISRC') for d in devices.values())
                        groups=signal_groups(PAR,doc)
                        positive=pure and len(groups)>1 and all(len(g)>=2 for g in groups)
                        control=pure and len(groups)==1
                    role='problem_case' if positive else 'counterexample' if control else None
                    if role is None:raise ValueError('outside_topology_strata')
                    if counts[role]>=quotas[role]:raise ValueError('stratum_full')
                    tag=('T-' if args.problem=='inline' else 'N-')+identifier;inventories[tag]=devices
                    row=dict(tag=tag,source_id=identifier,role=role,device_count=len(devices),cell=export['cell'],
                        source=str(folder/'input.cir'),topology_hash=topology(devices)[0])
                    families,_=family_groups([*manifest['cases'],*selected,row],inventories)
                    if any(tag in g and len(g)>1 for g in families):raise ValueError('near_family_overlap')
                    save(folder/'input-audit.json',audit);save(folder/'module-plan.json',plan)
                    row['use']='unseen_transfer' if role=='problem_case' and counts[role] else 'development' if positive else 'counterexample'
                    counts[role]+=1;selected.append(row);print('SELECT',tag,role,row['use'],flush=True)
                except (ValueError,KeyError,OSError) as error:
                    excluded.append(dict(id=identifier,reason=str(error)[:400]))
                save(dest/'selection-progress.json',dict(cases=selected,excluded=excluded))
                if counts==quotas:break
        finally:
            node.stdin.close();node.wait(timeout=15)
    for row in selected:
        origin=Path(row['source']).parent;folder=dest/row['tag'];folder.mkdir()
        for name in ('input.cir','download.json','project.json','abstract-export.json','input-audit.json','module-plan.json'):
            shutil.copy2(origin/name,folder/name)
        entry=read(folder/'download.json')['entry']
        preview='https://analog-canvas.tokenzhang.com/api/gallery/'+row['source_id']+'/preview.svg?v='+entry['previewRevision']+'&render=formula-label-v5'
        (folder/'gt.svg').write_bytes(fetch(preview))
        row.update(folder=row['tag'],source=str(folder/'input.cir'),sha256=file_hash(folder/'input.cir'),title=entry['name'],
            source_url='https://analog-canvas.tokenzhang.com/?entry='+row['source_id'],preview_url=preview,
            size_bin='01-05' if row['device_count']<=5 else '06-10' if row['device_count']<=10 else '11-15' if row['device_count']<=15 else '16-20')
        row['files']={p.name:file_hash(p) for p in sorted(folder.iterdir()) if p.is_file()}
    save(dest/'manifest.json',dict(format='n2s-rsi-continuation-supplement-v1',problem=args.problem,cases=selected,excluded=excluded,
        main_manifest_sha256=protocol['manifest_sha256'],split_sha256=protocol['split_sha256'],
        selection_plan_sha256=file_hash(dest/'selection-plan.json'),complete_quotas=counts==quotas,
        collector_sha256=file_hash(__file__),outcome_blind=True))
    print('FROZEN',dict(counts),'complete_quotas=',counts==quotas,flush=True)


if __name__=='__main__':main()

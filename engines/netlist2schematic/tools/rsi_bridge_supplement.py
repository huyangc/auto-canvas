"""Freeze outcome-blind two-terminal bridge examples before layout changes."""
import argparse
from collections import Counter
import json
from pathlib import Path
import shutil
import subprocess
import sys

from rsi_experiment import digest, file_hash, read, save, family_groups


def main():
    p = argparse.ArgumentParser(__doc__)
    p.add_argument('--experiment', required=True, type=Path)
    p.add_argument('--dataset', required=True, type=Path)
    p.add_argument('--engine', required=True, type=Path)
    args = p.parse_args()
    dest = args.experiment/'layout-followup'/'bridge-supplement'
    if (dest/'manifest.json').exists():
        raise ValueError('Supplement already frozen')
    dest.mkdir(parents=True, exist_ok=True)
    sys.path[:0] = [str(args.engine), str(args.dataset/'tools')]
    from collect import audit_export, topology
    from catalog import fetch
    from tests.test_series_alignment import PAR
    from netlist2schematic.netlist.netlist_core import to_document
    from netlist2schematic.recognition.circuit_structures import analyze_structures
    from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
    manifest = read(args.dataset/'manifest.json')
    sources = {c['source_id'] for c in manifest['cases']}
    for old in args.experiment.glob('supplement-round*/manifest.json'):
        sources.update(c['source_id'] for c in read(old)['cases'])
    inventories = {p.stem:read(p)['devices'] for p in (args.experiment/'relations').glob('*.json')}
    entries = {e['id']:e for p in (args.dataset/'provenance').glob('catalog-*.json') for e in read(p)['entries']}
    ranked = sorted((e for e in entries.values() if e['id'] not in sources
        and 3 <= e.get('componentCount',0) <= 20),
        key=lambda e:digest(['bridge-layout-v1',e['id']]))
    for old in ('selection-plan','selection-progress'):
        path=dest/(old+'.json')
        if path.exists() and not (dest/(old+'-v1.json')).exists():
            shutil.copy2(path,dest/(old+'-v1.json'))
    save(dest/'selection-plan.json', dict(version=2,
        mechanism='Two-ended series/parallel module cannot find a collision-free slot; old failure search repeats one-axis poses',
        retrieval='all archived catalog names; final eligibility uses topology only',
        revision_reason='Initial 64 keyword results contained no eligible multi-device bridge; broadened to all two-ended bridges, before any optimizer execution',
        quotas=dict(bridge_module=3, terminal_counterexample=1),
        max_downloads=256, ranked=[e['id'] for e in ranked],
        main_sha256=file_hash(args.dataset/'manifest.json')))
    command = [r'D:\auto-canvas-huyangc\.local\preview\runtime\node.exe',
        str(args.dataset/'tools/gallery_abstract_export.mjs'),'serve',str(args.dataset),
        str(args.dataset/'runtime'),str(args.dataset/'runtime/abstract-api.mjs')]
    counts, selected, excluded = Counter(), [], []
    cache = dest/'download-cache'; cache.mkdir(exist_ok=True)
    with (dest/'export.log').open('w',encoding='utf-8') as log:
        node = subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=log,
            text=True,encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        try:
            for entry in ranked[:256]:
                identifier = entry['id']; folder = cache/identifier; folder.mkdir(exist_ok=True)
                try:
                    if not (folder/'download.json').exists():
                        (folder/'download.json').write_bytes(fetch('https://analog-canvas.tokenzhang.com/api/gallery/'+identifier+'?download=1'))
                    download = read(folder/'download.json')
                    if download['entry']['previewRevision'] != entry['previewRevision']:
                        raise ValueError('catalog_revision_changed')
                    (folder/'project.json').write_text(download['projectText'],encoding='utf-8')
                    if not (folder/'abstract-export.json').exists():
                        node.stdin.write(json.dumps({'input':str(folder/'project.json')})+'\n'); node.stdin.flush()
                        save(folder/'abstract-export.json',json.loads(node.stdout.readline()))
                    export = read(folder/'abstract-export.json')
                    if export.get('netlist'):
                        (folder/'input.cir').write_text(export['netlist'],encoding='utf-8')
                    devices, audit = audit_export(export,folder/'input.cir')
                    if not 1 <= len(devices) <= 20:
                        raise ValueError('outside_size_limit')
                    doc=to_document(devices)
                    plan=compile_plan(PAR,devices,doc['components'],doc['nets'],analyze_structures(devices))
                    bridges=[g for g in plan['groups'] if g['role']=='bridge']
                    role='bridge_module' if bridges and plan['applicable'] else (
                        'terminal_counterexample' if plan['applicable'] and not any(g['role']=='bridge' for g in plan['groups']) else None)
                    if role is None:
                        raise ValueError('outside_topology_strata')
                    if counts[role] >= (3 if role=='bridge_module' else 1):
                        raise ValueError('stratum_full')
                    tag='B-'+identifier; inventories[tag]=devices
                    row=dict(tag=tag,source_id=identifier,role=role,device_count=len(devices),cell=export['cell'],
                        source=str(folder/'input.cir'),topology_hash=topology(devices)[0])
                    groups,_=family_groups([*manifest['cases'],*selected,row],inventories)
                    if any(tag in g and len(g)>1 for g in groups):
                        raise ValueError('near_family_overlap_main_or_selected')
                    save(folder/'input-audit.json',audit)
                    save(folder/'module-plan.json',plan)
                    counts[role]+=1; selected.append(row)
                    print('SELECT',tag,role,dict(counts),flush=True)
                except (ValueError,KeyError,OSError) as error:
                    excluded.append(dict(id=identifier,reason=str(error)[:300]))
                    print('SKIP',identifier,str(error)[:100],flush=True)
                save(dest/'selection-progress.json',dict(cases=selected,excluded=excluded))
                if counts==Counter(bridge_module=3,terminal_counterexample=1):
                    break
        finally:
            node.stdin.close(); node.wait(timeout=15)
    if counts!=Counter(bridge_module=3,terminal_counterexample=1):
        raise ValueError('Insufficient supported independent topology strata: '+str(counts))
    for row in selected:
        origin=Path(row['source']).parent; folder=dest/row['tag']; folder.mkdir(exist_ok=True)
        for name in ('input.cir','download.json','project.json','abstract-export.json','input-audit.json','module-plan.json'):
            shutil.copy2(origin/name,folder/name)
        entry=read(folder/'download.json')['entry']
        preview='https://analog-canvas.tokenzhang.com/api/gallery/'+row['source_id']+'/preview.svg?v='+entry['previewRevision']+'&render=formula-label-v5'
        (folder/'gt.svg').write_bytes(fetch(preview))
        row.update(folder=row['tag'],source=str(folder/'input.cir'),title=entry['name'],
            source_url='https://analog-canvas.tokenzhang.com/?entry='+row['source_id'],preview_url=preview,
            sha256=file_hash(folder/'input.cir'),
            size_bin='01-05' if row['device_count']<=5 else '06-10' if row['device_count']<=10 else '11-15' if row['device_count']<=15 else '16-20')
        row['files']={f.name:file_hash(f) for f in sorted(folder.iterdir()) if f.is_file()}
    bridges=[c for c in selected if c['role']=='bridge_module']
    for i,row in enumerate(bridges):
        row['use']='unseen_transfer' if i==2 else 'development'
    for row in selected:
        if row['role']=='terminal_counterexample': row['use']='counterexample'
    save(dest/'manifest.json',dict(format='n2s-rsi-bridge-supplement-v1',cases=selected,excluded=excluded,
        selection_plan_sha256=file_hash(dest/'selection-plan.json'),
        runtime_files={p.name:file_hash(p) for p in (Path(__file__),args.engine/'netlist2schematic/plugins/passive_skeleton/plan.py')},
        outcome_blind=True))
    print('FROZEN',dest/'manifest.json',flush=True)


if __name__=='__main__': main()

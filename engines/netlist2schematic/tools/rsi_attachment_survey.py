"""Read-only topology survey before choosing an attachment experiment."""
import argparse
from collections import Counter
import contextlib
import io
import os
from pathlib import Path
import sys
from unittest.mock import patch

from rsi_experiment import file_hash,read,save
from rsi_continuation_final import ENV


def survey(experiment, output):
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from netlist2schematic.netlist.netlist_core import parse_netlist,to_document
    from netlist2schematic.recognition.circuit_structures import analyze_structures
    from netlist2schematic.layout.structured_placement import par
    from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
    from netlist2schematic.plugins.passive_skeleton.signal_islands import signal_groups
    protocol=read(experiment/'protocol.json');rows=[]
    with patch.dict(os.environ,ENV):
        for tag,info in protocol['inputs'].items():
            if file_hash(info['source'])!=info['sha256']:raise ValueError('Source changed: '+tag)
            devices=parse_netlist(info['source'],cell=info['cell']);doc=to_document(devices)
            with contextlib.redirect_stdout(io.StringIO()):
                structures=analyze_structures(devices)
                plan=compile_plan(par,devices,doc['components'],doc['nets'],structures)
            parts={c['id']:c for c in doc['components']}
            active=[n for n,d in devices.items() if d['cls'] in ('MOS','BJT')]
            passive=[n for n,d in devices.items() if d['cls']=='PASSIVE']
            signals={n:ts for n,ts in doc['nets'].items() if not par.power_marker_sym(n)}
            parallel={}
            for name in passive:
                key=tuple(sorted(set(parts[name]['nodes'].values())))
                if len(key)==2:parallel.setdefault(key,[]).append(name)
            series=[]
            for net,terminals in signals.items():
                names={n for n,p in terminals}
                if len(terminals)==2 and len(names)==2 and names<=set(passive):
                    series.append(dict(net=net,devices=sorted(names)))
            row=dict(tag=tag,source=info['source'],size_bin=info['size_bin'],device_count=len(devices),
                active=active,passive=passive,classes=dict(Counter(d['cls'] for d in devices.values())),
                recognized=[dict(kind=s['kind'],devices=s['devices']) for s in structures],
                applicable=plan['applicable'],partial_modules=plan.get('partial_modules'),
                groups=[dict(members=g['members'],role=g['role'],anchors=g['anchors'],ends=g['ends']) for g in plan['groups']],
                unresolved=plan.get('skipped',[]),parallel=[dict(nets=n,members=m) for n,m in parallel.items() if len(m)>1],
                series=series,signal_groups=signal_groups(par,doc['components'],doc['nets'],
                    {c['id']:i for i,c in enumerate(doc['components'])}) if not active else [])
            rows.append(row)
    result=dict(version='attachment-topology-survey-v1',protocol_sha256=file_hash(experiment/'protocol.json'),
        outcome_blind_selection=False,interpretation='All 100 are previously seen regression; topology survey launches no layout or routing',
        counts=dict(total=len(rows),with_passive=sum(bool(r['passive']) for r in rows),
            unresolved=sum(bool(r['unresolved']) for r in rows),partial=sum(bool(r['partial_modules']) for r in rows),
            pure_passive_source=sum(not r['active'] and not any(k not in ('PASSIVE','VSRC','ISRC') for k in r['classes']) for r in rows)),
        cases=rows)
    save(output,result)
    print(result['counts'])
    for row in rows:
        if row['passive']:
            print(row['tag'],'active',len(row['active']),'passive',len(row['passive']),
                'partial',bool(row['partial_modules']),'unresolved',[(s['members'],s.get('reason')) for s in row['unresolved']],
                'parallel',[p['members'] for p in row['parallel']],'series',len(row['series']))


def main():
    p=argparse.ArgumentParser(__doc__);p.add_argument('--experiment',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True);a=p.parse_args();survey(a.experiment,a.output)


if __name__=='__main__':main()

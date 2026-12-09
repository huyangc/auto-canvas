"""One serial, pinned 100-case passive-coordination regression.

Historical drawings are comparison evidence only, never generation inputs.
Publishing closes the first-attempt slots: missing evidence cannot rerun them.
"""
import argparse
from collections import Counter
from html import escape
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import time

import rsi_continuation_final as previous
from rsi_experiment import digest, engine_files, file_hash, read, save
from rsi_report import picture
from rsi_summary import load_item, ordinary, stats, valid

LABEL = 'attachment-coordination-final'
FOLDER = 'attachment-coordination-20261209'
DOCS = Path(__file__).resolve().parents[1]/'docs/rsi-eval100'
FREEZE = DOCS/'attachment-freeze.json'
FREEZE_SHA = '8afb0eb20fb01dfaf2accfb707f6936e9ea0ceba316ed4e9655586b769fbf53f'
PUBLISHED = DOCS/'attachment-results.json'
PUBLISHED_SHA = '305bdfe48ee37606a66e97f119dfbae8767c53ed39f3a3d9dc2fa976cb28988e'
ENV = {**previous.ENV, 'NETLIST2SCHEMATIC_RSI_PURE':'source-nodes'}
EXPLORATORY = ('attachment-round1', 'attachment-round2', 'attachment-round3',
               'attachment-round3-tap-fix')


def published_release():
    # The independently pinned release cannot become a fresh experiment merely
    # because its evidence file has disappeared from a checkout.
    if PUBLISHED_SHA is not None:
        if not PUBLISHED.is_file() or file_hash(PUBLISHED) != PUBLISHED_SHA:
            raise ValueError('Published attachment manifest changed or missing')
        return True
    return PUBLISHED.exists()


def artifact_pins(path):
    """Pin completed request evidence, including failed requests, without edits."""
    row = read(path)
    if row['status'] in ('running','not_run') or 'total_seconds' not in row:
        raise ValueError('Incomplete first attempt: '+str(path))
    paths = [Path(path), Path(path).parent/'independent-audit.json']
    paths += [Path(row[key]) for key in ('placement','formal_svg') if row.get(key)]
    return {str(p):file_hash(p) for p in paths}


def assert_pins(pins):
    for path, sha in pins.items():
        if not Path(path).is_file() or file_hash(path) != sha:
            raise ValueError('Frozen evidence changed or missing: '+path)


def prepare(exp, engine, commit):
    target = exp/FOLDER/'final-plan.json'
    if target.exists() or FREEZE.exists() or PUBLISHED_SHA is not None or PUBLISHED.exists():
        raise ValueError('Attachment final scope already frozen')
    old, protocol, _ = previous.verify(exp)
    published = previous.published_cases(old)
    rows = []
    for row in old['cases']:
        anchor = load_item(row['current'], protocol)
        previous.check_published_current(row,anchor,published[row['tag']])
        previous.check_current(exp,old,row,anchor)
        rows.append(dict(tag=row['tag'],size_bin=row['size_bin'],
            baseline=dict(record=row['current']['record'],cached=True),
            baseline_pins=artifact_pins(row['current']['record']),
            current=dict(record=str(exp/'runs'/LABEL/row['tag']/'attempt-01/experiment-record.json'),cached=False)))
    extras = [dict(record=str(p),pins=artifact_pins(p)) for label in EXPLORATORY
              for p in sorted((exp/'runs'/label).glob('*/attempt-*/experiment-record.json'))]
    plan = dict(version='attachment-final-v1',commit=commit,engine=str(engine),
        code_files=engine_files(engine),experiment_env=ENV,cases=rows,additional_requests=extras,
        protocol_sha256=file_hash(exp/'protocol.json'),
        previous_plan_sha256=file_hash(exp/previous.FOLDER/'final-plan.json'),
        measurement_sha256=file_hash(exp/'measurement-relations-v2/manifest.json'),
        interpretation='All 100 previously seen; one final request per case, no unseen-test claim',
        created_unix=time.time())
    save(target,plan)
    FREEZE.write_text(json.dumps(dict(plan_sha256=file_hash(target),runtime_commit=commit,
        runtime_identity=digest(plan['code_files']),code_files=plan['code_files']),indent=2)+'\n',
        encoding='utf-8',newline='\n')


def verify(exp):
    if file_hash(FREEZE) != FREEZE_SHA:
        raise ValueError('Independent attachment freeze changed')
    pin = read(FREEZE)
    path = exp/FOLDER/'final-plan.json'
    if file_hash(path) != pin['plan_sha256']:
        raise ValueError('Frozen attachment plan changed')
    plan = read(path)
    if (plan['commit'] != pin['runtime_commit'] or plan['code_files'] != pin['code_files']
            or digest(plan['code_files']) != pin['runtime_identity'] or plan['experiment_env'] != ENV):
        raise ValueError('Frozen attachment runtime changed')
    _, protocol, decision = previous.verify(exp)
    for path,key in [('protocol.json','protocol_sha256'),
                     (previous.FOLDER+'/final-plan.json','previous_plan_sha256'),
                     ('measurement-relations-v2/manifest.json','measurement_sha256')]:
        if file_hash(exp/path) != plan[key]:
            raise ValueError('Frozen reference changed: '+path)
    if sorted(r['tag'] for r in plan['cases']) != sorted(protocol['inputs']):
        raise ValueError('Final denominator changed')
    for row in plan['cases']:
        if row['size_bin'] != protocol['inputs'][row['tag']]['size_bin']:
            raise ValueError('Size bin changed')
        assert_pins(row['baseline_pins'])
    for row in plan['additional_requests']:
        assert_pins(row['pins'])
    return plan,protocol,decision


def check_current(exp,plan,row,record):
    protocol=read(exp/'protocol.json'); info=protocol['inputs'][row['tag']]
    path=Path(row['current']['record']); engine=Path(plan['engine'])
    command=[sys.executable,'-X','utf8','-B','-u',str(engine/'run_flow.py'),info['source'],
             *protocol['parameters'],'--out-dir',str(path.parent)]
    if info['cell']:command+=['--cell',info['cell']]
    if (record['code_files'] != plan['code_files'] or record['experiment_env'] != ENV
            or record['signature'] != digest(dict(code=plan['code_files'],protocol=plan['protocol_sha256'],environment=ENV))
            or record['tag'] != row['tag'] or record['attempt'] != 1 or record['label'] != LABEL
            or record['command'] != command or Path(record['output']).resolve() != path.parent.resolve()
            or record['source_sha256'] != info['sha256'] or file_hash(info['source']) != info['sha256']):
        raise ValueError('Final request identity changed: '+row['tag'])


def check_published(exp,plan,protocol):
    if PUBLISHED_SHA is None or not PUBLISHED.is_file() or file_hash(PUBLISHED) != PUBLISHED_SHA:
        raise ValueError('Independent published attachment record changed or not pinned')
    published=read(PUBLISHED)
    if (published['plan_sha256'] != file_hash(exp/FOLDER/'final-plan.json')
            or published['runtime_commit'] != plan['commit']
            or set(published['cases']) != {r['tag'] for r in plan['cases']}):
        raise ValueError('Published scope changed')
    for row in plan['cases']:
        assert_pins(published['cases'][row['tag']])
        current=load_item(row['current'],protocol)
        check_current(exp,plan,row,current)
        if current['audit'].get('status')=='pending':
            raise ValueError('Published audit stale; explicit separate reverification required')


def execute(exp):
    plan,protocol,_=verify(exp)
    if published_release():
        check_published(exp,plan,protocol)
        return
    engine=Path(plan['engine']); here=Path(__file__).parent
    flags=[]
    for name,value in ENV.items():
        flags+=['--'+name.removeprefix('NETLIST2SCHEMATIC_RSI_').lower()+'-experiment',value]
    for number,row in enumerate(plan['cases']):
        if engine_files(engine)!=plan['code_files']:
            raise ValueError('Runtime changed during final regression')
        path=Path(row['current']['record'])
        if path.exists():
            if read(path)['status']=='running':
                raise ValueError('Interrupted request needs explicit accounting')
        else:
            if path.parent.exists():raise ValueError('First-attempt directory already reserved')
            subprocess.run([sys.executable,'-X','utf8','-B',str(here/'rsi_experiment.py'),'run',
                '--experiment',str(exp),'--engine',str(engine),'--label',LABEL,'--cases',row['tag'],'--final',*flags],
                check=True,cwd=engine)
        check_current(exp,plan,row,read(path))
        if load_item(row['current'],protocol)['audit'].get('status')=='pending':
            subprocess.run([sys.executable,'-X','utf8','-B',str(here/'rsi_measure.py'),
                '--experiment',str(exp),'--validator-engine',protocol['baseline_engine'],
                '--label',LABEL,'--record',str(path)],check=True,cwd=engine)
        save(exp/FOLDER/'final-progress.json',dict(plan_sha256=file_hash(exp/FOLDER/'final-plan.json'),
            completed=number+1,total=len(plan['cases']),last=row['tag']))


def summarize(exp):
    plan,protocol,decision_path=verify(exp)
    if published_release():check_published(exp,plan,protocol)
    spec=importlib.util.spec_from_file_location('frozen_attachment_decision',decision_path)
    decision=importlib.util.module_from_spec(spec);spec.loader.exec_module(decision)
    rows=[]
    for entry in plan['cases']:
        a,b=load_item(entry['baseline'],protocol),load_item(entry['current'],protocol)
        if b['status'] not in ('not_run','running'):check_current(exp,plan,entry,b)
        if valid(a) and valid(b) and a['audit'].get('readability') and b['audit'].get('readability'):
            comparison=decision.compare(a['audit']['readability'],b['audit']['readability'],a['audit']['readability'])
        else:comparison=dict(classification='unknown',reason='Missing frozen metric coverage')
        same=bool(valid(a) and valid(b) and file_hash(a['formal_svg'])==file_hash(b['formal_svg']))
        rows.append(dict(tag=entry['tag'],size_bin=entry['size_bin'],baseline=a,current=b,
                         svg_identical=same,comparison=comparison))
    complete=all(r[s]['status'] not in ('not_run','running') and r[s]['audit']['status']!='pending'
                 for r in rows for s in ('baseline','current'))
    aggregate=[dict(id=r['tag'],baseline_success=ordinary(r['baseline']),candidate_success=ordinary(r['current']),
        baseline_bus=valid(r['baseline']) and not ordinary(r['baseline']),
        candidate_bus=valid(r['current']) and not ordinary(r['current']),comparison=r['comparison']) for r in rows]
    result=dict(version='attachment-final-summary-v1',runtime_commit=plan['commit'],complete=complete,
        plan_sha256=file_hash(exp/FOLDER/'final-plan.json'),production_enabled=False,
        summary=stats(rows),by_size={key:stats([r for r in rows if r['size_bin']==key])
            for key in sorted({r['size_bin'] for r in rows})},
        readability=dict(Counter(r['comparison']['classification'] for r in rows)),
        metric_coverage={side:{metric:dict(Counter(r[side]['audit'].get('readability',{}).get('metrics',{})
            .get(metric,{}).get('state','unknown') for r in rows)) for metric in decision.POLICY['active_metrics']}
            for side in ('baseline','current')},
        frozen_quality_gate=decision.aggregate(aggregate,[r['tag'] for r in rows]) if complete else
            dict(eligible_against_this_reference=False,reasons=['incomplete_evaluation']),
        additional_requests=[read(r['record']) for r in plan['additional_requests']],cases=rows)
    result['additional_request_seconds']=sum(r['total_seconds'] for r in result['additional_requests'])
    folder=exp/FOLDER/'final-report';folder.mkdir(parents=True,exist_ok=True)
    summary_path=folder/'summary.json'
    if published_release():
        # No post-delivery tool/audit update may silently replace the archive.
        expected=read(PUBLISHED)['summary_sha256']
        if not summary_path.is_file() or file_hash(summary_path)!=expected or read(summary_path)!=result:
            raise ValueError('Rebuilt summary differs from the published archive')
    else:save(summary_path,result)
    render(folder,result,protocol)
    return result


def publish(exp):
    if published_release():
        plan,protocol,_=verify(exp);check_published(exp,plan,protocol)
        return
    result=summarize(exp)
    if not result['complete']:raise ValueError('Cannot publish incomplete regression')
    plan,_,_=verify(exp)
    PUBLISHED.write_text(json.dumps(dict(runtime_commit=plan['commit'],plan_sha256=result['plan_sha256'],
        summary_sha256=file_hash(exp/FOLDER/'final-report/summary.json'),
        summary=result['summary'],by_size=result['by_size'],readability=result['readability'],
        frozen_quality_gate=result['frozen_quality_gate'],production_enabled=False,
        case_metrics=[dict(tag=r['tag'],svg_identical=r['svg_identical'],comparison=r['comparison'],
            **{side:dict(status=r[side]['status'],audit_status=r[side]['audit']['status'],
                metrics=r[side]['audit'].get('metrics'),seconds=r[side].get('total_seconds'),
                stage=r[side].get('routing_stage')) for side in ('baseline','current')}) for r in result['cases']],
        cases={r['tag']:artifact_pins(r['current']['record']) for r in plan['cases']}),indent=2)+'\n',
        encoding='utf-8',newline='\n')


def render(folder,result,protocol):
    summary={k:v for k,v in result.items() if k not in ('cases','additional_requests')}
    parts=['<!doctype html><html lang="zh"><meta charset="utf-8"><title>无源协调：100例最终对照</title>',
        '<style>body{font:15px/1.6 Arial,"Microsoft YaHei",sans-serif;margin:24px;color:#243346}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}article{border-top:2px solid #b6c6d6;margin:26px 0}section{border:1px solid #cbd5e1;padding:10px}img{width:100%;height:480px;object-fit:contain}pre{white-space:pre-wrap;font-size:12px}</style>',
        '<h1>无源附件协调：GT／7f5b4be7上一轮／新版实验</h1>',
        '<p>同一100例均为已见回归；相同网表、资源、种子、请求迭代数和120秒端到端上限，串行且每图仅一次最终请求。GT不输入算法，历史成品不用于生成。本轮三项探索中只保留源节点串并联组内排列，默认仍关闭。</p>',
        '<p>已完成：'+str(result['complete'])+'。布局、速度和成功率分别报告。未知可读性项不记零，指标下降不自动等于更美观。</p>',
        '<details><summary>完整统计、失败、时间与未知覆盖</summary><pre>'+escape(json.dumps(summary,ensure_ascii=False,indent=2))+'</pre></details>']
    changed=[r['tag'] for r in result['cases'] if not r['svg_identical']]
    parts.append('<p>变化／失败：'+', '.join('<a href="#'+tag+'">'+tag+'</a>' for tag in changed)+'</p>')
    for row in result['cases']:
        tag=row['tag'];source=Path(protocol['inputs'][tag]['source'])
        parts.append('<article id="'+tag+'"><h2>'+tag+' · '+row['size_bin']+'</h2><p>冻结评价：'+
            escape(row['comparison']['classification'])+'；正式SVG相同：'+str(row['svg_identical'])+'</p><div class="grid"><section><b>GT</b>'+picture(source.with_name('gt.svg'))+'</section>')
        for side,title in [('baseline','上一轮'),('current','本轮实验')]:
            item=row[side];caption=escape(title)+' · '+f"{item.get('total_seconds',0):.2f}秒"
            if valid(item):
                m=item['audit']['metrics'];caption+=f" · 线长{m['wirelength']:g}／交叉{m['crossings']}／折角{m['bends']}"
            parts.append('<section><b>'+caption+'</b>'+ (picture(item['formal_svg']) if valid(item) else
                '<p>无完整合法成品：'+escape(item['status'])+'</p>')+'</section>')
        parts.append('</div><details><summary>网表</summary><pre>'+escape(source.read_text(encoding='utf-8-sig'))+'</pre></details></article>')
    (folder/'index.html').write_text(''.join(parts)+'</html>',encoding='utf-8',newline='\n')


def main():
    parser=argparse.ArgumentParser(__doc__)
    parser.add_argument('mode',choices=('prepare','run','report','publish','verify'))
    parser.add_argument('--experiment',type=Path,required=True)
    parser.add_argument('--engine',type=Path)
    parser.add_argument('--commit')
    args=parser.parse_args();exp=args.experiment.resolve()
    if args.mode=='prepare':
        if not args.engine or not args.commit:parser.error('prepare requires --engine and --commit')
        prepare(exp,args.engine.resolve(),args.commit)
    elif args.mode=='run':execute(exp)
    elif args.mode=='report':
        result=summarize(exp);print(json.dumps(result['summary'],ensure_ascii=False))
    elif args.mode=='publish':publish(exp)
    else:
        plan,protocol,_=verify(exp)
        if published_release():check_published(exp,plan,protocol)
        print('Verified frozen inputs, runtime and first-attempt evidence')


if __name__=='__main__':main()

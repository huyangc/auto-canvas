"""One bounded layout follow-up evaluation with two immutable cached anchors."""
import argparse
import base64
from html import escape
import importlib.util
from pathlib import Path
import subprocess
import sys
import time

from rsi_experiment import digest, engine_files, file_hash, read, save
from rsi_final import validate_record
from rsi_summary import load_item, stats, valid, verified_scope

ENV={'NETLIST2SCHEMATIC_RSI_RECOVERY':'keep-normal-success',
     'NETLIST2SCHEMATIC_RSI_POWER':'directional',
     'NETLIST2SCHEMATIC_RSI_BRIDGE':'two-ended',
     'NETLIST2SCHEMATIC_RSI_PARTIAL':'known-modules'}
LABEL='layout-followup-final'


def prepare(exp, engine, commit):
    target=exp/'layout-followup/final-plan.json'
    if target.exists(): raise ValueError('Follow-up scope already frozen')
    old,protocol,_=verified_scope(exp)
    cases=[]
    for entry in old['cases']:
        row=dict(tag=entry['tag'],size_bin=entry['size_bin'],anchors={})
        for side,name in (('baseline','original'),('current','retained')):
            path=Path(entry[side]['record']);record=read(path)
            validate_record(old,entry,side,protocol,record)
            if record['status']=='running': raise ValueError('Incomplete anchor')
            row['anchors'][name]=dict(record=str(path),sha256=file_hash(path))
        row['current']=dict(record=str(exp/'runs'/LABEL/entry['tag']/'attempt-01/experiment-record.json'),cached=False)
        cases.append(row)
    plan=dict(version='layout-followup-final-v1',created_unix=time.time(),engine=str(engine.resolve()),commit=commit,
        protocol_sha256=file_hash(exp/'protocol.json'),old_final_plan_sha256=file_hash(exp/'final-plan.json'),
        measurement_sha256=file_hash(exp/'measurement-relations-v2/manifest.json'),
        code_files=engine_files(engine),experiment_env=ENV,cases=cases,
        interpretation='Original 100 now regression; independent frozen supplements reported separately; no retuning on transfer results')
    save(target,plan)
    return plan


def verify(exp,plan):
    old,protocol,decision=verified_scope(exp)
    if (file_hash(exp/'protocol.json')!=plan['protocol_sha256']
            or file_hash(exp/'final-plan.json')!=plan['old_final_plan_sha256']
            or file_hash(exp/'measurement-relations-v2/manifest.json')!=plan['measurement_sha256']
            or sorted(r['tag'] for r in plan['cases'])!=sorted(protocol['inputs'])):
        raise ValueError('Follow-up input scope changed')
    for row in plan['cases']:
        if row['size_bin']!=protocol['inputs'][row['tag']]['size_bin']:
            raise ValueError('Size assignment changed')
        for item in row['anchors'].values():
            if file_hash(item['record'])!=item['sha256']: raise ValueError('Frozen anchor changed')
    return old,protocol,decision


def verify_current(exp,plan,row,record):
    protocol=read(exp/'protocol.json');info=protocol['inputs'][row['tag']]
    path=Path(row['current']['record']);engine=Path(plan['engine'])
    expected=[sys.executable,'-X','utf8','-B','-u',str(engine/'run_flow.py'),info['source'],
        *protocol['parameters'],'--out-dir',str(path.parent)]
    if info['cell']: expected+=['--cell',info['cell']]
    signature=digest(dict(code=plan['code_files'],protocol=plan['protocol_sha256'],environment=plan['experiment_env']))
    if (record['code_files']!=plan['code_files'] or record['experiment_env']!=plan['experiment_env']
            or record['signature']!=signature or record['tag']!=row['tag'] or record['attempt']!=1
            or record['label']!=LABEL or Path(record['output']).resolve()!=path.parent.resolve()
            or record['command']!=expected or record['source_sha256']!=info['sha256']
            or file_hash(info['source'])!=info['sha256']):
        raise ValueError('Follow-up request identity changed: '+row['tag'])


def execute(exp):
    plan_path=exp/'layout-followup/final-plan.json';plan=read(plan_path)
    _,protocol,_=verify(exp,plan);engine=Path(plan['engine']);here=Path(__file__).parent
    progress_path=exp/'layout-followup/final-progress.json'
    if progress_path.exists() and read(progress_path)['plan_sha256']!=file_hash(plan_path):
        raise ValueError('Progress belongs to a different plan')
    for number,row in enumerate(plan['cases']):
        if engine_files(engine)!=plan['code_files']: raise ValueError('Frozen runtime changed')
        path=Path(row['current']['record'])
        if path.exists():
            record=read(path)
            if record['status']=='running': raise ValueError('Interrupted request needs explicit accounting')
            verify_current(exp,plan,row,record)
        else:
            if path.parent.exists(): raise ValueError('Reserved first attempt needs explicit accounting')
            command=[sys.executable,'-X','utf8','-B',str(here/'rsi_experiment.py'),'run',
                '--experiment',str(exp),'--engine',str(engine),'--label',LABEL,'--cases',row['tag'],'--final',
                '--recovery-experiment',plan['experiment_env']['NETLIST2SCHEMATIC_RSI_RECOVERY'],
                '--power-experiment',plan['experiment_env']['NETLIST2SCHEMATIC_RSI_POWER'],
                '--bridge-experiment',plan['experiment_env']['NETLIST2SCHEMATIC_RSI_BRIDGE'],
                '--partial-experiment',plan['experiment_env']['NETLIST2SCHEMATIC_RSI_PARTIAL']]
            subprocess.run(command,check=True,cwd=engine)
            verify_current(exp,plan,row,read(path))
        loaded=load_item(row['current'],protocol)
        if loaded['audit'].get('status')=='pending':
            subprocess.run([sys.executable,'-X','utf8','-B',str(here/'rsi_measure.py'),
                '--experiment',str(exp),'--validator-engine',protocol['baseline_engine'],
                '--label',LABEL,'--record',str(path)],check=True,cwd=engine)
        save(progress_path,dict(plan_sha256=file_hash(plan_path),completed=number+1,
            total=len(plan['cases']),last=row['tag'],record_sha256=file_hash(path)))


def summarize(exp):
    plan=read(exp/'layout-followup/final-plan.json');old,protocol,decision_path=verify(exp,plan)
    spec=importlib.util.spec_from_file_location('frozen_layout_decision',decision_path)
    decision=importlib.util.module_from_spec(spec);spec.loader.exec_module(decision)
    result=dict(version='layout-followup-summary-v1',plan_sha256=file_hash(exp/'layout-followup/final-plan.json'),
        cases=[],comparisons={})
    for row in plan['cases']:
        current=load_item(row['current'],protocol)
        if current['status'] not in ('not_run','running'):verify_current(exp,plan,row,current)
        item=dict(tag=row['tag'],size_bin=row['size_bin'],current=current,anchors={},comparisons={})
        original_entry=next(e for e in old['cases'] if e['tag']==row['tag'])
        for name,side in (('original','baseline'),('retained','current')):
            anchor=load_item(dict(record=row['anchors'][name]['record'],cached=True),protocol)
            validate_record(old,original_entry,side,protocol,anchor)
            item['anchors'][name]=anchor
            if valid(anchor) and valid(current) and anchor['audit'].get('readability') and current['audit'].get('readability'):
                comparison=decision.compare(anchor['audit']['readability'],current['audit']['readability'],anchor['audit']['readability'])
            else:comparison=dict(classification='unknown',reason='Incomplete frozen metric coverage; do not substitute wire-only score')
            item['comparisons'][name]=dict(comparison,svg_identical=bool(valid(anchor) and valid(current)
                and file_hash(anchor['formal_svg'])==file_hash(current['formal_svg'])))
        result['cases'].append(item)
    for name in ('original','retained'):
        rows=[dict(tag=r['tag'],size_bin=r['size_bin'],baseline=r['anchors'][name],current=r['current'],
            svg_identical=r['comparisons'][name]['svg_identical']) for r in result['cases']]
        aggregate=[dict(id=r['tag'],baseline_success=valid(r['anchors'][name]) and r['anchors'][name].get('routing_stage')!='bus_fallback',
            candidate_success=valid(r['current']) and r['current'].get('routing_stage')!='bus_fallback',
            baseline_bus=valid(r['anchors'][name]) and r['anchors'][name].get('routing_stage')=='bus_fallback',
            candidate_bus=valid(r['current']) and r['current'].get('routing_stage')=='bus_fallback',
            comparison=r['comparisons'][name]) for r in result['cases']]
        result['comparisons'][name]=dict(overall=stats(rows),by_size={key:stats([r for r in rows if r['size_bin']==key])
            for key in sorted({r['size_bin'] for r in rows})},
            frozen_quality_gate=decision.aggregate(aggregate,[r['tag'] for r in result['cases']]))
    extra=[]
    for path in (exp/'runs').glob('layout-*/*/attempt-*/experiment-record.json'):
        record=read(path)
        if record['label']!=LABEL:
            extra.append(dict(path=str(path),tag=record['tag'],label=record['label'],status=record['status'],seconds=record.get('total_seconds',0)))
    result['additional_requests']=extra
    result['additional_request_seconds']=sum(r['seconds'] for r in extra)
    result['complete']=all(r['current']['status'] not in ('not_run','running') and
        r['current']['audit'].get('status')!='pending' and all(a['audit'].get('status')!='pending' for a in r['anchors'].values())
        for r in result['cases'])
    folder=exp/'layout-followup/final-report';save(folder/'summary.json',result)
    render(folder,result,protocol)
    return result


def render(folder,result,protocol):
    def picture(path):
        path=Path(path)
        if not path.is_file():return '<p>无完整成品</p>'
        return '<img loading="lazy" src="data:image/svg+xml;base64,'+base64.b64encode(path.read_bytes()).decode()+'">'
    def caption(row):
        if not valid(row):return '未通过独立完整验收：'+escape(str(row['audit'].get('reason',row['status'])))
        m=row['audit']['metrics']
        return f"线长 {m['wirelength']:.0f} · 交叉 {m['crossings']} · 折角 {m['bends']} · {row['total_seconds']:.1f}s"
    body=['<!doctype html><html lang="zh"><meta charset="utf-8"><title>布局改进：100例回归</title><style>body{font:15px Arial,"Microsoft YaHei",sans-serif;color:#203047;margin:24px}h1{font-size:26px}h2{font-size:20px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}article{border-top:2px solid #b7c9d9;margin-top:32px;padding-top:12px}.card{border:1px solid #d3dde5;padding:12px}img{width:100%;height:440px;object-fit:contain}pre{white-space:pre-wrap;font-size:12px}summary{cursor:pointer}p{line-height:1.65}</style><h1>新一轮布局改进：100例回归</h1><p>同一网表、种子、资源、120秒请求上限。原100例已用于分析，本页不是未见测试；独立补充集另列。两项新布局策略默认关闭。原始连接和几何由冻结旧版引擎复验，覆盖不足的审美指标继续标为未知。运行完成：'+str(result['complete'])+'</p><details><summary>与上一阶段及原生产基线的分档统计</summary><pre>'+escape(__import__('json').dumps(result['comparisons'],ensure_ascii=False,indent=2))+'</pre></details>']
    for row in result['cases']:
        tag=row['tag'];source=Path(protocol['inputs'][tag]['source']);old=row['anchors']['retained'];new=row['current']
        body.append('<article id="'+escape(tag)+'"><h2>'+escape(tag+' · '+row['size_bin'])+'</h2><p>与上一阶段SVG完全相同：'+str(row['comparisons']['retained']['svg_identical'])+'；冻结多目标判断：'+escape(row['comparisons']['retained']['classification'])+'</p><div class="grid">')
        body.append('<div class="card"><b>GT</b>'+picture(source.with_name('gt.svg'))+'</div>')
        for title,item in (('上一阶段保留版',old),('本轮实验版',new)):
            body.append('<div class="card"><b>'+title+'</b><p>'+caption(item)+'</p>'+ (picture(item['formal_svg']) if valid(item) else '<p>没有完整合法成品；保留失败记录</p>')+'</div>')
        body.append('</div><details><summary>输入网表</summary><pre>'+escape(source.read_text(encoding='utf-8-sig'))+'</pre></details></article>')
    (folder/'index.html').write_text(''.join(body)+'</html>',encoding='utf-8')


def main():
    p=argparse.ArgumentParser(__doc__);p.add_argument('mode',choices=('prepare','run','summary'))
    p.add_argument('--experiment',required=True,type=Path);p.add_argument('--engine',type=Path);p.add_argument('--commit')
    args=p.parse_args();exp=args.experiment.resolve()
    if args.mode=='prepare':prepare(exp,args.engine,args.commit)
    elif args.mode=='run':execute(exp)
    else:print(summarize(exp)['comparisons'])


if __name__=='__main__':main()

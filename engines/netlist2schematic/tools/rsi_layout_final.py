"""One bounded layout follow-up evaluation with two immutable cached anchors."""
import argparse
import base64
from collections import Counter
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
SNAPSHOT_PATH=Path(__file__).resolve().parents[1]/'docs/rsi-eval100/layout-runtime-snapshots.json'
SNAPSHOT_SHA256='30e367e259e5a9ce4bffe8988777348541345f1410e90f7702dcf3f3394df235'
PLAN_SHA256='6b1f48f5bd02b86e520eef4f15a54605c214e1ffd7f3ca9be2c84b99e6f053c1'
EXTRA_PATH=SNAPSHOT_PATH.with_name('layout-extra-requests.json')
EXTRA_SHA256='7da53e0be2df69a9c7c844b76776030c56af421249afc235096701980bb118c4'


def runtime_snapshots():
    if file_hash(SNAPSHOT_PATH)!=SNAPSHOT_SHA256:
        raise ValueError('Pinned runtime snapshots changed')
    return read(SNAPSHOT_PATH)['snapshots']


def verify_progress(exp):
    if file_hash(exp/'layout-followup/final-plan.json')!=PLAN_SHA256:
        raise ValueError('Follow-up frozen plan changed')
    path=exp/'layout-followup/final-progress.json'
    if path.exists() and read(path)['plan_sha256']!=file_hash(exp/'layout-followup/final-plan.json'):
        raise ValueError('Follow-up frozen plan changed')


def additional_requests(exp):
    """Historical cost is bound to explicit records, not future local runs."""
    import math
    if file_hash(EXTRA_PATH)!=EXTRA_SHA256:
        raise ValueError('Frozen additional-request inventory changed')
    rows=[]
    for item in read(EXTRA_PATH)['requests']:
        path=exp/item['path']
        if file_hash(path)!=item['sha256']:
            raise ValueError('Frozen additional request changed: '+item['tag'])
        record=read(path);seconds=record.get('total_seconds')
        if (record['status'] in ('running','not_run') or not isinstance(seconds,(int,float))
                or not math.isfinite(seconds) or seconds<0):
            raise ValueError('Incomplete additional request: '+item['tag'])
        rows.append(dict(path=str(path),tag=record['tag'],label=record['label'],
                         status=record['status'],seconds=seconds))
    return rows


def verify_gt(protocol,rows):
    manifest_path=Path(protocol['manifest'])
    if file_hash(manifest_path)!=protocol['manifest_sha256']:
        raise ValueError('Frozen dataset manifest changed')
    cases={r['tag']:r for r in read(manifest_path)['cases']}
    for row in rows:
        tag=row['tag'];case=cases[tag]
        gt=Path(protocol['inputs'][tag]['source']).with_name('gt.svg')
        if (gt.resolve()!=(manifest_path.parent/case['folder']/'gt.svg').resolve()
                or file_hash(gt)!=case['files']['gt.svg']):
            raise ValueError('Frozen GT changed: '+tag)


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
    verify_progress(exp)
    old,protocol,decision=verified_scope(exp)
    snapshot=runtime_snapshots()['followup']
    if plan['code_files']!=snapshot['code_files'] or plan['commit'] not in (snapshot['commit'],snapshot['commit'][:8]):
        raise ValueError('Frozen follow-up runtime changed')
    verify_gt(protocol,plan['cases'])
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
    extra=additional_requests(exp)
    result['additional_requests']=extra
    result['additional_request_seconds']=sum(r['seconds'] for r in extra)
    result['metric_coverage']={side:{name:dict(Counter(
        (r['current'] if side=='current' else r['anchors'][side])['audit']
        .get('readability',{}).get('metrics',{}).get(name,{}).get('state','unknown')
        for r in result['cases'] if valid(r['current'] if side=='current' else r['anchors'][side])))
        for name in decision.POLICY['active_metrics']} for side in ('original','retained','current')}
    result['supplements']=supplements(exp,protocol)
    result['complete']=all(r['current']['status'] not in ('not_run','running') and
        r['current']['audit'].get('status')!='pending' and all(a['audit'].get('status')!='pending' for a in r['anchors'].values())
        for r in result['cases'])
    result['main_complete']=result['complete']
    result['complete']=result['complete'] and all(r[side]['status'] not in ('not_run','running')
        and r[side]['audit'].get('status')!='pending' for r in result['supplements'] for side in ('off','on'))
    if not result['complete']:
        for comparison in result['comparisons'].values():
            comparison['frozen_quality_gate']=dict(eligible_against_this_reference=False,
                                                   reasons=['incomplete_evaluation'])
    folder=exp/'layout-followup/final-report';save(folder/'summary.json',result)
    render(folder,result,protocol)
    return result


def supplements(exp,protocol):
    """Separate pre-frozen development/counterexamples from unseen transfers."""
    rows=[];snapshots=runtime_snapshots()
    for family in ('bridge','partial'):
        manifest_path=exp/f'layout-followup/{family}-supplement/manifest.json'
        manifest=read(manifest_path)
        runner=manifest_path.with_name('runner-manifest.json')
        if read(runner)['frozen_selection_sha256']!=file_hash(manifest_path):
            raise ValueError('Supplement selection changed')
        for case in manifest['cases']:
            for name,sha in case['files'].items():
                if file_hash(manifest_path.parent/case['folder']/name)!=sha:
                    raise ValueError('Supplement source changed')
            row=dict(tag=case['tag'],family=family,use=case['use'],source=case['source'],
                     source_url=case['source_url'],manifest_sha256=file_hash(manifest_path))
            prefix='layout-transfer' if case['use']=='unseen_transfer' else f'layout-{family}-supp'
            row['comparison_scope']='combined-transfer' if case['use']=='unseen_transfer' else family+'-only'
            snapshot=snapshots['bridge-development' if row['comparison_scope']=='bridge-only' else 'followup']
            for side in ('off','on'):
                path=exp/'runs'/f'{prefix}-{side}'/case['tag']/'attempt-01/experiment-record.json'
                item=load_item(dict(record=str(path),cached=True),protocol)
                if item['status'] not in ('not_run','running'):
                    flags={k:v for k,v in ENV.items() if k.endswith(('_RECOVERY','_POWER'))}
                    flags['NETLIST2SCHEMATIC_RSI_BRIDGE']='two-ended' if side=='on' or row['comparison_scope']=='partial-only' else 'off'
                    if family=='partial' or case['use']=='unseen_transfer':
                        flags['NETLIST2SCHEMATIC_RSI_PARTIAL']='known-modules' if side=='on' else 'off'
                    command=[sys.executable,'-X','utf8','-B','-u',str(Path(read(exp/'layout-followup/final-plan.json')['engine'])/'run_flow.py'),
                             case['source'],*protocol['parameters'],'--out-dir',str(path.parent)]
                    if case['cell']:command+=['--cell',case['cell']]
                    if (item['source_sha256']!=case['sha256'] or item['attempt']!=1
                            or item['tag']!=case['tag'] or item['supplement_sha256']!=file_hash(runner)
                            or item['command']!=command or item['experiment_env']!=flags
                            or item['code_files']!=snapshot['code_files']
                            or item['label']!=prefix+'-'+side or Path(item['output']).resolve()!=path.parent.resolve()
                            or item['signature']!=digest(dict(code=item['code_files'],protocol=file_hash(exp/'protocol.json'),environment=flags))):
                        raise ValueError('Supplement request identity changed')
                row[side]=item
            row['svg_identical']=bool(valid(row['off']) and valid(row['on']) and
                file_hash(row['off']['formal_svg'])==file_hash(row['on']['formal_svg']))
            rows.append(row)
    return rows


def render(folder,result,protocol):
    def number(value):
        return '未知' if value is None else f'{value:.1f}'
    rows=[]
    for reference,title in (('retained','与上一阶段比较'),('original','与原生产基线比较')):
        comparison=result['comparisons'][reference]
        for size,group in [('全部100例',comparison['overall']),*comparison['by_size'].items()]:
            a,b=group['baseline'],group['current']
            cells=(title,size,group['requests'],f"{a['ordinary_success']} → {b['ordinary_success']}",
                f"{a['bus_success']} → {b['bus_success']}",
                f"{number(a['matched_p50_seconds'])} → {number(b['matched_p50_seconds'])}",
                f"{number(a['matched_p90_seconds'])} → {number(b['matched_p90_seconds'])}",
                f"{number(a['total_request_seconds'])} → {number(b['total_request_seconds'])}")
            rows.append('<tr>'+''.join('<td>'+escape(str(c))+'</td>' for c in cells)+'</tr>')
    table='<table><thead><tr>'+''.join('<th>'+v+'</th>' for v in
        ('比较锚点','器件数量','例数','普通合法','bus','共同成功P50秒','共同成功P90秒','全部请求秒'))+'</tr></thead><tbody>'+''.join(rows)+'</tbody></table>'
    def picture(path):
        path=Path(path)
        if not path.is_file():return '<p>无完整成品</p>'
        return '<img loading="lazy" src="data:image/svg+xml;base64,'+base64.b64encode(path.read_bytes()).decode()+'">'
    def caption(row):
        if not valid(row):return '未通过独立完整验收：'+escape(str(row['audit'].get('reason',row['status'])))
        m=row['audit']['metrics']
        return f"线长 {m['wirelength']:.0f} · 交叉 {m['crossings']} · 折角 {m['bends']} · {row['total_seconds']:.1f}s"
    body=['<!doctype html><html lang="zh"><meta charset="utf-8"><title>布局改进：100例回归</title><style>body{font:15px Arial,"Microsoft YaHei",sans-serif;color:#203047;margin:24px}h1{font-size:26px}h2{font-size:20px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}article{border-top:2px solid #b7c9d9;margin-top:32px;padding-top:12px}.card{border:1px solid #d3dde5;padding:12px}img{width:100%;height:440px;object-fit:contain}pre{white-space:pre-wrap;font-size:12px}summary{cursor:pointer}p{line-height:1.65}</style><h1>新一轮布局改进：100例回归</h1><p>同一网表、种子、资源、120秒请求上限。原100例已用于分析，本页不是未见测试；独立补充集另列。两项新布局策略默认关闭。原始连接和几何由冻结旧版引擎复验，覆盖不足的审美指标继续标为未知。运行完成：'+str(result['complete'])+'</p><details><summary>与上一阶段及原生产基线的分档统计</summary><pre>'+escape(__import__('json').dumps(result['comparisons'],ensure_ascii=False,indent=2))+'</pre></details>']
    body.append('<style>table{border-collapse:collapse;width:100%;margin:20px 0}td,th{padding:8px;border:1px solid #c9d2df;text-align:left}th{background:#f0f4f8}</style>'+table)
    body.append('<p>分位耗时仅比较双方普通成功的同一批样例；总成本包含失败。独立复验耗时不混入产品请求时间。旧结果仅作为对照，不提供给生成算法。</p><p>本轮两项策略：①双端模块插入失败后尝试已有的端点感知姿态；②其余无源岛尚未识别时保留已确认模块。原100例都是回归证据，不能代替独立迁移验证。线长、折角、交叉分别报告，不合成为新的美观分数。</p>')
    changed=[r for r in result['cases'] if not r['comparisons']['retained']['svg_identical']]
    body.append('<p>发生变化或未完整出图：'+', '.join('<a href="#'+escape(r['tag'])+'">'+escape(r['tag'])+'</a>' for r in changed)+'</p>')
    body.append('<details><summary>冻结可读性指标的实际覆盖</summary><pre>'+escape(__import__('json').dumps(result['metric_coverage'],ensure_ascii=False,indent=2))+'</pre></details>')
    for row in result['cases']:
        tag=row['tag'];source=Path(protocol['inputs'][tag]['source']);old=row['anchors']['retained'];new=row['current']
        body.append('<article id="'+escape(tag)+'"><h2>'+escape(tag+' · '+row['size_bin'])+'</h2><p>与上一阶段SVG完全相同：'+str(row['comparisons']['retained']['svg_identical'])+'；冻结多目标判断：'+escape(row['comparisons']['retained']['classification'])+'</p><div class="grid">')
        body.append('<div class="card"><b>GT</b>'+picture(source.with_name('gt.svg'))+'</div>')
        for title,item in (('上一阶段保留版',old),('本轮实验版',new)):
            body.append('<div class="card"><b>'+title+'</b><p>'+caption(item)+'</p>'+ (picture(item['formal_svg']) if valid(item) else '<p>没有完整合法成品；保留失败记录</p>')+'</div>')
        body.append('</div><details><summary>输入网表</summary><pre>'+escape(source.read_text(encoding='utf-8-sig'))+'</pre></details></article>')
    body.append('<h2>独立问题补充集</h2><p>修改前按拓扑冻结；开发例、反例与代码冻结后才运行的迁移例分别标注。未参与主100例分母，不依据结果替换样例。</p>')
    for row in result['supplements']:
        body.append('<article><h2>'+escape(row['tag']+' · '+row['use'])+'</h2><p><a href="'+escape(row['source_url'],quote=True)+'">原图库来源</a>；比较范围：'+escape(row['comparison_scope'])+'；开关前后SVG完全相同：'+str(row['svg_identical'])+'</p><div class="grid"><div class="card"><b>GT</b>'+picture(Path(row['source']).with_name('gt.svg'))+'</div>')
        for side,title in (('off','本轮布局策略关闭'),('on','本轮布局策略开启')):
            item=row[side]
            body.append('<div class="card"><b>'+title+'</b><p>'+caption(item)+'</p>'+(picture(item['formal_svg']) if valid(item) else '<p>未获得完整合法成品，详见记录</p>')+'</div>')
        body.append('</div></article>')
    (folder/'index.html').write_text(''.join(body)+'</html>',encoding='utf-8')


def main():
    p=argparse.ArgumentParser(__doc__);p.add_argument('mode',choices=('prepare','run','summary'))
    p.add_argument('--experiment',required=True,type=Path);p.add_argument('--engine',type=Path);p.add_argument('--commit')
    args=p.parse_args();exp=args.experiment.resolve()
    if args.mode=='prepare':prepare(exp,args.engine,args.commit)
    elif args.mode=='run':execute(exp)
    else:print(summarize(exp)['comparisons'])


if __name__=='__main__':main()

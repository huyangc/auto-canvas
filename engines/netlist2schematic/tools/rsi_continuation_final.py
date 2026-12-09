"""One final continuation regression, with pinned runtime and cached anchors."""
import argparse
import base64
from collections import Counter
from html import escape
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import time

from rsi_experiment import digest, engine_files, file_hash, read, save
import rsi_layout_final as previous
from rsi_summary import load_item, stats, valid

LABEL = 'layout-continuation-final'
FOLDER = 'layout-continuation'
FREEZE = Path(__file__).resolve().parents[1]/'docs/rsi-eval100/continuation-freeze.json'
FREEZE_SHA = '58ce6ae6ea4b5c7973b48f6125347bf976675ea399f441220b4b25c99deaa398'
RUNTIME = FREEZE.with_name('continuation-runtime.json')
RUNTIME_SHA = '61009352bf1485dc4f7506ab73867e78913fa8c3894e78d5770c94c4f38f5ddb'
PUBLISHED = FREEZE.with_name('continuation-results.json')
PUBLISHED_SHA = '513d536d6d6582f175d99dedc7f42ba3412840a5d96dfb23c33ee93d7707078f'
ENV = {**previous.ENV, 'NETLIST2SCHEMATIC_RSI_INLINE': 'capacitive-taps',
       'NETLIST2SCHEMATIC_RSI_DEFERRED': 'flexible-core',
       'NETLIST2SCHEMATIC_RSI_ISLANDS': 'separate'}


def prepare(exp, engine, commit):
    target = exp/FOLDER/'final-plan.json'
    if target.exists() or FREEZE.exists() or PUBLISHED_SHA is not None:
        raise ValueError('Continuation scope already frozen')
    old_plan = read(exp/'layout-followup/final-plan.json')
    _, protocol, _ = previous.verify(exp, old_plan)
    rows = []
    for old in old_plan['cases']:
        last = read(old['current']['record'])
        previous.verify_current(exp, old_plan, old, last)
        rows.append(dict(tag=old['tag'], size_bin=old['size_bin'],
            anchors=dict(original=old['anchors']['original'],
                         previous=dict(record=old['current']['record'], sha256=file_hash(old['current']['record']))),
            current=dict(record=str(exp/'runs'/LABEL/old['tag']/'attempt-01/experiment-record.json'), cached=False)))
    # Explicitly freeze all exploratory requests now; future directories cannot
    # silently enter the historical cost or replace the first attempt.
    extras = []
    for label in ('continuation-inline-r1', 'continuation-deferred-r2', 'continuation-deferred-supp',
                  'continuation-controls-off', 'continuation-controls-on', 'continuation-islands-r3',
                  'continuation-island-controls-off', 'continuation-island-controls-on'):
        for path in sorted((exp/'runs'/label).glob('*/attempt-*/experiment-record.json')):
            r = read(path)
            if r['status'] in ('running', 'not_run') or 'total_seconds' not in r:
                raise ValueError('Incomplete exploratory request')
            extras.append(dict(record=str(path), sha256=file_hash(path)))
    manifests = [exp/FOLDER/('supplement-'+name)/'manifest.json' for name in ('inline', 'islands')]
    plan = dict(version='layout-continuation-final-v1', commit=commit, engine=str(engine),
        code_files=engine_files(engine), experiment_env=ENV, cases=rows, additional_requests=extras,
        protocol_sha256=file_hash(exp/'protocol.json'),
        previous_plan_sha256=file_hash(exp/'layout-followup/final-plan.json'),
        measurement_sha256=file_hash(exp/'measurement-relations-v2/manifest.json'),
        supplemental_manifests={str(p):file_hash(p) for p in manifests},
        interpretation='All 100 are previously seen regression; supplements here are counterexamples, no unseen positive claim',
        created_unix=time.time())
    save(target, plan)
    FREEZE.write_text(json.dumps(dict(plan_sha256=file_hash(target), runtime_commit=commit,
        runtime_identity=digest(plan['code_files'])), indent=2)+'\n', encoding='utf-8', newline='\n')
    print('PIN', file_hash(FREEZE))


def verify(exp):
    if file_hash(FREEZE) != FREEZE_SHA:
        raise ValueError('Independent continuation freeze changed')
    pin = read(FREEZE); path = exp/FOLDER/'final-plan.json'
    if file_hash(path) != pin['plan_sha256']:
        raise ValueError('Frozen continuation plan changed')
    plan = read(path)
    if plan['commit'] != pin['runtime_commit'] or digest(plan['code_files']) != pin['runtime_identity']:
        raise ValueError('Frozen runtime identity changed')
    if file_hash(RUNTIME) != RUNTIME_SHA:
        raise ValueError('Independent Git runtime snapshot changed')
    snapshot = read(RUNTIME)
    if plan['code_files'] != snapshot['code_files'] or not snapshot['commit'].startswith(plan['commit']):
        raise ValueError('Plan does not match the frozen Git runtime')
    _, protocol, decision = previous.verify(exp, read(exp/'layout-followup/final-plan.json'))
    for file, key in [('protocol.json','protocol_sha256'), ('layout-followup/final-plan.json','previous_plan_sha256'),
                      ('measurement-relations-v2/manifest.json','measurement_sha256')]:
        if file_hash(exp/file) != plan[key]:
            raise ValueError('Frozen evidence changed: '+file)
    if sorted(r['tag'] for r in plan['cases']) != sorted(protocol['inputs']):
        raise ValueError('Regression denominator changed')
    previous.verify_gt(protocol, plan['cases'])
    for row in plan['cases']:
        if row['size_bin'] != protocol['inputs'][row['tag']]['size_bin']:
            raise ValueError('Size bin changed')
        for anchor in row['anchors'].values():
            if file_hash(anchor['record']) != anchor['sha256']:
                raise ValueError('Anchor changed')
    for row in plan['additional_requests']:
        if file_hash(row['record']) != row['sha256']:
            raise ValueError('Exploratory request changed')
    for path, sha in plan['supplemental_manifests'].items():
        if file_hash(path) != sha:
            raise ValueError('Supplement manifest changed')
        for c in read(path)['cases']:
            for name, expected in c['files'].items():
                if file_hash(Path(path).parent/c['folder']/name) != expected:
                    raise ValueError('Supplement input changed')
    return plan, protocol, decision


def check_current(exp, plan, row, record):
    # Reuse the tested exact-request verifier without changing the historical
    # module's constants (or its report / runtime identity).
    protocol = read(exp/'protocol.json'); info = protocol['inputs'][row['tag']]
    path = Path(row['current']['record']); engine = Path(plan['engine'])
    command = [sys.executable,'-X','utf8','-B','-u',str(engine/'run_flow.py'),info['source'],
               *protocol['parameters'],'--out-dir',str(path.parent)]
    if info['cell']: command += ['--cell',info['cell']]
    if (record['code_files'] != plan['code_files'] or record['experiment_env'] != plan['experiment_env']
            or record['signature'] != digest(dict(code=plan['code_files'],protocol=plan['protocol_sha256'],environment=ENV))
            or record['tag'] != row['tag'] or record['attempt'] != 1 or record['label'] != LABEL
            or record['command'] != command or Path(record['output']).resolve() != path.parent.resolve()
            or record['source_sha256'] != info['sha256'] or file_hash(info['source']) != info['sha256']):
        raise ValueError('Continuation request identity changed: '+row['tag'])


def execute(exp):
    plan, protocol, _ = verify(exp)
    # Delivery is established by the independent digest, not file existence.
    # A missing manifest is damaged evidence, never a new request slot.
    if PUBLISHED_SHA is not None or PUBLISHED.exists():
        # Delivery closes the original request slots. Missing evidence is not
        # permission to create a repeat under an immutable first-attempt label.
        published = published_cases(plan)
        for row in plan['cases']:
            current = load_item(row['current'], protocol)
            check_published_current(row, current, published[row['tag']])
            check_current(exp, plan, row, current)
            if current['audit'].get('status') == 'pending':
                raise ValueError('Published audit missing or stale; use separate explicit reverification')
        return
    engine = Path(plan['engine']); here = Path(__file__).parent
    flags = []
    for name, value in ENV.items():
        flags += ['--'+name.removeprefix('NETLIST2SCHEMATIC_RSI_').lower()+'-experiment', value]
    for number, row in enumerate(plan['cases']):
        if engine_files(engine) != plan['code_files']:
            raise ValueError('Runtime changed during regression')
        path = Path(row['current']['record'])
        if path.exists():
            if read(path)['status'] == 'running':
                raise ValueError('Interrupted request needs explicit accounting')
        else:
            if path.parent.exists(): raise ValueError('First attempt already reserved')
            subprocess.run([sys.executable,'-X','utf8','-B',str(here/'rsi_experiment.py'),'run',
                '--experiment',str(exp),'--engine',str(engine),'--label',LABEL,'--cases',row['tag'],'--final',*flags],
                check=True,cwd=engine)
        check_current(exp, plan, row, read(path))
        if load_item(row['current'],protocol)['audit'].get('status') == 'pending':
            subprocess.run([sys.executable,'-X','utf8','-B',str(here/'rsi_measure.py'),
                '--experiment',str(exp),'--validator-engine',protocol['baseline_engine'],
                '--label',LABEL,'--record',str(path)],check=True,cwd=engine)
        save(exp/FOLDER/'final-progress.json',dict(plan_sha256=file_hash(exp/FOLDER/'final-plan.json'),
             completed=number+1,total=len(plan['cases']),last=row['tag']))


def published_cases(plan):
    """Historical summaries must retain the already delivered first attempts.

    Request identity alone cannot distinguish a repeat of the same command.
    Progress remains in final-progress.json; this report rebuild is archival.
    """
    if not PUBLISHED.is_file() or file_hash(PUBLISHED) != PUBLISHED_SHA:
        raise ValueError('Published continuation results changed')
    document = read(PUBLISHED)
    rows = {r['tag']:r['current'] for r in document['cases']}
    if (document['runtime_commit'] != plan['commit']
            or len(rows) != len(document['cases'])
            or set(rows) != {r['tag'] for r in plan['cases']}):
        raise ValueError('Published continuation scope changed')
    return rows


def check_published_current(row, current, published):
    path = Path(row['current']['record'])
    if not path.is_file() or file_hash(path) != published['record_sha256']:
        raise ValueError('Published first attempt changed: '+row['tag'])
    expected = published['formal_svg_sha256']
    if expected is not None:
        svg = Path(current.get('formal_svg', ''))
        if not svg.is_file() or file_hash(svg) != expected:
            raise ValueError('Published first-attempt SVG changed: '+row['tag'])


def evaluation_complete(cases, counterexamples):
    evidence = [item for row in cases for item in
                (row['current'], *row['anchors'].values())]
    evidence += [row[side] for row in counterexamples for side in ('off','on')]
    return all(item['status'] not in ('not_run','running')
               and item['audit'].get('status') != 'pending' for item in evidence)


def write_summary_archive(exp, result):
    """Do not replace a published report with changed or incomplete evidence."""
    if file_hash(PUBLISHED) != PUBLISHED_SHA:
        raise ValueError('Published continuation results changed')
    text = json.dumps(result,ensure_ascii=False,indent=2)+'\n'
    payload = text.encode('utf-8')
    if result['complete']:
        expected = read(PUBLISHED)['summary_sha256']
        # The published Windows run used CRLF. Check bytes explicitly so a
        # rebuild on another platform cannot silently change the archive.
        encodings = (payload,text.replace('\n','\r\n').encode('utf-8'))
        payload = next((value for value in encodings
                        if hashlib.sha256(value).hexdigest()==expected),None)
        if payload is None:
            raise ValueError('Rebuilt summary differs from the published archive')
        folder = exp/FOLDER/'final-report'
    else:
        folder = exp/FOLDER/'final-report-incomplete'
    path = folder/'summary.json'
    folder.mkdir(parents=True,exist_ok=True)
    if not path.is_file() or path.read_bytes()!=payload:
        path.write_bytes(payload)
    return folder


def summarize(exp):
    plan, protocol, decision_path = verify(exp)
    published = published_cases(plan)
    spec = importlib.util.spec_from_file_location('frozen_continuation_decision', decision_path)
    decision = importlib.util.module_from_spec(spec); spec.loader.exec_module(decision)
    result = dict(version='continuation-summary-v1',runtime_commit=plan['commit'],
                  plan_sha256=file_hash(exp/FOLDER/'final-plan.json'),cases=[],comparisons={})
    for row in plan['cases']:
        current = load_item(row['current'], protocol)
        check_published_current(row, current, published[row['tag']])
        if current['status'] not in ('not_run', 'running'): check_current(exp, plan, row, current)
        item = dict(tag=row['tag'],size_bin=row['size_bin'],current=current,anchors={},comparisons={})
        for name, source in row['anchors'].items():
            a = load_item(dict(record=source['record'],cached=True),protocol)
            item['anchors'][name] = a
            if valid(a) and valid(current) and a['audit'].get('readability') and current['audit'].get('readability'):
                cmp = decision.compare(a['audit']['readability'],current['audit']['readability'],a['audit']['readability'])
            else: cmp = dict(classification='unknown',reason='Incomplete metric coverage; success is reported separately')
            item['comparisons'][name] = dict(cmp,svg_identical=bool(valid(a) and valid(current)
                and file_hash(a['formal_svg'])==file_hash(current['formal_svg'])))
        result['cases'].append(item)
    for name in ('original','previous'):
        rows = [dict(tag=r['tag'],size_bin=r['size_bin'],baseline=r['anchors'][name],current=r['current'],
                     svg_identical=r['comparisons'][name]['svg_identical']) for r in result['cases']]
        result['comparisons'][name] = dict(overall=stats(rows),by_size={key:stats([r for r in rows if r['size_bin']==key])
            for key in sorted({r['size_bin'] for r in rows})},
            readability=dict(Counter(r['comparisons'][name]['classification'] for r in result['cases'])))
        aggregate = [dict(id=r['tag'],baseline_success=valid(r['anchors'][name]) and r['anchors'][name].get('routing_stage')!='bus_fallback',
            candidate_success=valid(r['current']) and r['current'].get('routing_stage')!='bus_fallback',
            baseline_bus=valid(r['anchors'][name]) and r['anchors'][name].get('routing_stage')=='bus_fallback',
            candidate_bus=valid(r['current']) and r['current'].get('routing_stage')=='bus_fallback',
            comparison=r['comparisons'][name]) for r in result['cases']]
        result['comparisons'][name]['frozen_quality_gate'] = decision.aggregate(aggregate,[r['tag'] for r in result['cases']])
    result['metric_coverage'] = {side:{metric:dict(Counter((r['current'] if side=='current' else r['anchors'][side])
        ['audit'].get('readability',{}).get('metrics',{}).get(metric,{}).get('state','unknown') for r in result['cases']))
        for metric in decision.POLICY['active_metrics']} for side in ('current','previous','original')}
    result['additional_requests'] = [dict(path=r['record'],**{k:read(r['record'])[k]
        for k in ('tag','label','status','total_seconds')}) for r in plan['additional_requests']]
    result['additional_request_seconds'] = sum(r['total_seconds'] for r in result['additional_requests'])
    result['counterexamples'] = []
    frozen_extras = {r['record']:r for r in plan['additional_requests']}
    for path in plan['supplemental_manifests']:
        manifest = read(path)
        prefix = 'continuation-controls' if manifest['problem']=='inline' else 'continuation-island-controls'
        for case in manifest['cases']:
            item = dict(tag=case['tag'],source=case['source'],source_url=case['source_url'],
                        role=case['role'],problem=manifest['problem'])
            for side in ('off','on'):
                record = str(exp/'runs'/(prefix+'-'+side)/case['tag']/'attempt-01/experiment-record.json')
                if record not in frozen_extras: raise ValueError('Unfrozen counterexample request')
                item[side] = load_item(dict(record=record,cached=True),protocol)
            item['svg_identical'] = bool(valid(item['off']) and valid(item['on'])
                and file_hash(item['off']['formal_svg'])==file_hash(item['on']['formal_svg']))
            result['counterexamples'].append(item)
    result['complete'] = evaluation_complete(result['cases'], result['counterexamples'])
    if not result['complete']:
        for comparison in result['comparisons'].values():
            comparison['frozen_quality_gate'] = dict(eligible_against_this_reference=False,reasons=['incomplete_evaluation'])
    folder = write_summary_archive(exp,result)
    render(folder,result,protocol)
    return result


def render(folder,result,protocol):
    def pic(path):
        return '<img loading="lazy" src="data:image/svg+xml;base64,'+base64.b64encode(Path(path).read_bytes()).decode()+'">'
    def caption(r):
        if not valid(r): return '没有完整合法成品；'+escape(r['status'])
        m = r['audit']['metrics']
        return f"线长 {m['wirelength']:.0f} · 交叉 {m['crossings']} · 折角 {m['bends']} · {r['total_seconds']:.2f}秒"
    body = ['<!doctype html><html lang="zh"><meta charset="utf-8"><title>布局续轮：100例最终对照</title><style>body{font:15px Arial,"Microsoft YaHei",sans-serif;color:#243346;margin:24px}h1{font-size:25px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}article{border-top:2px solid #aebfcf;margin-top:28px}section{border:1px solid #cbd5e1;padding:12px}img{width:100%;height:470px;object-fit:contain}pre{white-space:pre-wrap;font-size:12px}p{line-height:1.6}</style><h1>布局续轮：GT／上一轮／新版</h1><p>同一100例回归，固定网表、符号、种子、20,000次请求迭代和120秒端到端上限。每例只运行一次最终请求；旧图不输入生成器。三项实验策略默认关闭，不合入main。指标未知不记零，数值变化不自动证明更美观。</p>']
    body.append('<p>整体评估完成：'+str(result['complete'])+'。未完成时的数字仅为进度，不能作为最终结论。</p>')
    for name, title in [('previous','相对3acd9b87上一轮'),('original','相对原生产版本')]:
        stats_ = result['comparisons'][name]; a,b = stats_['overall']['baseline'],stats_['overall']['current']
        body.append('<h2>'+title+'</h2><p>完整普通成功 '+str(a['ordinary_success'])+' → '+str(b['ordinary_success'])+
            '；总线 '+str(a['bus_success'])+' → '+str(b['bus_success'])+'；总请求耗时 '+f"{a['total_request_seconds']:.1f} → {b['total_request_seconds']:.1f}秒"+
            '；正式SVG相同 '+str(stats_['overall']['identical_verified_svg'])+'/100。</p><details><summary>分档、速度及完整多目标统计</summary><pre>'+escape(json.dumps(stats_,ensure_ascii=False,indent=2))+'</pre></details>')
    changed = [r for r in result['cases'] if not r['comparisons']['previous']['svg_identical']]
    body.append('<p>变化／失败：'+', '.join('<a href="#'+r['tag']+'">'+r['tag']+'</a>' for r in changed)+'</p>')
    body.append('<details><summary>可读性指标覆盖与未知项</summary><pre>'+escape(json.dumps(result['metric_coverage'],ensure_ascii=False,indent=2))+'</pre></details>')
    for r in result['cases']:
        source=Path(protocol['inputs'][r['tag']]['source'])
        body.append('<article id="'+r['tag']+'"><h2>'+r['tag']+' · '+r['size_bin']+'</h2><p>冻结可读性判断：'+escape(r['comparisons']['previous']['classification'])+'</p><div class="grid"><section><b>GT</b>'+pic(source.with_name('gt.svg'))+'</section>')
        for title,item in [('上一轮3acd9b87',r['anchors']['previous']),('本轮实验',r['current'])]:
            body.append('<section><b>'+title+'</b><p>'+caption(item)+'</p>'+(pic(item['formal_svg']) if valid(item) else '')+'</section>')
        body.append('</div><details><summary>原生产版与输入网表</summary>'+ (pic(r['anchors']['original']['formal_svg']) if valid(r['anchors']['original']) else '<p>原生产版未完整成功</p>')+'<pre>'+escape(source.read_text(encoding='utf-8-sig'))+'</pre></details></article>')
    body.append('<h2>预先选定的独立反例</h2><p>inline组验证前两轮开关，islands组验证三轮组合；代码版本与完整请求已分别冻结。不是独立正例，不能证明收益泛化。</p>')
    for r in result['counterexamples']:
        body.append('<article><h2>'+r['tag']+'</h2><p>开关前后SVG相同：'+str(r['svg_identical'])+'</p><div class="grid"><section><b>GT</b>'+pic(Path(r['source']).with_name('gt.svg'))+'</section>')
        for side in ('off','on'):
            item=r[side]
            body.append('<section><b>'+side+'</b><p>'+caption(item)+'</p>'+(pic(item['formal_svg']) if valid(item) else '')+'</section>')
        body.append('</div></article>')
    body.append('<h2>范围与成本</h2><p>本轮只取得4份新反例，没有取得独立真实正例；不声称已证明正例泛化。P-ar-1722上一轮已见，本轮只作回归。探索请求额外成本 '+f"{result['additional_request_seconds']:.2f}"+'秒，不计入100例最终请求均值。所有失败与退步保留，完整记录见summary.json。</p></html>')
    (folder/'index.html').write_text(''.join(body),encoding='utf-8')


def main():
    p=argparse.ArgumentParser(__doc__);p.add_argument('mode',choices=('prepare','run','summary'))
    p.add_argument('--experiment',required=True,type=Path);p.add_argument('--engine',type=Path);p.add_argument('--commit')
    args=p.parse_args();exp=args.experiment.resolve()
    if args.mode=='prepare': prepare(exp,args.engine.resolve(),args.commit)
    elif args.mode=='run': execute(exp)
    else: print(json.dumps(summarize(exp)['comparisons'],ensure_ascii=False))


if __name__ == '__main__': main()

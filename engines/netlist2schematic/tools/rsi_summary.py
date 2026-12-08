"""Aggregate the frozen final roster, including failures and partial metrics."""
from __future__ import annotations
import argparse
from collections import Counter
from html import escape
import importlib.util
import math
from pathlib import Path

from rsi_experiment import file_hash, read, save
from rsi_final import validate_plan, validate_record
from rsi_measure import checked_audit, verify_validator


def percentile(values, fraction):
    if not values:
        return None
    values = sorted(values)
    x = (len(values) - 1) * fraction
    low, high = math.floor(x), math.ceil(x)
    return values[low] + (values[high]-values[low]) * (x-low)


def load_item(item, protocol):
    path = Path(item['record'])
    if not path.is_file():
        return {'status':'not_run', 'audit':{'status':'pending'}}
    row = read(path)
    audit_path = path.parent/'independent-audit.json'
    row['audit'] = read(audit_path) if audit_path.exists() else {'status':'pending'}
    row['audit'] = checked_audit(path, row, row['audit'], protocol)
    row['record_sha256'] = file_hash(path)
    row['cached'] = item['cached']
    return row


def valid(row):
    return row['audit'].get('status') == 'valid'


def ordinary(row):
    return valid(row) and row.get('routing_stage') != 'bus_fallback'


def internal_budget_failure(row):
    """Report inner budget exhaustion separately from the outer process timeout."""
    if valid(row) or row.get('status') in ('timeout', 'running', 'not_run'):
        return False
    def contains_budget(value):
        if isinstance(value, dict):
            return value.get('reason') == 'time_budget' or any(contains_budget(v) for v in value.values())
        if isinstance(value, list):
            return any(contains_budget(v) for v in value)
        return False
    return contains_budget(row.get('failure', {}))


def stats(rows):
    out = {'requests':len(rows)}
    paired = [row for row in rows if all(ordinary(row[side]) for side in ('baseline','current'))]
    for side in ('baseline', 'current'):
        sample = [row[side] for row in rows]
        success_times = [r['total_seconds'] for r in sample if ordinary(r)]
        matched_times = [r[side]['total_seconds'] for r in paired]
        out[side] = {
            'ordinary_success':sum(ordinary(r) for r in sample),
            'bus_success':sum(valid(r) and r.get('routing_stage') == 'bus_fallback' for r in sample),
            'timeouts':sum(r['status'] == 'timeout' for r in sample),
            'internal_budget_exhausted_failures':sum(internal_budget_failure(r) for r in sample),
            'not_run':sum(r['status'] == 'not_run' for r in sample),
            'pending_audit':sum(r['audit'].get('status') == 'pending' and r['status'] != 'not_run' for r in sample),
            'invalid_or_no_formal_output':sum(r['audit'].get('status') not in ('valid','pending') and r['status'] not in ('not_run','timeout') for r in sample),
            'total_request_seconds':sum(r.get('total_seconds',0) for r in sample),
            'success_p50_seconds':percentile(success_times, .5),
            'success_p90_seconds':percentile(success_times, .9),
            'matched_success_count':len(paired),
            'matched_p50_seconds':percentile(matched_times, .5),
            'matched_p90_seconds':percentile(matched_times, .9),
            'first_legal_observation_count':sum(r['audit'].get('first_legal_timing',{}).get('seconds') is not None for r in sample),
            'stage_counts':dict(Counter(r.get('routing_stage','none') for r in sample)),
            'selected_candidate_counts':dict(Counter(str((r.get('candidate_pipeline') or {}).get('selected_candidate','none')) for r in sample)),
            'reference_candidate_successes':sum(ordinary(r) and (r.get('candidate_pipeline') or {}).get('reference_fallback_used',False) for r in sample),
            'paired_signal_totals':{metric:sum(r[side]['audit'].get('metrics',{}).get(metric,0) for r in paired)
                                     for metric in ('wirelength','crossings','bends')},
        }
    out['identical_verified_svg'] = sum(row['svg_identical'] for row in rows)
    return out


def verified_scope(experiment):
    experiment = Path(experiment)
    plan = read(experiment/'final-plan.json')
    protocol = read(experiment/'protocol.json')
    validate_plan(experiment, plan, protocol)
    verify_validator(plan['baseline_engine'], protocol)
    manifest_path = experiment/'measurement-relations-v2/manifest.json'
    if (file_hash(experiment/'protocol.json') != plan['protocol_sha256'] or
            file_hash(manifest_path) != plan['measurement_manifest_sha256']):
        raise ValueError('Frozen summary scope changed')
    progress = experiment/'final-progress.json'
    if progress.exists() and read(progress)['plan_sha256'] != file_hash(experiment/'final-plan.json'):
        raise ValueError('Final request plan changed')
    manifest = read(manifest_path)
    decision_path = Path(protocol['evaluator']).parent/'decision.py'
    if str(decision_path) not in manifest['evaluator_files'] or str(Path(protocol['evaluator'])) not in manifest['evaluator_files']:
        raise ValueError('Decision and standard must both have frozen hashes')
    for path, expected in manifest['evaluator_files'].items():
        if file_hash(path) != expected:
            raise ValueError('Frozen evaluator changed: '+path)
    return plan, protocol, decision_path


def summarize(experiment):
    experiment = Path(experiment)
    plan, protocol, decision_path = verified_scope(experiment)
    spec = importlib.util.spec_from_file_location('frozen_rsi_decision', decision_path)
    decision = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(decision)
    rows, aggregate_inputs = [], []
    for entry in plan['cases']:
        a, b = load_item(entry['baseline'], protocol), load_item(entry['current'], protocol)
        for side, item in [('baseline',a),('current',b)]:
            if item['status'] not in ('not_run','running'):
                validate_record(plan,entry,side,protocol,item)
        same = bool(valid(a) and valid(b) and file_hash(a['formal_svg']) == file_hash(b['formal_svg']))
        if valid(a) and valid(b) and a['audit'].get('readability') and b['audit'].get('readability'):
            comparison = decision.compare(a['audit']['readability'], b['audit']['readability'], a['audit']['readability'])
        else:
            comparison = {'classification':'unknown', 'review_flags':[],
                          'reason':'Missing independent metric coverage; validity reported separately'}
        row = {**entry, 'baseline':a, 'current':b, 'svg_identical':same, 'comparison':comparison}
        rows.append(row)
        aggregate_inputs.append({'id':entry['tag'], 'baseline_success':ordinary(a),
            'candidate_success':ordinary(b), 'baseline_bus':valid(a) and not ordinary(a),
            'candidate_bus':valid(b) and not ordinary(b), 'comparison':comparison})
    main = stats(rows)
    grouped = {key:stats([r for r in rows if r['size_bin'] == key])
               for key in sorted({r['size_bin'] for r in rows})}
    subsets = {key:stats([r for r in rows if r['subset'] == key]) for key in ('development','holdout')}
    reviewed_records = {str(Path(entry[side]['record']).resolve()) for entry in plan['cases'] for side in ('baseline','current')}
    extra = []
    for path in sorted((experiment/'runs').glob('*/*/attempt-*/experiment-record.json')):
        if str(path.resolve()) not in reviewed_records:
            rec = read(path)
            extra.append({'path':str(path),'tag':rec['tag'],'label':rec['label'],
                          'status':rec['status'],'seconds':rec.get('total_seconds',0),
                          'supplement':bool(rec.get('supplement'))})
    complete = all(r[side]['status'] not in ('not_run','running') and
                   r[side]['audit']['status'] != 'pending'
                   for r in rows for side in ('baseline','current'))
    quality_gate = (decision.aggregate(aggregate_inputs, [r['tag'] for r in rows]) if complete else
                    {'eligible_against_this_reference':False,'reasons':['incomplete_evaluation']})
    result = {'version':'rsi-final-summary-v1', 'complete':complete,
        'plan_sha256':file_hash(experiment/'final-plan.json'),
        'summary':main, 'by_size':grouped, 'by_subset':subsets,
        'frozen_quality_gate':quality_gate,
        'additional_experiment_requests':extra,
        'additional_experiment_seconds':sum(r['seconds'] for r in extra),
        'all_requests_seconds':main['baseline']['total_request_seconds']+main['current']['total_request_seconds']+sum(r['seconds'] for r in extra),
        'metric_coverage':{side:{name:dict(Counter(
            r[side]['audit'].get('readability',{}).get('metrics',{}).get(name,{}).get('state','unknown')
            for r in rows if ordinary(r[side]))) for name in decision.POLICY['active_metrics']}
            for side in ('baseline','current')},
        'cases':rows, 'production_enabled':False,
        'notes':['Unknown structure/attachment/label coverage is not zero.',
                 'Identical SVG is separate unchanged-image evidence, not full metric coverage.',
                 'First baseline pilot outcomes reused without selecting fastest/best repeats.',
                 'End-to-end request time includes failed attempts; independent experiment auditing is recorded separately.',
                 'GT is a visual reference, not an optimization input or an asserted metric ground truth.']}
    return result


def render(result):
    def num(v):
        return '未知' if v is None else f'{v:.2f}'
    table=[]
    for title, group in [('全部100例',result['summary']), *result['by_size'].items(), *result['by_subset'].items()]:
        a,b = group['baseline'],group['current']
        table.append('<tr>'+''.join('<td>'+escape(str(x))+'</td>' for x in (
            title,group['requests'],f"{a['ordinary_success']} → {b['ordinary_success']}",
            f"{a['bus_success']} → {b['bus_success']}",f"{a['timeouts']} → {b['timeouts']}",
            f"{a['internal_budget_exhausted_failures']} → {b['internal_budget_exhausted_failures']}",
            f"{num(a['matched_p50_seconds'])} → {num(b['matched_p50_seconds'])}",
            f"{num(a['matched_p90_seconds'])} → {num(b['matched_p90_seconds'])}",
            f"{num(a['total_request_seconds'])} → {num(b['total_request_seconds'])}"))+'</tr>')
    flags=[]
    for row in result['cases']:
        a,b=row['baseline'],row['current']
        if ordinary(a) and not ordinary(b) or row['comparison'].get('review_flags'):
            flags.append(f"<li>{escape(row['tag'])}：需独立复核；请在图对页查看</li>")
    return '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>RSI 100例阶段统计</title>
<style>body{font:16px/1.65 system-ui;margin:32px;color:#253247}table{border-collapse:collapse;width:100%}td,th{padding:10px;border:1px solid #c9d2df;text-align:left}th{background:#edf2f8}a{color:#2458a8}code{white-space:pre-wrap}</style>
<h1>100例：冻结基线与实验版</h1>'''+('<p>已完成全部成对运行和独立复验。</p>' if result['complete'] else '<p><strong>尚未完成：这是进度预览，未运行不能作为失败或收益结论。</strong></p>')+'''<p>相同输入、资源、种子，串行120秒总上限；每项“旧 → 新”。仅实验分支，未合入 main，生产默认关闭。</p>
<p><a href="pictures/index.html">查看100例 GT／基线／新版图对</a> · <a href="summary.json">下载完整测量记录</a></p>
<table><thead><tr><th>规模／子集</th><th>请求数</th><th>普通合法</th><th>bus</th><th>外层超时</th><th>失败且含内部预算耗尽诊断</th><th>共同成功P50秒</th><th>共同成功P90秒</th><th>全部请求秒</th></tr></thead><tbody>'''+''.join(table)+'''</tbody></table>
<p>速度分位数只比较双方普通成功的相同样例；总成本包括失败。计时从启动网表请求到正式SVG/JSON写出并进程结束，实验额外独立复验不冒充产品耗时。</p>
<h2>可读性判断边界</h2><p>复杂区域、部分附件方向及文字清晰度尚有未知项，不将缺失记零。相同SVG只证明该图没有视觉改变；新增成功不等于比GT更美。</p><pre>'''+escape(str(result['frozen_quality_gate']))+'''</pre>
<h2>需要看图的退步或失败</h2><ul>'''+''.join(flags)+'''</ul><p>补充集及试验重复的耗时单列，未混入主100例的分母。保留测试只在本次收尾评测使用，之后不据此继续调参。</p></html>'''


if __name__ == '__main__':
    parser=argparse.ArgumentParser(__doc__)
    parser.add_argument('--experiment',required=True,type=Path)
    parser.add_argument('--out-dir',required=True,type=Path)
    args=parser.parse_args()
    result=summarize(args.experiment)
    args.out_dir.mkdir(parents=True,exist_ok=True)
    save(args.out_dir/'summary.json',result)
    (args.out_dir/'index.html').write_text(render(result),encoding='utf-8')
    print(result['summary'])

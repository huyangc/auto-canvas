"""Five-panel layout study: GT, current baseline, same-run C2/C3, winner.

Only exports independently checked saved artifacts. No generation, new
candidate runs, simplification, or aesthetic acceptance is performed here.
"""
import argparse
import base64
from html import escape
from pathlib import Path
import sys
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rsi_candidate_review import build_case
from rsi_experiment import file_hash, read, save
from rsi_measure import checked_audit
from rsi_replay import request_timing, verify_request_parameters, load_verified_side
from rsi_comparison import compare_audits, frozen_case_scope, load_frozen_anchor, load_frozen_decision
from rsi_layout_changes import describe as describe_changes
from rsi_layout_continuation import records as continued_records


def baseline_records(experiment, roster_path, tags):
    """Reuse previously completed identical baseline requests, never best-of runs."""
    roster = read(roster_path)
    if (roster.get('version') != 'layout-baseline-roster-v1'
            or roster['protocol_sha256'] != file_hash(Path(experiment)/'protocol.json')):
        raise ValueError('Baseline roster belongs to a different protocol')
    paths = {}
    for tag in tags:
        item = roster['cases'][tag]
        path = Path(item['record'])
        if file_hash(path) != item['record_sha256']:
            raise ValueError('Pinned baseline request changed: ' + tag)
        record = read(path)
        if (record['code_files'] != roster['code_files']
                or record['production_defaults'] is not True
                or record['tag'] != tag):
            raise ValueError('Baseline runtime or case differs from roster: ' + tag)
        paths[tag] = path
    return paths


def verify_plan_record(record, plan, tag):
    """A valid artifact must also belong to the named treatment/baseline."""
    if (record.get('tag') != tag or tag not in plan['cases']
            or any(record.get(key) != plan[key] for key in ('code_files', 'production_defaults'))
            or record.get('experiment_env') != plan['environment']):
        raise ValueError('Panel request differs from its batch plan: ' + tag)


def presentation_selection_note(eligibility):
    """Describe only the certification actually recorded by the selector."""
    if not eligibility:
        return ''
    rejected = [str(c['candidate_id']) for c in eligibility['checks'] if c['status'] == 'failed']
    prefix = '候选'+','.join(rejected)+'的正式展示预检失败。' if rejected else ''
    if eligibility.get('stop_reason') == 'valid':
        return prefix+'最终选中候选的正式展示预检通过；仍需最终独立出图复验。'
    if eligibility.get('stop_reason') == 'no_verified_presentation':
        return prefix+'没有候选通过预检，保留原生首选及失败诊断；不代表正式交付成功。'
    return prefix+'最终选中候选的展示预检未完成，资格仍未知；以最终独立出图复验为准。'


def build(experiment, before, after, output, *, round_zero=None, baseline_roster=None,
          after_roster=None):
    started = perf_counter()
    experiment, output = Path(experiment), Path(output)
    if output.exists():
        raise ValueError('Use a new output directory')
    protocol = read(experiment/'protocol.json')
    if bool(before) == bool(baseline_roster):
        raise ValueError('Choose exactly one baseline label or frozen request roster')
    if bool(after) == bool(after_roster):
        raise ValueError('Choose exactly one after label or continuation roster')
    if after_roster:
        after_paths, continuation = continued_records(experiment, after_roster)
        after_plan = dict(cases=list(after_paths))
        plans = []
    else:
        after_plan = read(experiment/'runs'/after/'request-plan.json')
        plans = [after_plan]
        after_paths = {tag: experiment/'runs'/after/tag/'attempt-01/experiment-record.json'
                       for tag in after_plan['cases']}
        continuation = None
    if baseline_roster:
        before_paths = baseline_records(experiment, baseline_roster, after_plan['cases'])
    else:
        old_plan = read(experiment/'runs'/before/'request-plan.json')
        plans.append(old_plan)
        if old_plan['cases'] != after_plan['cases']:
            raise ValueError('Same ordered case list required')
        before_paths = {tag: experiment/'runs'/before/tag/'attempt-01/experiment-record.json'
                        for tag in after_plan['cases']}
    if any(p['protocol_sha256'] != file_hash(experiment/'protocol.json') for p in plans):
        raise ValueError('Request belongs to a different frozen protocol')
    if file_hash(protocol['manifest']) != protocol['manifest_sha256']:
        raise ValueError('Dataset manifest changed')
    manifest = read(protocol['manifest'])
    cases = {c['tag']: c for c in manifest['cases']}
    decision = load_frozen_decision(experiment) if round_zero else None
    zero = ({row['tag']: row['base'] for row in load_frozen_anchor(experiment, round_zero)['cases']}
            if round_zero else {})
    output.mkdir(parents=True)
    html = ['<!doctype html><html lang="zh"><meta charset="utf-8"><title>布局对照</title>',
        '<style>body{font:16px/1.5 system-ui;margin:20px}main{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}',
        'article{border:1px solid #ccc;padding:8px}img{width:100%;height:470px;object-fit:contain;cursor:zoom-in}pre{white-space:pre-wrap}',
        'dialog{width:95vw;height:90vh;padding:10px}dialog img{height:calc(100% - 40px);cursor:default}button{padding:6px 16px}details{margin:8px 0}',
        'nav{position:sticky;top:0;background:white;padding:12px;border:1px solid #ccc;z-index:1}input{padding:6px}</style>',
        '<h1>布局对照：GT／基线／同次候选2／同次候选3／最终结果</h1>',
        '<p>未重跑布局、布线或缩线；失败不补图。候选图展示选图时线路，最终结果沿用该次正式交付。',
        '以下几何指标不是整体审美结论，冻结 standard 的覆盖缺口仍须另行报告。点击图片可放大。</p>',
        '<nav><label>查找图号/标题 <input id="query"></label> '
        '<label><input type="checkbox" id="changed">仅看器件相对位置变化或失败的图</label> '
        '<span id="shown"></span></nav>']
    if continuation:
        html.append('<p>本批处理曾中断，保留已完成请求，并以相同代码、参数续跑未完成部分。'
                    '中断请求单列保留，不计为已完成出图；已结束的失败请求不会被后来成功覆盖。'
                    '中断图号：'+escape(', '.join(item['tag'] for item in continuation['interruptions']))+'</p>')
    rows = []
    def picture(path):
        if not path:
            return '<p>未生成合法图</p>'
        return '<img src="data:image/svg+xml;base64,' + base64.b64encode(Path(path).read_bytes()).decode() + '">'
    for tag in after_plan['cases']:
        sides = []
        side_plans = (None if baseline_roster else old_plan,
                      None if after_roster else after_plan)
        for path, plan in zip((before_paths[tag], after_paths[tag]), side_plans):
            record = read(path)
            if plan is not None:
                verify_plan_record(record, plan, tag)
            verify_request_parameters(record, protocol, tag, path)
            audit = checked_audit(path, record, read(path.with_name('independent-audit.json')), protocol)
            if audit['status'] == 'pending':
                raise ValueError('Audit no longer current: ' + str(path))
            sides.append(dict(path=str(path), record_sha256=file_hash(path), record=record, audit=audit,
                              timing=request_timing(record)))
        gt = Path(protocol['manifest']).parent/cases[tag]['folder']/'gt.svg'
        if file_hash(gt) != cases[tag]['files']['gt.svg']:
            raise ValueError('GT changed')
        new = Path(sides[1]['path']).parent
        archive = new/'candidates/manifest.json'
        flow_result = new/'flow-result.json'
        review = (build_case(archive, output/tag, gt=gt,
                            flow_result=flow_result if flow_result.exists() else None, title=tag)
                  if archive.exists() else dict(candidates={}, selected_candidate=None,
                                               selection=None, export_seconds=0))
        old, current = (s['record'] for s in sides)
        changes = (describe_changes(read(old['placement']), read(current['placement']))
                   if all(s['audit']['status'] == 'valid' for s in sides)
                   else dict(state='unknown', reason='one_or_both_requests_invalid'))
        measured = None
        if decision is not None:
            zero_record, zero_audit = load_verified_side(zero[tag], protocol, tag)
            scope = frozen_case_scope(experiment, tag, 40)
            measured = dict(
                before=compare_audits(decision, sides[0]['audit'], sides[1]['audit'], zero_audit,
                                      scope_hash=scope, unit_h=40),
                round_zero=compare_audits(decision, zero_audit, sides[1]['audit'], zero_audit,
                                          scope_hash=scope, unit_h=40))
            for view, records in ((measured['before'], (old, current, zero_record)),
                                  (measured['round_zero'], (zero_record, current))):
                if any(r.get('routing_stage') == 'bus_fallback' for r in records):
                    view['formal'] = dict(classification='invalid', reason='Bus is not an ordinary layout')
                    view['supported'] = dict(classification='unavailable', automatic_promotion=False)
        panels = [('GT', str(gt), None), ('基线', old.get('formal_svg') if sides[0]['audit']['status']=='valid' else None,
                                       old.get('metrics', old['status']))]
        for cid in ('2', '3'):
            c = review['candidates'].get(cid, dict(status='not_archived'))
            panels.append(('候选'+cid, c.get('formal_svg'), c.get('metrics', c['status'])))
        panels.append(('最终选中 '+str(review.get('selected_candidate')),
                       current.get('formal_svg') if sides[1]['audit']['status']=='valid' else None,
                       current.get('metrics', current['status'])))
        differs = changes.get('changed_count', 1) > 0
        html.append('<section id="'+escape(tag)+'" data-changed="'+str(int(differs))+'"><h2>'
                    +escape(tag+' · '+cases[tag]['title'])+'</h2>')
        html.append('<p>器件相对位置变化：'+escape(str(changes.get('changed_count', '未知')))
                    +'。忽略整体平移与左右翻转；这不是改善数量或审美评分。</p>')
        if sides[1]['audit']['status'] != 'valid':
            display = current.get('flow_result', {}).get('display', {})
            reason = (display.get('error') or current.get('failure', {}).get('reason')
                      or sides[1]['audit'].get('reason') or current['status'])
            html.append('<p><strong>本次未完成合格交付：</strong>'+escape(str(reason))
                        +'。原生线路或个别候选成功不代表正式成品成功；不使用历史图片补位。</p>')
        if measured:
            view = measured['before']
            html.append('<p>冻结标准完整判定：'+escape(view['formal']['classification'])
                        +'；可计算部分：'+escape(view['supported']['classification'])
                        +'。未知指标保持未知；工程师图对复核另行记录，不冒充已补齐的量化结果。</p><details><summary>双参照指标、覆盖缺口</summary><pre>'
                        +escape(str(measured))+'</pre></details>')
        timings = [side['timing'].get('generation_seconds') for side in sides]
        html.append('<p>生成时间：'+ ' → '.join('未知' if t is None else f'{t:.2f}秒' for t in timings)
                    +f'；本页候选复验与绘制：{review["export_seconds"]:.2f}秒。</p>')
        selection = review.get('selection') or {}
        choice = review.get('selected_candidate')
        reason = ('先比较折角，再比较交叉，最后比较线长；并列时按候选编号。'
                  if selection.get('policy') == 'bends-crossings-wirelength-v1' else '详见实际选择记录。')
        reason += presentation_selection_note(selection.get('presentation_eligibility'))
        html.append('<p>程序选中候选 '+escape(str(choice))+'：'+reason+'</p>')
        html.append('<details><summary>完整选图与耗时记录</summary><pre>'+escape(str(dict(selection=selection,
            timing={key:side['timing'] for key,side in zip(('before','after'),sides)})))+'</pre></details><main>')
        for label, image, metrics in panels:
            description = (f'线长 {metrics.get("wirelength", "未知")} · 交叉 {metrics.get("crossings", "未知")} · 折角 {metrics.get("bends", "未知")}'
                           if isinstance(metrics, dict) else str(metrics) if metrics is not None else '人工参考')
            html.append('<article><b>'+escape(label)+'</b><p>'+escape(description)+'</p>'+picture(image)+'</article>')
        html.append('</main></section>')
        rows.append(dict(tag=tag, before=sides[0], after=sides[1], candidate_review=review,
                         frozen_comparison=measured,
                         layout_changes=changes,
                         visual_acceptance='pending', counts_as_layout_improvement=False))
    html.append('<dialog id="zoom"><button onclick="this.parentElement.close()">关闭</button><img></dialog>'
                '<script>document.querySelectorAll("article img").forEach(i=>i.onclick=()=>{'
                'let d=document.getElementById("zoom");d.querySelector("img").src=i.src;d.showModal();});'
                'function filter(){let n=0,qs=document.getElementById("query").value.toLowerCase().split(/[,，]/).map(q=>q.trim()).filter(Boolean),'
                'c=document.getElementById("changed").checked;document.querySelectorAll("section").forEach(s=>{'
                's.hidden=!((!qs.length||qs.some(q=>s.querySelector("h2").textContent.toLowerCase().includes(q)))&&(!c||s.dataset.changed==="1"));'
                'if(!s.hidden)n++;});document.getElementById("shown").textContent=n+" 张";}'
                'document.getElementById("query").value=new URLSearchParams(location.search).get("cases")||"";'
                'document.getElementById("query").oninput=filter;document.getElementById("changed").onchange=filter;filter();'
                '</script></html>')
    (output/'index.html').write_text(''.join(html), encoding='utf8')
    report = dict(version='layout-round-panel-v4', protocol_sha256=file_hash(experiment/'protocol.json'),
                  before=before, after=after, cases=rows, export_seconds=perf_counter()-started,
                  baseline_roster=str(baseline_roster) if baseline_roster else None,
                  baseline_roster_sha256=file_hash(baseline_roster) if baseline_roster else None,
                  after_roster=str(after_roster) if after_roster else None,
                  after_roster_sha256=file_hash(after_roster) if after_roster else None,
                  continuation=continuation,
                  round_zero=str(round_zero) if round_zero else None,
                  round_zero_sha256=file_hash(round_zero) if round_zero else None,
                  no_generation=True, no_automatic_promotion=True)
    save(output/'comparison.json', report)
    print(output/'index.html')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    for name in ('experiment', 'output'):
        parser.add_argument('--'+name, required=True)
    after_group = parser.add_mutually_exclusive_group(required=True)
    after_group.add_argument('--after')
    after_group.add_argument('--after-roster')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--before')
    group.add_argument('--baseline-roster')
    parser.add_argument('--round-zero')
    args = parser.parse_args()
    build(args.experiment, args.before, args.after, args.output, round_zero=args.round_zero,
          baseline_roster=args.baseline_roster, after_roster=args.after_roster)

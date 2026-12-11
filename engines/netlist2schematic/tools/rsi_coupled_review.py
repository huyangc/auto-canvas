"""Bound audited same-input pairs and actual candidate snapshots in one page."""
import argparse
import base64
from html import escape
import json
from pathlib import Path

from rsi_experiment import read, save, file_hash
from rsi_candidate_review import build_case
from rsi_layout_panel import verify_plan_record
from rsi_replay import verify_request_parameters
from rsi_measure import checked_audit
from rsi_comparison import compare_audits, frozen_case_scope, load_frozen_decision, load_frozen_anchor
from rsi_replay import request_timing, load_verified_side
from rsi_layout_summary import summarize_rows


def bound_record(root, label, tag, protocol):
    path = root/'runs'/label/tag/'attempt-01/experiment-record.json'
    record, audit = read(path), read(path.with_name('independent-audit.json'))
    plan = read(root/'runs'/label/'request-plan.json')
    info = protocol['inputs'][tag]
    verify_request_parameters(record, protocol, tag, path)
    verify_plan_record(record, plan, tag)
    if (record['tag'] != tag or record['label'] != label or tag not in plan['cases']
            or Path(record['source']).resolve() != Path(info['source']).resolve()
            or record['source_sha256'] != info['sha256']
            or file_hash(record['source']) != info['sha256']
            or Path(record['output']).resolve() != path.parent.resolve()
            or record['code_files'] != plan['code_files']
            or plan['protocol_sha256'] != file_hash(root/'protocol.json')
            or audit['record_sha256'] != file_hash(path)):
        raise ValueError('Mismatched or stale comparison record: '+str(path))
    audit = checked_audit(path, record, audit, protocol)
    if audit['status'] == 'pending':
        raise ValueError('Independent audit needs revalidation: '+str(path))
    if audit['status'] == 'valid':
        if (not all(Path(record[key]).resolve().is_relative_to(path.parent.resolve())
                    for key in ('placement','formal_svg'))
                or audit['native_sha256'] != file_hash(record['placement'])
                or audit['formal_svg_sha256'] != file_hash(record['formal_svg'])):
            raise ValueError('Saved drawing changed: '+str(path))
    return record, audit


def bound_archive(path, info):
    """Bind failed-run snapshots too: a delivery is not always available."""
    archive = read(path)
    snapshots=[]
    for item in archive.get('snapshots', {}).values():
        candidate=Path(item['path']).resolve()
        if not candidate.is_relative_to(path.parent.resolve()) or file_hash(candidate)!=item['sha256']:
            raise ValueError('Unbound candidate snapshot: '+str(candidate))
        snapshots.append(read(candidate))
    for data in [archive, *snapshots]:
        if (Path(data['source_netlist']).resolve() != Path(info['source']).resolve()
                or data['source_sha256'] != info['sha256']
                or data.get('source_cell') != info.get('cell')):
            raise ValueError('Candidate archive belongs to a different request: '+str(path))
    return archive


def image(path):
    return '<img loading="lazy" src="data:image/svg+xml;base64,'+base64.b64encode(Path(path).read_bytes()).decode()+'">'


def verified_timing(record, audit):
    """Keep request cost, but only validated deliveries are generation samples."""
    timing=request_timing(record)
    if audit.get('status')!='valid':
        timing.update(generation_seconds=None,basis='no independently verified delivery')
    return timing


def final_panel(title, record, audit):
    """Use the same measured delivery boundary as the aggregate report."""
    timing=verified_timing(record,audit)
    text=dict(status=audit['status'],
        metrics=record.get('metrics') if audit['status']=='valid' else None,
        **timing,stage=record.get('routing_stage'))
    return '<article><b>'+escape(title)+'</b><pre>'+escape(json.dumps(text,ensure_ascii=False,indent=2))+'</pre>'+(
        image(record['formal_svg']) if audit['status']=='valid' else '<p>无已验收成品</p>')+'</article>'


def archive_provenance(record,path):
    evidence=record.get('candidate_archive')
    if evidence is None:
        return 'legacy_unbound_archive'
    if (evidence.get('origin')!='captured_after_owned_request_exit'
            or Path(evidence['path']).resolve()!=path.resolve()
            or evidence['sha256']!=file_hash(path)):
        raise ValueError('Candidate manifest differs from the audited request capture')
    return 'audit_bound_archive'


def review_candidates(record, audit, archive, target, info, gt, tag):
    """Record/audit binding is checked by bound_record before this call."""
    if record.get('status')=='invalidated_by_input_or_code_change':
        return dict(candidates={cid:dict(status='invalidated_request',
            reason='运行中源码或输入发生变化，归档哈希不能证明冻结算法归属；不展示为可用比较证据')
            for cid in ('2','3')})
    provenance=archive_provenance(record,archive)
    if audit['status']!='valid' and provenance!='audit_bound_archive':
        return dict(candidates={cid:dict(status='unverified_request_provenance',
            reason='请求失败且旧归档未绑定独立哈希；保留快照，不展示为已验证同次候选')
            for cid in ('2','3')})
    bound_archive(archive,info)
    # An audited archive remains attributable when the whole request fails.
    # Only its independently verified candidate drawings may then be shown.
    candidate=build_case(archive,target,gt=gt,
        flow_result=Path(record['output'])/'flow-result.json' if audit['status']=='valid' else None,
        request_provenance=provenance,
        title=tag+(' 同次候选' if provenance=='audit_bound_archive'
                   else ' 保存候选：旧归档未独立绑定运行归属'))
    candidate['request_provenance']=provenance
    for item in candidate.get('candidates',{}).values():
        item['request_provenance']=provenance
    return candidate


def captured_archive(record):
    path=Path(record['output'])/'candidates/manifest.json'
    if record.get('candidate_archive') is not None:
        # A missing declared artifact is changed evidence, not an uncaptured
        # run. This also verifies that a declared alternate path is rejected.
        archive_provenance(record,path)
        return path
    return path if path.is_file() else None


def measurement_comparison(decision, old, new, old_audit, new_audit, *, anchor=None, scope_hash=None):
    """A same-code baseline rerun is not an immutable round-zero anchor."""
    records=[old,new]+([anchor[0]] if anchor else [])
    if any(record.get('routing_stage')=='bus_fallback' for record in records):
        reason='Bus is not an ordinary layout';classification='invalid'
    elif any(audit.get('status')!='valid' for audit in (old_audit,new_audit)):
        reason='Independent native/formal validation required';classification='invalid'
    elif anchor is None:
        reason='No hash-locked round-zero audit supplied; native paired metrics remain available'
        classification='unknown'
    else:
        return compare_audits(decision,old_audit,new_audit,anchor[1],scope_hash=scope_hash,unit_h=40)
    return dict(formal=dict(classification=classification,reason=reason,review_flags=[]),
                supported=dict(classification='unavailable',automatic_promotion=False))


def build(root, baseline, current, cases, name, *, round_zero=None):
    root = Path(root).resolve()
    protocol = read(root/'protocol.json')
    if file_hash(protocol['manifest']) != protocol['manifest_sha256']:
        raise ValueError('Frozen roster changed')
    manifest = read(protocol['manifest'])
    decision = load_frozen_decision(root) if round_zero else None
    anchors=({row['tag']:row['base'] for row in load_frozen_anchor(root,round_zero)['cases']}
             if round_zero else {})
    if cases == ['all']:
        cases = list(protocol['inputs'])
    gt_hashes = {case['tag']:case['files']['gt.svg'] for case in manifest['cases']}
    if Path(name).name != name or name in ('.', '..'):
        raise ValueError('Use a fresh single-directory report name')
    target = root/name
    target.mkdir(exist_ok=False)
    html = ['<!doctype html><html lang="zh"><meta charset="utf-8"><title>联合布局迭代对照</title>',
        '<style>body{font:16px/1.55 system-ui;margin:24px;color:#203040}main{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}article{border:1px solid #cbd3dd;padding:10px}img{width:100%;height:540px;object-fit:contain;cursor:zoom-in}pre{white-space:pre-wrap;font:13px monospace}section{margin:36px 0}dialog{width:94vw;height:92vh}dialog img{height:85vh}button{padding:8px}a{color:#145ea8}</style>',
        '<h1>有源骨架与中间模块：本轮实际对照</h1><p>相同输入、种子和120秒上限。GT仅作视觉参考；保存的候选2、3独立复验几何，运行归属另按归档哈希证明。旧记录缺少该绑定时明确标为未绑定，不宣称已证明同次归属。未知审美指标保留未知，局部估价改善不等于整图改善。</p>']
    rows=[]
    measured=[]
    for tag in cases:
        old_label,new_label=(label.format(tag=tag) for label in (baseline,current))
        old, old_audit = bound_record(root, old_label, tag, protocol)
        new, new_audit = bound_record(root, new_label, tag, protocol)
        if old['code_files'] != protocol['code_files'] or old['production_defaults'] is not True:
            raise ValueError('This exporter requires the frozen baseline defaults, not a later incumbent')
        anchor=load_verified_side(anchors[tag],protocol,tag) if round_zero else None
        comparison=measurement_comparison(decision,old,new,old_audit,new_audit,anchor=anchor,
            scope_hash=frozen_case_scope(root,tag) if round_zero else None)
        out = Path(new['output'])
        archive = captured_archive(new)
        gt = Path(protocol['inputs'][tag]['source']).with_name('gt.svg')
        if file_hash(gt) != gt_hashes[tag]:
            raise ValueError('Ground-truth image changed: '+tag)
        candidate = None
        if archive is not None:
            candidate=review_candidates(new,new_audit,archive,target/tag,protocol['inputs'][tag],gt,tag)
        row=dict(case=tag, baseline=old, current=new,
                 baseline_audit=old_audit, current_audit=new_audit,
                 candidates=candidate, frozen_comparison=comparison)
        rows.append(row)
        evaluation=dict(tag=tag,frozen_comparison=dict(before=comparison))
        for side,label,record,audit in [('before',old_label,old,old_audit),('after',new_label,new,new_audit)]:
            path=root/'runs'/label/tag/'attempt-01/experiment-record.json'
            timing=verified_timing(record,audit)
            evaluation[side]=dict(path=str(path),record_sha256=file_hash(path),record=record,
                audit=audit,timing=timing)
        measured.append(evaluation)
        html.append('<section id="'+escape(tag)+'"><h2>'+escape(tag)+'</h2>')
        if candidate and candidate.get('archive'):
            html.append('<p><a href="'+escape(tag)+'/index.html">候选详情与选择理由</a></p>')
        html.append('<main><article><b>GT</b>'+image(gt)+'</article>')
        html.append(final_panel('同参基线',old,old_audit))
        for cid in ('2','3'):
            item=(candidate or {}).get('candidates',{}).get(cid,{})
            html.append('<article><b>保存候选'+cid+'</b><pre>'+escape(json.dumps(
                {k:item.get(k) for k in ('status','request_provenance','metrics','generation_seconds','stage')},ensure_ascii=False,indent=2))+'</pre>'+(
                image(item['formal_svg']) if item.get('status')=='independently_valid'
                else '<p>'+escape(item.get('reason','没有已验收候选图'))+'</p>')+'</article>')
        html.append(final_panel('本轮最终选图',new,new_audit))
        html.append('</main></section>')
    summary=summarize_rows(measured,cases)
    for key in ('frozen_decisions','supported_decisions'):
        summary[key].pop('round_zero',None)
    html.insert(3,'<details open><summary>本次范围汇总（未知不视为通过）</summary><pre>'+escape(json.dumps(
        {k:summary[k] for k in ('count','valid','bus','paired_native_totals','new_failures','recovered','new_bus','frozen_decisions','supported_decisions')},
        ensure_ascii=False,indent=2))+'</pre></details>')
    html.append('<dialog id="zoom"><button onclick="zoom.close()">关闭</button><img id="big"></dialog><script>document.querySelectorAll("article img").forEach(i=>i.onclick=()=>{document.getElementById("big").src=i.src;document.getElementById("zoom").showModal()});</script></html>')
    save(target/'comparison.json',dict(baseline=baseline,current=current,cases=rows,summary=summary,
        round_zero=str(round_zero) if round_zero else None,
        round_zero_sha256=file_hash(round_zero) if round_zero else None))
    save(target/'summary.json',summary)
    (target/'index.html').write_text(''.join(html),encoding='utf-8')
    print(target/'index.html')


if __name__ == '__main__':
    parser=argparse.ArgumentParser(__doc__)
    parser.add_argument('--experiment',type=Path,required=True)
    parser.add_argument('--baseline',required=True)
    parser.add_argument('--current',required=True)
    parser.add_argument('--cases',required=True)
    parser.add_argument('--name',required=True)
    parser.add_argument('--round-zero',type=Path)
    args=parser.parse_args()
    build(args.experiment,args.baseline,args.current,args.cases.split(','),args.name,round_zero=args.round_zero)

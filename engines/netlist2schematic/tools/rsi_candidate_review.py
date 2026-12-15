"""Export GT, actual candidates 2/3 and the delivered winner without searching."""
from __future__ import annotations

import argparse
import base64
from html import escape
from pathlib import Path
import sys
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rsi_experiment import file_hash, read, save


def image(path):
    payload = base64.b64encode(Path(path).read_bytes()).decode('ascii')
    return '<img src="data:image/svg+xml;base64,' + payload + '">'


def geometry(data):
    return {key: data.get(key) for key in ('placement', 'layout_grid', 'routes', 'power_connections')}


def failure_label(record):
    status = record.get('status', 'not_run')
    if status == 'failed':
        stages = record.get('stages', [])
        if stages and all(stage.get('status') == 'skipped' for stage in stages):
            return ('预算耗尽，未执行' if any(stage.get('reason') == 'time_budget' for stage in stages)
                    else '未执行（各阶段均跳过）')
        timed = any(stage.get('status') == 'failed'
            and (stage.get('diagnostics') or {}).get('reason') in ('time_budget', 'quality_time_budget')
            for stage in stages)
        return '预算耗尽，未完成合法布线' if timed else '未取得合法路线'
    return {'not_run': '未执行', 'running': '中断或未完成'}.get(status, status)


def delivery_context(archive_path, archive, flow_result):
    """Bind an optional winner and its drawing policy to this exact request."""
    if flow_result is None or not Path(flow_result).is_file():
        return None, None
    root = archive_path.parent.parent
    if Path(flow_result).resolve() != root / 'flow-result.json':
        raise ValueError('Delivered result belongs to a different request directory')
    delivery = read(flow_result)
    native_path = Path(delivery['native_placement']).resolve()
    if not native_path.is_relative_to(root):
        raise ValueError('Delivered placement belongs to a different request directory')
    if file_hash(native_path) != delivery['native_sha256']:
        raise ValueError('Delivered native fingerprint changed')
    native = read(native_path)
    if (Path(native['source_netlist']).resolve() != Path(archive['source_netlist']).resolve()
            or native['source_sha256'] != archive['source_sha256']
            or native.get('source_cell') != archive.get('source_cell')
            or native.get('candidate_pipeline') != archive.get('pipeline')):
        raise ValueError('Delivered placement does not match the archived request identity')
    display = delivery.get('display', {})
    policy = None
    if display.get('status') == 'valid':
        svg, formal_path = Path(display['primary_svg']).resolve(), Path(display['record']).resolve()
        if not all(p.is_relative_to(root) for p in (svg, formal_path)):
            raise ValueError('Delivered formal artifacts belong to a different request directory')
        formal = read(formal_path)
        if (Path(formal['original_placement']).resolve() != native_path
                or formal['original_file_sha256'] != delivery['native_sha256']
                or formal['svg_sha256'] != display['svg_sha256']
                or file_hash(svg) != display['svg_sha256']):
            raise ValueError('Formal drawing and native request identities disagree')
        policy = formal['policy']
    return delivery, policy


def build_case(archive_path, out_dir, *, gt=None, flow_result=None, title='候选对照', request_provenance=None):
    from netlist2schematic.common.sa_saved import load_placement, saved_routing_options
    from netlist2schematic.routing.sa_routing import validate_final_routes
    from netlist2schematic.plugins.formal_output.formal_output import generate
    started = perf_counter()
    archive_path, out_dir = Path(archive_path).resolve(), Path(out_dir).resolve()
    archive_hash = file_hash(archive_path)
    archive = read(archive_path)
    if archive.get('format') != 'schematic-candidate-archive-v1':
        raise ValueError('Unsupported candidate archive')
    if file_hash(archive['source_netlist']) != archive['source_sha256']:
        raise ValueError('Candidate source changed after generation')
    delivery, saved_policy = delivery_context(archive_path, archive, flow_result)
    display_policy = saved_policy or dict(power_rails='auto', rail_seconds=5)
    if out_dir.exists():
        raise ValueError('Use a new review directory')
    out_dir.mkdir(parents=True)
    report = dict(version='same-run-candidate-review-v2', title=title,
        archive=str(archive_path), archive_sha256=archive_hash,
        selected_candidate=archive.get('selected_candidate'),
        selection=archive.get('selection'), generation_complete=archive['complete'],
        capture_seconds=archive.get('capture_seconds'), candidates={},
        display_policy=display_policy,
        display_policy_source='same_request_delivery' if saved_policy else 'explicit_review_default_no_formal_delivery',
        export_seconds=None, no_sa_or_astar=True)
    report['request_provenance']=request_provenance
    origin_text=('旧归档缺少独立运行归属绑定；这里只复验保存几何，不能证明来自同一次flow。'
                 if request_provenance=='legacy_unbound_archive' else '来自同一次 flow；')
    panels = []
    if gt is not None:
        report['gt'] = dict(path=str(Path(gt).resolve()), sha256=file_hash(gt))
        panels.append('<article><h2>GT</h2>' + image(gt) + '</article>')
    else:
        panels.append('<article><h2>GT</h2><p>未提供参考图</p></article>')
    snapshots = {}
    identifiers = ['2', '3']
    if '4' in archive['snapshots'] or '4' in archive['candidates']:
        identifiers.append('4')
    for identifier in identifiers:
        record = archive['candidates'].get(identifier, dict(status='not_run'))
        saved = archive['snapshots'].get(identifier)
        item = dict(candidate_id=identifier, status=record['status'],
                    generation_seconds=record.get('elapsed_seconds'),
                    stages=record.get('stages', []), selected=identifier == archive.get('selected_candidate'))
        if record.get('selection_outcome') == 'rejected':
            item.update(selection_outcome='rejected', verdict=record.get('verdict'),
                        projection_family=record.get('projection_family'))
        part = '<article><h2>候选' + identifier + (' · 已选中' if item['selected'] else '') + '</h2>'
        if item.get('selection_outcome') == 'rejected':
            part += '<p>未入选 · ' + escape(str(item.get('verdict') or '')) + '</p>'
        if saved is not None:
            path = Path(saved['path']).resolve()
            if not path.is_relative_to(archive_path.parent) or file_hash(path) != saved['sha256']:
                raise ValueError('Candidate snapshot moved or changed')
            data, _, par, placement, comps, nets, index = load_placement(path)
            _, metrics, checked = validate_final_routes(par, nets, placement, index,
                list(data['routes'].items()), options=saved_routing_options(data))
            if checked.get('valid') is not True or metrics != data['metrics']:
                raise ValueError('Candidate saved metrics differ from independent validation')
            if str(data['candidate_archive']['candidate_id']) != identifier:
                raise ValueError('Candidate ID differs from its snapshot')
            snapshots[identifier] = data
            item.update(snapshot=saved, metrics=metrics, native_status='independently_valid',
                stage=data['candidate_archive']['stage'], validation=checked,
                cleanup_seconds=(data.get('route_simplification') or {}).get('elapsed_seconds'))
            part += '<p>' + escape(f"线长 {metrics['wirelength']:g} · 交叉 {metrics['crossings']} · 折角 {metrics['bends']}") + '</p>'
            part += '<p>生成阶段：' + escape(str(item['generation_seconds'])) + ' 秒；' + escape(item['stage']) + '</p>'
            try:
                formal = generate(path, out_dir / ('candidate-' + identifier),
                                  title='Candidate ' + identifier, **display_policy)
            except ValueError as error:
                # A valid native snapshot can still lack a readable formal
                # label slot. Preserve that distinction and keep exporting the
                # other actual candidates; never substitute a prior drawing.
                item.update(status='presentation_failed', presentation_status='failed', reason=str(error))
                part += '<p>原生线路独立验收通过，但正式展示失败：' + escape(str(error)) + '</p>'
            else:
                item.update(status='independently_valid', presentation_status='valid',
                    formal_svg=formal['artifacts']['svg'], formal_sha256=formal['svg_sha256'])
                part += image(item['formal_svg'])
        else:
            status = failure_label(record)
            item['reason'] = status
            part += '<p>' + escape(status) + '；无成功图，不另跑候选补图。</p>'
        panels.append(part + '</article>')
        report['candidates'][identifier] = item
    winner = '<article><h2>最终交付</h2>'
    if delivery is not None:
        display = delivery.get('display', {})
        if delivery.get('native_valid') and display.get('status') == 'valid':
            native = read(delivery['native_placement'])
            if (file_hash(delivery['native_placement']) != delivery['native_sha256']
                    or file_hash(display['primary_svg']) != display['svg_sha256']):
                raise ValueError('Delivered artifact fingerprints changed')
            selected = str((native.get('candidate_pipeline') or {}).get('selected_candidate'))
            if selected != archive.get('selected_candidate'):
                raise ValueError('Delivered winner differs from the archived selection')
            if selected not in snapshots and selected in archive['snapshots']:
                # Candidate 1 is a genuine failure-only fallback, not a new
                # candidate 2/3 image. Check its saved identity for the winner.
                saved = archive['snapshots'][selected]
                path = Path(saved['path']).resolve()
                if not path.is_relative_to(archive_path.parent) or file_hash(path) != saved['sha256']:
                    raise ValueError('Fallback candidate snapshot moved or changed')
                snapshots[selected] = read(path)
                if str(snapshots[selected]['candidate_archive']['candidate_id']) != selected:
                    raise ValueError('Fallback candidate ID differs from its snapshot')
            same = geometry(native) == geometry(snapshots[selected]) if selected in snapshots else None
            report['delivery'] = dict(path=str(flow_result), sha256=file_hash(flow_result),
                svg_sha256=display['svg_sha256'], same_native_geometry_as_selected=same,
                selected_candidate=selected, metrics=native['metrics'])
            match = ('与候选快照线路一致' if same else '最终后处理有差异，单独记录') if same is not None else '缺少选中候选快照，无法比较'
            winner += '<p>候选' + escape(selected) + ('（失败后备）' if selected == '1' else '') + '；' + match + '</p>'
            winner += image(display['primary_svg'])
        else:
            winner += '<p>正式交付未完成，保留实际候选及失败记录。</p>'
    else:
        winner += '<p>没有已验证的正式交付记录。</p>'
    panels.append(winner + '</article>')
    if file_hash(archive_path) != archive_hash:
        raise ValueError('Candidate archive changed during export')
    report['export_seconds'] = perf_counter() - started
    selection = report['selection'] or {}
    page = ('<!doctype html><html lang="zh"><meta charset="utf-8"><title>' + escape(title) + '</title>'
        '<style>body{font:16px/1.6 system-ui;margin:24px;color:#203040}main{display:grid;grid-template-columns:repeat(' + str(len(panels)) + ',minmax(0,1fr));gap:12px}'
        'article{border:1px solid #cbd3dd;padding:12px}img{width:100%;height:600px;object-fit:contain}pre{white-space:pre-wrap}'
        '@media(max-width:1000px){main{grid-template-columns:repeat(2,minmax(0,1fr))}}</style>'
        '<h1>' + escape(title) + '</h1><p>'+origin_text+'未重新布局、布线或缩线。'
        '候选正式绘制和复验在生成结束后进行，耗时另记。失败候选不会用另一轮成功图替换。</p>'
        '<p>程序选择依据：' + escape(str(selection.get('policy', '未完成选择'))) + '；顺序：'
        + escape(' → '.join(selection.get('ranking', []))) + '。这不是工程师审美结论。</p>'
        '<p>候选供电展示：' + escape(display_policy['power_rails']) + '；'
        + ('沿用此次正式交付设置。' if saved_policy else '此次没有正式交付，使用对照页默认设置；不声称与交付风格相同。') + '</p>'
        '<p><a href="review.json">状态、指标、选图原因与指纹</a></p><main>' + ''.join(panels) + '</main></html>')
    save(out_dir / 'review.json', report)
    (out_dir / 'index.html').write_text(page, encoding='utf-8')
    return report


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--out-dir', type=Path, required=True)
    parser.add_argument('--gt', type=Path)
    parser.add_argument('--flow-result', type=Path)
    parser.add_argument('--title', default='同次运行候选对照')
    args = parser.parse_args()
    report = build_case(args.archive, args.out_dir, gt=args.gt, flow_result=args.flow_result, title=args.title)
    print(args.out_dir / 'index.html')
    print('Independent export seconds:', report['export_seconds'])


if __name__ == '__main__':
    main()

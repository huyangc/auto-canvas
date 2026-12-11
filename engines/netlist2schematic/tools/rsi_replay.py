"""Read-only evaluation of archived outputs under the unchanged frozen standard.

The original summary and artifacts are never overwritten. This is measurement
replay, not another generation request, and cannot supply missing candidate images.
"""
from __future__ import annotations

import argparse
from collections import Counter
from html import escape
from math import isfinite
from pathlib import Path

from rsi_comparison import compare_audits, frozen_case_scope, load_frozen_anchor, load_frozen_decision
from rsi_experiment import digest, file_hash, read, save
from rsi_measure import checked_audit

# Fixed by the frozen native adapter, not an input drawing or canvas extent.
LIBRARY_H = 40


def verify_request_parameters(record, protocol, tag, path):
    """Replays may vary the engine/strategy environment, never frozen CLI scope."""
    info = protocol['inputs'][tag]
    command = record.get('command', [])
    entries = [i for i, value in enumerate(command) if Path(value).name == 'run_flow.py']
    if len(entries) != 1:
        raise ValueError('Archived request needs exactly one flow entry')
    actual = command[entries[0]+1:]
    if actual.count('--capture-candidates') > 1:
        raise ValueError('Duplicate candidate capture flag')
    actual = [value for value in actual if value != '--capture-candidates']
    expected = [info['source'], *protocol['parameters'], '--out-dir', str(path.parent)]
    if info.get('cell'):
        expected += ['--cell', info['cell']]
    if actual != expected or Path(record['output']).resolve() != path.parent.resolve():
        raise ValueError('Archived request parameters differ from the frozen protocol')


def reference_gates(decision, incumbent_cases, zero_cases, tags):
    gates = dict(incumbent=decision.aggregate(incumbent_cases, tags),
                 round_zero=decision.aggregate(zero_cases, tags))
    return dict(references=gates,
                both_numeric_gates_pass=all(g['eligible_against_this_reference'] for g in gates.values()),
                automatic_promotion=False, reason='Phase-end visual review is independently required')


def ordinary_success(record, audit):
    return audit['status'] == 'valid' and record.get('routing_stage') != 'bus_fallback'


def request_timing(record):
    total = record.get('total_seconds')
    completed = record.get('delivery_completed_seconds')
    if type(completed) not in (int, float) or not isfinite(completed) or completed < 0:
        completed = None
    if record.get('generation_deadline_status')=='exceeded':
        return dict(generation_seconds=None, request_total_seconds=total,
            archive_seconds=(record.get('capture_finalization') or {}).get('seconds'),
            basis=('late delivery rejected by generation deadline' if completed is not None
                   else 'no delivery observed before generation deadline'),
            late_delivery_seconds=completed)
    if record.get('status') in ('timeout','failed','invalidated_by_input_or_code_change'):
        return dict(generation_seconds=None,request_total_seconds=total,
            archive_seconds=(record.get('capture_finalization') or {}).get('seconds'),
            basis='request did not produce a verified delivery')
    if '--capture-candidates' not in record.get('command', []):
        return dict(generation_seconds=total, request_total_seconds=total,
                    archive_seconds=None, basis='no candidate capture requested')
    return dict(generation_seconds=completed, request_total_seconds=total,
        archive_seconds=(record.get('capture_finalization') or {}).get('seconds'),
        basis='verified delivery timestamp' if completed is not None else 'legacy capture; generation duration unknown')


def load_verified_side(side, protocol, tag):
    path = Path(side['record'])
    if file_hash(path) != side['record_sha256']:
        raise ValueError('Archived request changed: ' + str(path))
    record = read(path)
    verify_request_parameters(record, protocol, tag, path)
    info = protocol['inputs'][tag]
    if (record['tag'] != tag or record['source_sha256'] != info['sha256']
            or file_hash(info['source']) != info['sha256']):
        raise ValueError('Archived input identity changed: ' + tag)
    raw = read(path.with_name('independent-audit.json'))
    audit = checked_audit(path, record, raw, protocol)
    if audit['status'] == 'pending':
        raise ValueError('Archived audit requires revalidation: ' + str(path))
    if side['audit_status'] != audit['status']:
        raise ValueError('Archived summary and audit status disagree')
    if audit['status'] == 'valid':
        for summary_key, audit_key in (('svg_sha256', 'formal_svg_sha256'),
                                        ('native_sha256', 'native_sha256')):
            if side[summary_key] != audit[audit_key]:
                raise ValueError('Archived summary names different delivered artifacts')
    return record, audit


def replay(experiment, summary_path, anchor_path):
    experiment = Path(experiment)
    protocol = read(experiment / 'protocol.json')
    decision = load_frozen_decision(experiment)
    summary, anchor = read(summary_path), load_frozen_anchor(experiment, anchor_path)
    for item in (summary, anchor):
        for key, value in dict(protocol_sha256=file_hash(experiment / 'protocol.json'),
                               standard_sha256=protocol['evaluator_sha256'],
                               manifest_sha256=protocol['manifest_sha256']).items():
            if item[key] != value:
                raise ValueError('Summary/anchor frozen scope mismatch: ' + key)
        tags = [r['tag'] for r in item['cases']]
        if len(tags) != len(set(tags)) or set(tags) != set(protocol['inputs']):
            raise ValueError('Archived roster changed or incomplete')
    if file_hash(protocol['manifest']) != protocol['manifest_sha256']:
        raise ValueError('Frozen dataset manifest changed')
    zeros = {row['tag']: row['base'] for row in anchor['cases']}
    rows, aggregate, zero_aggregate = [], [], []
    for row in summary['cases']:
        tag = row['tag']
        sides = [load_verified_side(s, protocol, tag) for s in
                 (row['base'], row['new'], zeros[tag])]
        scope = frozen_case_scope(experiment, tag, LIBRARY_H)
        comparison = compare_audits(decision, *(a for _, a in sides),
                                    scope_hash=scope, unit_h=LIBRARY_H)
        zero_comparison = compare_audits(decision, sides[2][1], sides[1][1], sides[2][1],
                                        scope_hash=scope, unit_h=LIBRARY_H)
        records, audits = zip(*sides)
        for view, indexes in ((comparison, (0,1,2)), (zero_comparison, (2,1,2))):
            if any(records[i].get('routing_stage') == 'bus_fallback' for i in indexes):
                view['formal'] = dict(classification='invalid', review_flags=[],
                    reason='Bus fallback is excluded from ordinary drawing evaluation')
                view['supported'] = dict(classification='unavailable', automatic_promotion=False)
        timings = dict(before=request_timing(records[0]), after=request_timing(records[1]))
        rows.append(dict(tag=tag, comparison=comparison, round_zero_comparison=zero_comparison,
            source_sha256=protocol['inputs'][tag]['sha256'],
            independent_audit_sha256=[file_hash(Path(s['record']).with_name('independent-audit.json'))
                                     for s in (row['base'], row['new'], zeros[tag])],
            native_metrics=dict(before=audits[0].get('metrics'), after=audits[1].get('metrics')),
            timing=timings, generation_seconds={key:value['generation_seconds'] for key,value in timings.items()}))
        aggregate.append(dict(id=tag, baseline_success=ordinary_success(records[0], audits[0]),
            candidate_success=ordinary_success(records[1], audits[1]),
            baseline_bus=records[0].get('routing_stage') == 'bus_fallback',
            candidate_bus=records[1].get('routing_stage') == 'bus_fallback',
            comparison=comparison['formal']))
        zero_aggregate.append(dict(id=tag, baseline_success=ordinary_success(records[2], audits[2]),
            candidate_success=ordinary_success(records[1], audits[1]),
            baseline_bus=records[2].get('routing_stage') == 'bus_fallback',
            candidate_bus=records[1].get('routing_stage') == 'bus_fallback',
            comparison=zero_comparison['formal']))
    return dict(version='rsi-readonly-replay-v2', source_summary=str(summary_path),
        source_summary_sha256=file_hash(summary_path), round_zero_summary=str(anchor_path),
        round_zero_summary_sha256=file_hash(anchor_path), policy_hash=decision.policy_hash(),
        no_new_generation=True, complete_case_count=len(rows),
        formal_counts=dict(Counter(r['comparison']['formal']['classification'] for r in rows)),
        supported_counts=dict(Counter(r['comparison']['supported']['classification'] for r in rows)),
        frozen_quality_gates=reference_gates(decision, aggregate, zero_aggregate, list(protocol['inputs'])),
        round_zero_formal_counts=dict(Counter(r['round_zero_comparison']['formal']['classification'] for r in rows)),
        cases=rows,
        note='Partial evidence does not override unknown full decisions; no new expert approvals.')


def render(report):
    titles = dict(unknown='未知（覆盖不足）', equivalent='相当', win='改善', loss='退步',
                  tradeoff='取舍', invalid='未满足普通成品比较条件', improvement_only='已测项改善',
                  regression_only='已测项退步', within_resolution='已测项变化在容差内',
                  unavailable='无可靠比较')
    body = ['<!doctype html><html lang="zh"><meta charset="utf-8"><title>冻结评价复算</title>',
        '<style>body{font:16px/1.6 system-ui;max-width:1400px;margin:30px auto;padding:0 20px}',
        'table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccd3dd;padding:8px}',
        'th{text-align:left;background:#eef2f6}code{overflow-wrap:anywhere}</style>',
        '<h1>冻结评价复算：完整判定与部分证据分开</h1>',
        '<p>仅复算已保存结果，没有重新运行布局或布线。原报告保持不变。',
        '缺少旧候选快照时不能补造候选2/3；后续新运行另行保存。',
        '线长统一除以固定 H=40；所有相对容差均取不可变起点。</p>',
        '<p>完整判定：' + escape(str(report['formal_counts'])) + '</p>',
        '<p>已测维度：' + escape(str(report['supported_counts'])) + '（不能作为完整胜率）</p>',
        '<p>两参照数值门槛：' + escape(str(report['frozen_quality_gates'])) + '</p>',
        '<p>必须分别比较本轮参照与固定原始起点；即使两者通过，仍需阶段视觉复核，不自动启用。</p>',
        '<p><a href="summary.json">完整记录与指标明细</a></p>',
        '<table><tr><th>样例</th><th>完整标准</th><th>已测维度</th><th>变化</th><th>未知项</th></tr>']
    for row in report['cases']:
        comparison = row['comparison']; supported = comparison['supported']
        changes = [f"{name}: {delta['old']:g} → {delta['new']:g}"
                   for name, delta in supported.get('deltas', {}).items()
                   if name in supported.get('better', []) + supported.get('worse', [])]
        values = [row['tag'], titles[comparison['formal']['classification']],
                  titles[supported['classification']], '; '.join(changes) or '—',
                  ', '.join(supported.get('unknown', [])) or '—']
        body.append('<tr>' + ''.join('<td>' + escape(x) + '</td>' for x in values) + '</tr>')
    return ''.join(body) + '</table></html>'


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('--experiment', type=Path, required=True)
    parser.add_argument('--summary', type=Path, required=True)
    parser.add_argument('--round-zero', type=Path, required=True)
    parser.add_argument('--out-dir', type=Path, required=True)
    args = parser.parse_args()
    if args.out_dir.exists():
        raise ValueError('Use a new output directory; archived reports stay immutable')
    result = replay(args.experiment, args.summary, args.round_zero)
    args.out_dir.mkdir(parents=True)
    save(args.out_dir / 'summary.json', result)
    (args.out_dir / 'index.html').write_text(render(result), encoding='utf-8')
    print(result['formal_counts'])
    print(result['supported_counts'])
    print(args.out_dir / 'index.html')


if __name__ == '__main__':
    main()

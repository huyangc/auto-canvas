"""Summarize a complete, pinned layout panel without promoting experiments.

Native wire totals, frozen-standard decisions and engineer-confirmed layout
benefits are separate. A missing metric, failed run or unreviewed image never
becomes a zero or a visual win.
"""
import argparse
from collections import Counter
from pathlib import Path
from statistics import median

from rsi_experiment import file_hash, read, save
from rsi_measure import checked_audit


def successful(side):
    return (side['audit'].get('status') == 'valid'
            and side['record'].get('routing_stage') != 'bus_fallback')


def timing_stats(values):
    values = sorted(v for v in values if isinstance(v, (int, float)) and v >= 0)
    if not values:
        return dict(count=0, median=None, maximum=None, total=None)
    return dict(count=len(values), median=median(values), maximum=max(values), total=sum(values))


def summarize_rows(rows, expected, reviews=()):
    tags = [r['tag'] for r in rows]
    if len(tags) != len(set(tags)) or set(tags) != set(expected):
        raise ValueError('Full, unique frozen evaluation scope required')
    evidence = {r['tag']: r for r in reviews}
    summary = dict(count=len(rows), stages={}, valid={}, bus={}, totals={}, generation_seconds={},
                   new_failures=[], recovered=[], new_bus=[], frozen_decisions={},
                   supported_decisions={}, material_layout_benefits=[], visual_pending=[])
    for side in ('before', 'after'):
        successes = [r[side] for r in rows if successful(r[side])]
        summary['valid'][side] = len(successes)
        summary['bus'][side] = sum(r[side]['audit'].get('status') == 'valid'
            and r[side]['record'].get('routing_stage') == 'bus_fallback' for r in rows)
        summary['stages'][side] = dict(Counter(r[side]['record'].get('routing_stage', 'unavailable') for r in rows))
        summary['totals'][side] = {key: dict(
            measured=sum(isinstance(r['audit'].get('metrics', {}).get(key), (int, float)) for r in successes),
            total=(sum(r['audit']['metrics'][key] for r in successes)
                   if successes and all(isinstance(r['audit'].get('metrics', {}).get(key), (int, float))
                                        for r in successes) else None))
            for key in ('wirelength', 'crossings', 'bends')}
        summary['generation_seconds'][side] = timing_stats(
            r[side]['timing'].get('generation_seconds') for r in rows)
    common = [r for r in rows if successful(r['before']) and successful(r['after'])]
    summary['paired_valid_count'] = len(common)
    summary['paired_native_totals'] = {
        key: {side: sum(r[side]['audit']['metrics'][key] for r in common)
              if common and all(isinstance(r[side]['audit'].get('metrics', {}).get(key), (int, float)) for r in common)
              else None for side in ('before', 'after')}
        for key in ('wirelength', 'crossings', 'bends')}
    for r in rows:
        before, after = successful(r['before']), successful(r['after'])
        if before and not after:
            summary['new_failures'].append(r['tag'])
        if after and not before:
            summary['recovered'].append(r['tag'])
        if (r['after']['record'].get('routing_stage') == 'bus_fallback'
                and r['before']['record'].get('routing_stage') != 'bus_fallback'):
            summary['new_bus'].append(r['tag'])
        review = evidence.get(r['tag'], {})
        bound = all(review.get(k+'_record_sha256') == r[k]['record_sha256'] for k in ('before', 'after'))
        if (bound and before and after and review.get('engineer_confirmed') is True
                and review.get('material_layout_benefit') is True and review.get('topology')
                and review.get('reason')):
            summary['material_layout_benefits'].append(dict(tag=r['tag'], topology=review['topology'],
                                                            reason=review['reason']))
        else:
            summary['visual_pending'].append(r['tag'])
    for reference in ('before', 'round_zero'):
        summary['frozen_decisions'][reference] = dict(Counter(
            (r.get('frozen_comparison') or {}).get(reference, {}).get('formal', {}).get('classification', 'unknown')
            for r in rows))
        summary['supported_decisions'][reference] = dict(Counter(
            (r.get('frozen_comparison') or {}).get(reference, {}).get('supported', {}).get('classification', 'unavailable')
            for r in rows))
    summary['material_topologies'] = sorted({r['topology'] for r in summary['material_layout_benefits']})
    summary['goal_layout_count_met'] = (len(summary['material_layout_benefits']) >= 10
                                       and len(summary['material_topologies']) >= 3)
    summary['automatic_promotion'] = False
    return summary


def build(experiment, panel, output, review=None):
    experiment, panel, output = Path(experiment), Path(panel), Path(output)
    if output.exists():
        raise ValueError('Use a new summary output')
    data = read(panel)
    if data['protocol_sha256'] != file_hash(experiment/'protocol.json'):
        raise ValueError('Panel protocol differs')
    protocol = read(experiment/'protocol.json')
    for row in data['cases']:
        for side in ('before', 'after'):
            item = row[side]
            if file_hash(item['path']) != item['record_sha256'] or read(item['path']) != item['record']:
                raise ValueError('Panel request changed: '+row['tag'])
            if checked_audit(Path(item['path']), item['record'], item['audit'], protocol)['status'] == 'pending':
                raise ValueError('Panel audit no longer current: '+row['tag'])
    result = summarize_rows(data['cases'], read(experiment/'protocol.json')['inputs'],
                            read(review) if review else ())
    result.update(version='layout-round-summary-v1', panel=str(panel), panel_sha256=file_hash(panel),
                  review=str(review) if review else None,
                  review_sha256=file_hash(review) if review else None,
                  export_seconds=data['export_seconds'])
    save(output, result)
    return result


if __name__ == '__main__':
    p = argparse.ArgumentParser(__doc__)
    for name in ('experiment', 'panel', 'output'):
        p.add_argument('--'+name, required=True)
    p.add_argument('--review')
    args = p.parse_args()
    result = build(args.experiment, args.panel, args.output, args.review)
    print('valid', result['valid'], 'new failures', result['new_failures'],
          'material layout count', len(result['material_layout_benefits']))

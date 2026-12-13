"""Bounded alternatives to the bend-first choice after structural admission."""
from math import dist, isfinite

from netlist2schematic.recognition.transistor_topology import CHANNELS


def _private_stacks(row):
    """Protect real, unbranched series contacts even if a column plan missed one."""
    placement, comps, nets, index = row[1:5]
    axes = {}
    for net, terminals in nets.items():
        if len(terminals) != 2:
            continue
        (a, pa), (b, pb) = terminals
        symbol = comps[index[a]]['symbol']
        if (symbol not in CHANNELS or comps[index[b]]['symbol'] != symbol
                or {pa, pb} != set(CHANNELS[symbol])):
            continue
        left = placement.pin_world(index[a], pa)[0]
        right = placement.pin_world(index[b], pb)[0]
        axes[net] = abs(left - right)
    return axes


def _shorter(reference, other):
    before, after = reference[6][1], other[6][1]
    if after['bends'] != before['bends'] + 1 or after['crossings'] > before['crossings']:
        return 'bend_or_crossing_limit'
    saved = before['wirelength'] - after['wirelength']
    if saved < max(150., .1 * before['wirelength']):
        return 'small_saving'
    for key in ('detour', 'outside_length'):
        old = reference[7].get(key)
        new = other[7].get(key)
        if old is None or new is None or not isfinite(old) or not isfinite(new):
            return 'missing_route_evidence'
        if new > old:
            return key
    axes = _private_stacks(reference)
    alternative = _private_stacks(other)
    if (axes.keys() != alternative.keys() or
            any(alternative[k] > x + 1e-8 for k, x in axes.items())):
        return 'series_misalignment'
    return 'shorter'


def crowded_count(routed):
    """Count intersections having a nearby second crossing on the final signal runs."""
    from netlist2schematic.postprocess.route_tradeoff import crossing_identities
    from netlist2schematic.routing.routing_rules import merge_runs

    routes, metrics, _ = routed
    if metrics['crossings'] < 2:
        return 0
    # Selection precedes serialization. Routes are (net, segments) records.
    runs = {net: {'runs': merge_runs(segments)} for net, segments in routes}
    points = [point for _, _, point in crossing_identities(runs)]
    if len(points) != metrics['crossings']:
        return None
    # 0.6 of the reference symbol height (40 drawing units).
    return sum(any(i != j and dist(a, b) < 24.0 for j, b in enumerate(points))
               for i, a in enumerate(points))


def compare_primary(results, chosen, report, mode):
    """Only compare a complete primary pair. Singletons and fallbacks keep their rank."""
    rows = [r for r in results if r[6][2].get('valid') is True]
    if len(rows) != 2 or {str(r[8]) for r in rows} != {'2', '3'}:
        return chosen, report
    other = next(r for r in rows if r is not chosen)
    reason = _shorter(chosen, other)
    counts = None
    if mode == 'sparse' and reason == 'shorter':
        counts = [crowded_count(row[6]) for row in (chosen, other)]
        if None in counts:
            reason = 'missing_crossings'
        elif counts[1] > counts[0]:
            reason = 'crowded_crossings'
    replace = reason == 'shorter'
    report['route_choice'] = dict(version=2, mode=mode, original=str(chosen[8]),
                                  reason=reason, crowded=counts, changed=replace)
    if replace:
        report['base_policy'] = report['policy']
        policy = 'sparse-shortcut-v2' if mode == 'sparse' else 'one-bend-shortcut-v1'
        report.update(policy=policy, selected_candidate=str(other[8]),
                      selected_metrics={k: other[6][1][k] for k in report['ranking']},
                      layout_preferences_used_for_selection=True,
                      relative_wirelength_or_crossing_caps_applied=True)
        report['candidates'].reverse()
        return other, report
    return chosen, report

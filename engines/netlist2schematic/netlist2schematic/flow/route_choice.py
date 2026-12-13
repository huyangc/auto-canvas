"""Bounded alternatives to the bend-first choice after structural admission."""
from math import dist, isfinite
from time import perf_counter

from netlist2schematic.recognition.transistor_topology import CHANNELS
from netlist2schematic.routing.routing_rules import check_deadline

# Both drawings share this optional comparison window, inside the flow budget.
CROSSING_SECONDS = .05


def _private_stacks(row, deadline):
    """Protect real, unbranched series contacts even if a column plan missed one."""
    from netlist2schematic.layout.place_and_route import power_marker_sym
    placement, comps, nets, index = row[1:5]
    axes = {}
    for net, terminals in nets.items():
        check_deadline(deadline, 'route_choice')
        if len(terminals) != 2 or power_marker_sym(net):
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


def _shorter(reference, other, deadline):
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
    axes = _private_stacks(reference, deadline)
    alternative = _private_stacks(other, deadline)
    if (axes.keys() != alternative.keys() or
            any(alternative[k] > x + 1e-8 for k, x in axes.items())):
        return 'series_misalignment'
    return 'shorter'


def crowded_count(routed, deadline):
    """Count intersections having another crossing within 0.6 symbol heights."""
    from netlist2schematic.postprocess.route_tradeoff import crossing_identities
    from netlist2schematic.routing.routing_rules import merge_runs

    routes, metrics, _ = routed
    check_deadline(deadline, 'route_choice')
    if metrics['crossings'] < 2:
        return 0
    runs = {net: {'runs': merge_runs(segments, deadline=deadline)} for net, segments in routes}
    points = [point for _, _, point in crossing_identities(runs, deadline=deadline)]
    if len(points) != metrics['crossings']:
        return None
    count = 0
    for i, a in enumerate(points):
        check_deadline(deadline, 'route_choice')
        for j, b in enumerate(points):
            if j % 256 == 0:
                check_deadline(deadline, 'route_choice')
            if i != j and dist(a, b) < 24.0:
                count += 1
                break
    return count


def compare_primary(results, chosen, report, mode, *, deadline=None):
    """Only compare a complete primary pair. Singletons and fallbacks keep their rank."""
    rows = [r for r in results if r[6][2].get('valid') is True]
    if len(rows) != 2 or {str(r[8]) for r in rows} != {'2', '3'}:
        return chosen, report
    other = next(r for r in rows if r is not chosen)
    from netlist2schematic.routing.orthogonal_router import RoutingFailure
    stop = perf_counter() + CROSSING_SECONDS
    if deadline is not None:
        stop = min(stop, deadline)
    counts = None
    try:
        check_deadline(stop, 'route_choice')
        reason = _shorter(chosen, other, stop)
        if mode == 'sparse' and reason == 'shorter':
            counts = [crowded_count(row[6], stop) for row in (chosen, other)]
            if None in counts:
                reason = 'missing_crossings'
            elif counts[1] > counts[0]:
                reason = 'crowded_crossings'
        check_deadline(stop, 'route_choice')
    except RoutingFailure as err:
        if err.diagnostics.get('reason') != 'quality_time_budget':
            raise
        reason = 'crossing_budget'
        counts = None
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

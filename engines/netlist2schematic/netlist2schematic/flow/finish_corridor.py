"""One optional repair of the finished winner. Keep ranking and export atomic."""
from copy import deepcopy
from time import perf_counter

from netlist2schematic.routing.supply_corridor import MAX_SECONDS, VERSION, refine_candidate
from netlist2schematic.routing.orthogonal_router import RoutingFailure


EXPORT_RESERVE = 8.


def replay_identity(data, par, requested_seconds):
    """Bind final geometry to the *requested* budget as well as the winner's share."""
    from netlist2schematic.flow.run_flow import _simplification_context_sha256
    from netlist2schematic.postprocess.simplify_budget import AUTO_CONFIG, ESTIMATOR_VERSION
    previous = data['route_simplification']
    identity = dict(context_sha256=_simplification_context_sha256(data, par),
                    requested_seconds=requested_seconds,
                    allocated_seconds=previous.get('budget_seconds'),
                    allocated_candidates=previous.get('parameters', {}).get('max_candidates'),
                    input_context_sha256=previous.get('context_sha256'))
    if requested_seconds == 'auto':
        identity.update(estimator_version=ESTIMATOR_VERSION, config=deepcopy(AUTO_CONFIG))
    return identity


def matches_replay(data, par, report, routed, metrics, seconds):
    """The ordinary cleanup and the final repair must form one verified chain."""
    from netlist2schematic.flow.run_flow import _routes_sha256
    previous = data['route_simplification']
    return (isinstance(report, dict) and report.get('applied') is True
            and report.get('version') == VERSION
            and report.get('input_routes_sha256') == previous.get('output_routes_sha256')
            and report.get('before') == previous.get('after_metrics')
            and report.get('after') == metrics
            and report.get('output_routes_sha256') == _routes_sha256(routed)
            and report.get('replay') == replay_identity(data, par, seconds))


def finish(row, par, options, budget, check):
    """Leave all competing routes and their presentation evidence immutable."""
    from netlist2schematic.flow.run_flow import _routes_sha256, _saved_positions
    from netlist2schematic.layout.layout_quality import evaluate_quality
    _, pl, comps, nets, index, meta, result, _, identifier = row
    cleanup = meta.get('_candidate_cleanup')
    # A local labels probe cannot certify the complete formal drawing.
    # If the caller opted out of verification, leave its selected result intact.
    if (check is None or not cleanup or cleanup['policy'] != 'safe' or not cleanup['allocated_seconds']
            or meta.get('power_connections')):
        return row, None
    # Don't spend the export reserve. A successful trial needs one final
    # presentation check, not a second round of candidate exploration.
    # A compacted composition may have only 200 ms of local cleanup. Cap
    # by that allocation once. refine_candidate also caps search at 220 ms.
    seconds = min(cleanup['allocated_seconds'], budget.remaining(reserve=EXPORT_RESERVE))
    if seconds <= 0:
        return row, None
    start = perf_counter()
    deadline = start + min(MAX_SECONDS, seconds)
    pose, repaired, report = refine_candidate(
        par, nets, pl, index, result, options, seconds, allow_gap=bool(meta.get('layout_grid')))
    if not report:
        return row, None
    report['applied'] = False
    report['search_seconds'] = report['elapsed_seconds']
    if not report['changes']:
        return row, report
    now = perf_counter()
    remaining = budget.remaining(reserve=EXPORT_RESERVE)
    if remaining <= 0 or now >= deadline:
        report['stop_reason'] = 'publication_reserve' if remaining <= 0 else 'time_budget'
        return row, report
    data = deepcopy(meta)
    if pose is not pl:
        data['layout_grid']['row_y'] = list(pose.row_y)
        data['placement'] = _saved_positions(pose, comps)
    routes, metrics, _ = repaired
    try:
        updated = evaluate_quality(par, pose, comps, nets, index, routes, metrics,
                                   data.get('structs', []),
                                   deadline=min(deadline, now+remaining))
    except RoutingFailure as exc:
        if exc.diagnostics.get('reason') != 'quality_time_budget':
            raise
        report.update(stop_reason='rescore_timeout', elapsed_seconds=round(perf_counter()-start, 6))
        return row, report
    if perf_counter() >= deadline:
        report.update(stop_reason='rescore_timeout', elapsed_seconds=round(perf_counter()-start, 6))
        return row, report
    key = (updated['score'], metrics['crossings'], metrics['wirelength'], identifier)
    trial = (key, pose, comps, nets, index, data, repaired, updated, identifier)
    validation = check(trial)
    report['presentation'] = validation
    assignment = validation.get('assignment') or {}
    if (validation.get('status') != 'valid' or assignment.get('ambiguous') or
            assignment.get('far')):
        report['stop_reason'] = 'presentation'
        report['elapsed_seconds'] = round(perf_counter() - start, 6)
        return row, report
    if budget.remaining(reserve=EXPORT_RESERVE) <= 0:
        report['stop_reason'] = 'publication_reserve'
        report['elapsed_seconds'] = round(perf_counter() - start, 6)
        return row, report
    report.update(applied=True, elapsed_seconds=round(perf_counter() - start, 6),
                  input_routes_sha256=_routes_sha256(result[0]),
                  output_routes_sha256=_routes_sha256(routes))
    data['supply_corridor'] = report
    # The ordinary simplifier's cache and fingerprints continue to describe
    # its own output. The later transaction has separate verification.
    data['_candidate_cleanup']['finished_corridor'] = True
    data.setdefault('quality', {}).update(score=updated['score'], details=deepcopy(updated))
    return trial, report


def revalidate(data, par, placement, nets, index, routed_result, options):
    """Recheck actual postselection geometry without rerunning simplification."""
    from netlist2schematic.flow.run_flow import _routes_sha256, saved_routing_options
    from netlist2schematic.routing.sa_routing import validate_final_routes
    routed, metrics, validation = routed_result
    report = data['supply_corridor']
    rules = options or saved_routing_options({'validation': validation})
    _, actual, _ = validate_final_routes(par, nets, placement, index, routed, rules)
    if (not report['applied'] or actual != metrics or metrics != report['after']
            or report['output_routes_sha256'] != _routes_sha256(routed)):
        raise ValueError('Supply corridor geometry changed during publication')
    return routed, metrics, validation

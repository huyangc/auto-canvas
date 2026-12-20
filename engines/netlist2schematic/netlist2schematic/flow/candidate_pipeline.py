"""Independent candidate budgets; recover each pose before comparing drawings."""
from __future__ import annotations

from copy import deepcopy
from netlist2schematic.common.retained_strategies import strategy_mode
from time import perf_counter

from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError

POLICY = 'independent-candidates-2-3-then-1-v1'
FIRST = 'composition-first-then-2-3-then-1-v1'
NORMAL_SECONDS = 120.0
REPAIR_SECONDS = 30.0
RESCUE_SECONDS = 30.0
SPACING_SECONDS = 30.0
FAILURES = (RoutingFailure, RoutingValidationError)


def _accept(result, identifier):
    if result is None:
        return None
    if result[5][2].get('valid') is not True:
        raise RoutingValidationError('Candidate recovery returned unverified routes',
                                     {'reason': 'candidate_pipeline_validation'})
    actual = result[4].get('candidate_id', result[4].get('quality', {}).get('selected_candidate'))
    if str(actual) != identifier:
        raise ValueError('Candidate recovery returned a different candidate layout')
    return result


def _failed(exc):
    if exc.diagnostics.get('reason') == 'power_connections':
        raise exc
    return {'status': 'failed', 'message': str(exc),
            'diagnostics': deepcopy(exc.diagnostics)}


def _run_one(identifier, normal, *, budget, stages, check_source, normal_seconds,
             repair_seconds, rescue_seconds, spacing_seconds, spacing_scale,
             rescue_policy, fallback_policy, finishing_reserve, allow_recovery=True,
             on_checkpoint=None, layout_budget=None, allocation_reserve=None):
    from netlist2schematic.flow import run_flow
    from netlist2schematic.recovery import primary_recovery
    from netlist2schematic.recovery.spacing_retry import retry_spacing

    started = perf_counter()
    record = dict(candidate_id=identifier, status='failed', stages=[])
    rows = []
    result = None

    # Optional comparison time limits search only. The bridge can still
    # capture a finished or partial pose up to its original cutoff.
    def allocate(stage, requested):
        reserve = finishing_reserve if allocation_reserve is None else allocation_reserve
        return budget.allocate(f'candidate_{identifier}.{stage}', requested, reserve=reserve)

    def append(stage, requested, allocated, began, details):
        item = dict(stage=stage, candidate_id=identifier, requested_seconds=requested,
                    allocated_seconds=allocated, elapsed_seconds=round(perf_counter()-began, 6),
                    **details)
        record['stages'].append(deepcopy(item))
        stages.append(item)

    check_source()
    seconds = allocate('normal', normal_seconds)
    began = perf_counter()
    if seconds > 0:
        print(f'Candidate {identifier}: normal budget={seconds:g}s', flush=True)
        try:
            result = _accept(normal(identifier, seconds), identifier)
        except FAILURES as exc:
            result = None
            details = _failed(exc)
            rows = deepcopy(getattr(exc, '_primary_placements', None) or [])
            if not rows and getattr(exc, 'retry_context', None) is not None:
                rows = [dict(candidate_id=identifier, context=deepcopy(exc.retry_context),
                             checkpoint=deepcopy(getattr(exc, '_rescue_context', None)),
                             options=deepcopy(getattr(exc, 'retry_options', None)), attempt_index=0)]
            rows = [row for row in rows if str(row['candidate_id']) == identifier]
        else:
            details = dict(status='valid', metrics=deepcopy(result[5][1]))
    else:
        details = dict(status='skipped', reason='time_budget')
    append('normal', normal_seconds, seconds, began, details)
    check_source()
    if on_checkpoint is not None and rows and budget.remaining(finishing_reserve) > 0:
        on_checkpoint(identifier, rows=deepcopy(rows))

    if result is None and not allow_recovery:
        # An earlier candidate has a fully validated normal drawing. Keep this
        # candidate's normal attempt and diagnostic, but do not spend another
        # repair/rescue/spacing budget trying to compete with that incumbent.
        # The caller alone knows whether such an incumbent actually exists.
        for stage, requested in (('primary_repair', repair_seconds),
                                 ('local_rescue', rescue_seconds), ('spacing_retry', spacing_seconds)):
            append(stage, requested, 0., perf_counter(),
                   dict(status='skipped', reason='verified_normal_incumbent'))
        record['elapsed_seconds'] = round(perf_counter()-started, 6)
        record['recovery_skipped_for'] = 'verified_normal_incumbent'
        return None, record

    if result is None:
        began = perf_counter()
        seconds = allocate('primary_repair', repair_seconds) if rows and repair_seconds > 0 else 0.
        if seconds > 0:
            print(f'Candidate {identifier}: primary repair budget={seconds:g}s', flush=True)
            try:
                result, report, rows = primary_recovery.repair(
                    rows, deadline=perf_counter()+seconds, candidate_ids=(identifier,),
                    budget_source='independent_candidate_stage',
                    **({'layout_budget': layout_budget} if layout_budget is not None else {}))
                result = _accept(result, identifier)
            except FAILURES as exc:
                result = None
                details = _failed(exc)
            else:
                details = dict(status='valid' if result is not None else 'failed', primary_repair=report)
        else:
            details = dict(status='skipped', reason=('no_failure_context' if not rows else
                                                    'disabled' if repair_seconds == 0 else 'time_budget'))
        append('primary_repair', repair_seconds, seconds, began, details)
        check_source()
        if (on_checkpoint is not None and seconds > 0 and result is None and rows
                and budget.remaining(finishing_reserve) > 0):
            on_checkpoint(identifier, rows=deepcopy(rows))

    if result is None:
        began = perf_counter()
        checkpoints = [row for row in rows if row.get('context') is not None
                       and row.get('checkpoint') is not None]
        seconds = (allocate('local_rescue', rescue_seconds)
                   if checkpoints and rescue_policy == 'auto' and rescue_seconds > 0 else 0.)
        if seconds > 0:
            local_stages = []
            try:
                result = run_flow._try_candidate_rescues(checkpoints, 'auto', seconds, local_stages)
                result = _accept(result, identifier)
            except FAILURES as exc:
                result = None
                details = dict(_failed(exc), attempts=local_stages)
            else:
                details = dict(status='valid' if result is not None else 'failed', attempts=local_stages)
        else:
            details = dict(status='skipped', reason=(
                'disabled' if rescue_policy == 'off' or rescue_seconds == 0 else
                'no_failure_checkpoint' if not checkpoints else 'time_budget'))
        append('local_rescue', rescue_seconds, seconds, began, details)
        check_source()

    if result is None:
        began = perf_counter()
        chosen = primary_recovery.context_for_recovery(rows, candidate_ids=(identifier,))
        seconds = (allocate('spacing_retry', spacing_seconds)
                   if chosen is not None and fallback_policy == 'auto' and spacing_seconds > 0 else 0.)
        if seconds > 0 and not primary_recovery._spacing_allowed(chosen['context'], chosen['options'], spacing_scale):
            details = dict(status='skipped', reason='fixed_device_spacing')
        elif seconds > 0:
            print(f'Candidate {identifier}: spacing retry x{spacing_scale:g}, budget={seconds:g}s', flush=True)
            try:
                result = _accept(retry_spacing(deepcopy(chosen['context']),
                    routing_options=chosen['options'], scale=spacing_scale, seconds=seconds,
                    deadline=perf_counter()+seconds), identifier)
            except FAILURES as exc:
                details = _failed(exc)
            else:
                details = dict(status='valid', metrics=deepcopy(result[5][1]))
        else:
            details = dict(status='skipped', reason=(
                'disabled' if fallback_policy != 'auto' or spacing_seconds == 0 else
                'no_attempted_layout' if chosen is None else 'time_budget'))
        append('spacing_retry', spacing_seconds, seconds, began, details)
        check_source()

    record['elapsed_seconds'] = round(perf_counter()-started, 6)
    if result is not None:
        record.update(status='valid', routing_stage=result[4].get('routing_stage', 'normal'),
                      metrics=deepcopy(result[5][1]), score=result[4].get('quality', {}).get('score'),
                      seed=result[4].get('candidate_seed'), annealing=deepcopy(result[4].get('annealing', {})))
    return result, record


def run_candidates(source, par, normal, *, budget, stages, check_source, cell, seed, options,
                   normal_seconds=NORMAL_SECONDS, repair_seconds=REPAIR_SECONDS,
                   rescue_seconds=RESCUE_SECONDS, spacing_seconds=SPACING_SECONDS,
                   spacing_scale=1.5, fallback_seconds=60, fallback_policy='auto',
                   rescue_policy='auto', finishing_reserve=10, simplify_policy='safe',
                   simplify_seconds=5, route_tradeoff='strict', branch_layout='off',
                   recovery_experiment=None, candidate_archive=None, presentation_check=None,
                   composition='off', on_checkpoint=None, layout_budget=None):
    """Try port composition first when enabled. Candidate 1 is failure-only.

    Exhaustion preserves diagnostics instead of replacing the active framework
    with a bus drawing. Explicit legacy bus construction is a separate entry.
    """
    started = perf_counter()
    reserve_finish = getattr(on_checkpoint, 'reserve_finish', None)
    if reserve_finish is not None:
        reserve_finish(budget.remaining(finishing_reserve))
    # Keep both normal candidates. Once either has a verified normal result,
    # avoid spending recovery budgets on a failed secondary candidate.
    if recovery_experiment is None:
        recovery_experiment = strategy_mode('NETLIST2SCHEMATIC_RSI_RECOVERY')
    if recovery_experiment not in ('off', 'keep-normal-success'):
        raise ValueError('Unknown RSI recovery experiment')
    records, results = [], []
    policy = FIRST if composition == 'auto' else POLICY
    report = dict(version=policy, primary_candidates=['2', '3'],
                  candidate_order=[], reference_fallback_only=True, automatic_bus=False,
                  stage_caps=dict(normal=normal_seconds, primary_repair=repair_seconds,
                                  local_rescue=rescue_seconds, spacing_retry=spacing_seconds),
                  candidates=records)
    if recovery_experiment != 'off':
        report['recovery_experiment'] = dict(version='keep-normal-success-v1',
            scope='skip_failed_secondary_recovery_only_after_verified_normal_success',
            normal_candidates_unchanged=True)
    from netlist2schematic.routing.routing_rules import RoutingOptions
    routing = options or RoutingOptions()
    from netlist2schematic.flow import route_family
    route_options = {}
    validate_channels = (getattr(presentation_check, 'for_corridor', None)
                         if route_family.enabled() else None)

    def run_sa(identifier, *, reserve=finishing_reserve):
        report['candidate_order'].append(identifier)
        if candidate_archive is not None:
            candidate_archive.begin(identifier)
        normal_incumbent = identifier == '3' and any(
            r['status'] == 'valid' and r['stages'][0]['status'] == 'valid' for r in records)
        result, record = _run_one(identifier, normal, budget=budget, stages=stages,
            check_source=check_source, normal_seconds=normal_seconds, repair_seconds=repair_seconds,
            rescue_seconds=rescue_seconds, spacing_seconds=spacing_seconds, spacing_scale=spacing_scale,
            rescue_policy=rescue_policy, fallback_policy=fallback_policy,
            finishing_reserve=finishing_reserve, allocation_reserve=reserve,
            **({'layout_budget': layout_budget} if layout_budget is not None else {}),
            **({'on_checkpoint': on_checkpoint} if on_checkpoint is not None else {}),
            allow_recovery=not (recovery_experiment == 'keep-normal-success' and normal_incumbent))
        records.append(record)
        if result is not None:
            metadata = result[4]
            quality = deepcopy(metadata['quality']['details'])
            key = (quality['score'], result[5][1]['crossings'], result[5][1]['wirelength'], identifier)
            results.append(deepcopy((key, *result[:5], result[5], quality, identifier)))
            if on_checkpoint is not None and budget.remaining(finishing_reserve) > 0:
                on_checkpoint(identifier, result=deepcopy(result))
        if candidate_archive is not None:
            # Reuse the already detached pipeline result for optional evidence.
            # Candidate capture must not write files before the next allocation.
            candidate_archive.record(tuple(results[-1][1:7]) if result is not None else None, record)

    def select_cleaned(batch, *, reserve=5.):
        from netlist2schematic.flow.aesthetic_flow import _clean_primary_results
        from netlist2schematic.flow.candidate_selection import select_result
        # Keep both ordinary attempts and their recovery windows ahead of
        # optional signal proposals. A proposal never consumes the next
        # layout's allocation or the final publication reserve.
        if validate_channels:
            from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE
            # The independent presentation trial and final renderer both
            # consume time. Charge every optional solve, cleanup and ranking
            # to the same window, even if a new tree fails or times out.
            trial_reserve = max(reserve + 2., EXPORT_RESERVE)
            for raw in batch:
                if raw[8] not in ('2', '3'):
                    continue
                end = perf_counter() + min(1.15, budget.remaining(reserve=trial_reserve))
                route_family.prepare(route_options, par, source, cell, raw, routing,
                                     simplify_policy, simplify_seconds, route_tradeoff, end)
            if len(batch) == 1:
                route_family.qualify_once(route_options, batch[0], budget, validate_channels, reserve)
            reserve = max(reserve, EXPORT_RESERVE)
        cleaned, cleanup = _clean_primary_results(source, cell, par, batch, records,
            routing, simplify_policy, simplify_seconds, route_tradeoff,
            budget_limit=budget.remaining(reserve=reserve))
        if route_options:
            end = perf_counter() + min(.35, budget.remaining(reserve=reserve))
            for row in cleaned:
                route_family.assess(route_options, par, row, routing, end)
        if branch_layout == 'auto':
            from netlist2schematic.plugins.organization.branch_layout import select_results
            # Optional reranking must leave the same publication reserve as cleanup.
            choice_deadline = perf_counter() + budget.remaining(reserve=reserve)
            selector = lambda values: select_results(values, choice_deadline=choice_deadline)
        else:
            selector = lambda values: select_result(values, stage='after_shared_route_simplification')
        if presentation_check is None:
            selected, selection = selector(cleaned)
        else:
            from netlist2schematic.flow.presentation_eligibility import choose
            selected, selection = choose(cleaned, selector, presentation_check)
            if route_options:
                selected, selection, cleanup = route_family.qualify_layouts(
                    route_options, cleaned, selector, selected, selection, records,
                    cleanup, budget, validate_channels)
            for check in selection['presentation_eligibility']['checks']:
                for record in records:
                    if record['candidate_id'] == check['candidate_id']:
                        record['presentation_validation'] = deepcopy(check)
        return cleaned, selected, selection, cleanup

    # Prepare the actual drawing before any placement/annealing. A relative
    # verdict must reuse this same search, even if both SA candidates fail.
    selected, selection, cleanup = None, {}, None
    prepared = None
    direct = None
    if composition == 'auto':
        from netlist2schematic.plugins.composition.choose import prepare, compare
        check_source()
        # A fixed 14-second reserve would disable the first attempt on a
        # short request. Allow up to a quarter of such a budget for search,
        # preserving the recovery publication floor and the caller's reserve.
        reserve = max(4.75, finishing_reserve, min(14., 0.75 * budget.remaining()))
        prepared = prepare(par, source, cell, routing, simplify_policy, simplify_seconds,
                           route_tradeoff, presentation_check, budget, reserve=reserve)
        if prepared.report['stages']:
            report['candidate_order'].append('4')
            if candidate_archive is not None:
                # Preserve evidence even if a later check interrupts selection.
                # complete() replaces this pending snapshot with the final row.
                leading = (prepared.options[prepared.leading_index()][1]
                           if prepared.options else None)
                candidate_archive.record(leading[1:7] if leading else None, dict(
                    candidate_id='4', status='valid' if leading else 'failed',
                    reason=prepared.report['reason'], stages=prepared.report['stages']))
        # Budget the 5 s rail-planning cap above the *actual* finishing
        # reserve, plus 2 s for export overhead and a primary attempt.
        # Otherwise defer this trial to the ordinary comparison phase.
        trial_reserve = max(reserve, finishing_reserve + 5. + 2.)
        direct = prepared.try_direct(presentation_check, budget, trial_reserve)
        check_source()
    if direct:
        selected, selection, experiment = direct
    else:
        # Keep a comparison window above the ordinary 5 s export reserve.
        # Bound it by the time left so a pending projection cannot starve
        # the primary search on very short requests.
        deferred = prepared is not None and prepared.needs_presentation()
        window = min(6., 0.75 * budget.remaining()) if deferred else 0.
        sa_reserve = max(finishing_reserve, window)
        run_sa('2', reserve=sa_reserve)
        run_sa('3', reserve=sa_reserve)
        if results:
            results, selected, selection, cleanup = select_cleaned(
                results, reserve=max(5., window))
        if prepared is not None:
            check_source()
            selected, selection, experiment = compare(
                selected, selection, par, source, cell, routing, simplify_policy,
                simplify_seconds, route_tradeoff, presentation_check, budget, prepared=prepared)
            check_source()

    if prepared is not None:
        route_options.update(getattr(prepared, 'route_options', {}))
        report['composition'] = experiment
        won = selected is not None and selected[8] == '4'
        if prepared.options:
            # Archive the exact winner or the measured leading alternative.
            gate = experiment.get('readability', {})
            idx = gate.get('choice_index', 0)
            if won:
                idx = next(i for i, opt in enumerate(prepared.options) if opt[1] is selected)
            audit, row, _ = prepared.options[idx]
            _accept(row[1:7], '4')
            record = dict(candidate_id='4', status='valid', routing_stage='normal',
                          selected=won, selection_outcome='selected' if won else 'rejected',
                          reason=experiment['reason'], projection_family=audit['family'],
                          verdict=audit['verdict'], choice_index=idx,
                          elapsed_seconds=experiment['elapsed_seconds'],
                          metrics=deepcopy(row[6][1]), score=row[7]['score'],
                          stages=deepcopy(experiment['stages']))
            for name in ('presentation', 'retention'):
                if name in audit:
                    record['presentation_validation' if name == 'presentation' else name] = deepcopy(audit[name])
            results.insert(0, row)
            records.insert(0, record)
            if won:
                cleanup = dict(policy='composition_first' if direct else 'composition_after_primary_cleanup',
                               primary=cleanup, composition=experiment['cleanup'])
        elif experiment['stages']:
            records.insert(0, dict(candidate_id='4', status='failed', reason=experiment['reason'],
                                   elapsed_seconds=experiment['elapsed_seconds'],
                                   stages=deepcopy(experiment['stages'])))

    preferred, variant_cleanup = route_family.pick(
        route_options, selected, selection, records, report, cleanup, budget, validate_channels)
    if preferred is not selected:
        results = [preferred if row is selected else row for row in results]
        selected, cleanup = preferred, variant_cleanup

    # Run the reference only when no usable drawing survived. The absence of
    # a presentation check is not itself a confirmed failure.
    rejected = selection.get('presentation_eligibility', {}).get('stop_reason') == 'no_verified_presentation'
    if (selected is None or (prepared is not None and rejected)) and fallback_policy == 'auto':
        offset = len(results)
        # A failed projection trial can consume the optional cleanup margin.
        # Give the last resort up to one second of that margin, while keeping
        # the formal export floor and the original overall deadline.
        last_reserve = finishing_reserve
        if prepared is not None and prepared.options:
            last_reserve = min(finishing_reserve, max(3., budget.remaining() - 1.))
        run_sa('1', reserve=last_reserve)
        if len(results) > offset:
            batch, reference, decision, reference_cleanup = select_cleaned(results[offset:])
            results[offset:] = batch
            # When every formal check fails, retain the preferred primary
            # for independent export and its original diagnostics. A failed
            # reference is still recorded in the candidate archive. An
            # unchecked reference can still pass the mandatory final export.
            reference_status = decision.get('presentation_eligibility', {}).get('stop_reason')
            if selected is None or reference_status != 'no_verified_presentation':
                selected, selection, cleanup = reference, decision, reference_cleanup
                if prepared is not None:
                    experiment['selected'] = selected[8]

    if selected is None:
        check_source()
        report.update(selected_candidate=None, selected_stage=None,
                      stop_reason='no_verified_layout_preserving_route',
                      elapsed_seconds=round(perf_counter()-started, 6))
        if candidate_archive is not None:
            candidate_archive.complete([], report)
        raise RoutingFailure('No candidate pipeline produced a verified drawing; automatic bus replacement is disabled',
            dict(reason='candidate_pipelines_failed', automatic_bus=False,
                 candidate_pipeline=deepcopy(report), stages=deepcopy(stages)))

    # Notify embedding callers before optional polish or export can time out.
    # A corridor trial cannot change the identity of this winner.
    notify_selection = getattr(on_checkpoint, 'selected', None)
    if notify_selection is not None:
        notify_selection(selected[8])
    if strategy_mode('NETLIST2SCHEMATIC_RSI_SIGNAL_CORRIDOR') == 'interior':
        from netlist2schematic.flow.finish_corridor import finish
        # A caller that only supplies an unbounded checker keeps its winner.
        bounded = getattr(presentation_check, 'for_corridor', None)
        finished, evidence = finish(selected, par, routing, budget, bounded)
        if evidence:
            report['supply_corridor'] = evidence
        if finished is not selected:
            results = [finished if row is selected else row for row in results]
            selected = finished
            for record in records:
                if str(record['candidate_id']) == selected[8] and record.get('status') == 'valid':
                    record['selection_metrics'] = record.get('metrics')
                    record.update(metrics=deepcopy(selected[6][1]), score=selected[7]['score'],
                                  quality=deepcopy(selected[7]), metrics_stage='after_corridor')
                    if evidence.get('presentation'):
                        record['presentation_validation'] = deepcopy(evidence['presentation'])

    _, placement, comps, nets, index, metadata, routed, quality, identifier = selected
    report.update(selected_candidate=identifier, selected_stage=metadata.get('routing_stage', 'normal'),
                  reference_fallback_used=identifier == '1', selection=deepcopy(selection),
                  stop_reason='independent_excellence' if direct else 'verified_candidates_compared',
                  elapsed_seconds=round(perf_counter()-started, 6))
    metadata['candidate_pipeline'] = deepcopy(report)
    metadata.setdefault('quality', {}).update(
        candidate_policy=policy, candidate_order=report['candidate_order'],
        reference_fallback_only=True, reference_fallback_used=identifier == '1',
        selected_candidate=identifier, score=quality['score'], details=deepcopy(quality),
        candidates=deepcopy(records), selection_policy=selection['policy'],
        routing_selection=deepcopy(selection),
        comparison_stage='independent_readability' if direct else 'after_shared_route_simplification',
        candidate_cleanup=deepcopy(cleanup), score_usage='diagnostics_and_layout_feedback_only')
    check_source()
    if candidate_archive is not None:
        candidate_archive.complete(results, report)
    return placement, comps, nets, index, metadata, routed

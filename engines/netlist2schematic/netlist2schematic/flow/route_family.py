"""Independent routing plans per placement; no route edits during selection.

Generation offers the same placement to two tree builders. Rank the layout
families on their ordinary proposal as before. A proven export failure is
specific to one drawing. Its peer may represent that layout only after
independent verification and comparison on its own actual metrics.
"""
from copy import deepcopy
from time import perf_counter

from netlist2schematic.routing.interior import enabled
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError


def prepare(families, par, source, cell, row, options, policy, seconds, tradeoff, deadline,
            *, cleaner=None):
    """Generate before cleanup and comparisons, with the original still eligible."""
    _, pl, comps, nets, index, data, primary, _, key = row
    if (not enabled()
            or key not in ('2', '3', '4') or not primary[2].get('parameters')
            or data.get('routing_stage', 'normal') != 'normal'
            or ('power_connections' in data and not data.get('directional_power'))
            or deadline <= perf_counter() + .04):
        return
    from netlist2schematic.flow.aesthetic_flow import _clean_primary_results
    from netlist2schematic.flow.run_flow import _saved_positions
    from netlist2schematic.layout.layout_quality import evaluate_quality
    from netlist2schematic.routing.channel_search import race

    entry = None
    try:
        module_plan = data.get('passive_skeleton', {}).get('plan') or {}
        pose, alternate = race(
            par, nets, pl, index, primary, options, deadline,
            compose=key == '4', groups=module_plan.get('groups', ()))
        if alternate is primary:
            return
        audit = deepcopy(alternate[2]['channel_search'])
        audit.update(candidate=key, accepted=False, outcome='no_competitive_route')
        entry = families[id(pl)] = dict(audit=audit, pose=pl)
        if alternate[0] is primary[0]:
            return
        audit['outcome'] = 'insufficient_cleanup_time'
        scored = evaluate_quality(
            par, pose, comps, nets, index, alternate[0], alternate[1], data.get('structs', []),
            deadline=deadline)
        meta = deepcopy(data)
        if pose is not pl:
            meta['layout_grid']['row_y'] = list(pose.row_y)
            meta['placement'] = _saved_positions(pose, comps)
            if module_plan.get('applicable'):
                from netlist2schematic.plugins.passive_skeleton.plan import measure
                report = meta['passive_skeleton']
                if getattr(pose, 'passive_module_guides', None):
                    report['module_connections'] = deepcopy(pose.passive_module_guides)
                report['current'] = measure(pose, comps, index, module_plan)
                report['measurement_stage'] = 'channel_allocation'
        meta['quality'].update(score=scored['score'], details=deepcopy(scored))
        metrics = alternate[1]
        if key == '4':
            meta.update(optimization_metrics_stage='validated_channel_tracks',
                        optimization_metrics=deepcopy(metrics))
        rank = scored['score'], metrics['crossings'], metrics['wirelength'], key
        proposal = rank, pose, comps, nets, index, meta, alternate, scored, key
        # Cleanup stops on its own deadline, then verifies and records the
        # accepted geometry. Reserve a margin for that final bookkeeping.
        left = min(.32, .68 * (deadline - perf_counter()))
        if left > .02:
            variants, cleanup = (cleaner or _clean_primary_results)(
                source, cell, par, [proposal], [], options, policy, seconds, tradeoff, budget_limit=left)
            if perf_counter() <= deadline:
                entry.update(row=variants[0], cleanup=cleanup)
                audit['outcome'] = 'prepared'
    except (RoutingFailure, RoutingValidationError) as error:
        # The original drawing is complete. No partial trial enters selection.
        if entry is None:
            entry = families[id(pl)] = dict(audit=dict(candidate=key, accepted=False), pose=pl)
        entry['audit'].update(outcome=error.diagnostics.get('reason', 'unverified_route'))


def assess(families, par, row, options, deadline):
    """Evaluate peers on the same basis before any family is nominated."""
    entry = families.get(id(row[1]))
    if not entry or 'row' not in entry or entry['pose'] is not row[1]:
        return
    from netlist2schematic.routing.channel_search import merit, _crowding
    from netlist2schematic.routing.interior import deepened, far_tracks, moved_return, plan
    from netlist2schematic.routing.routing_rules import build_scene, check_deadline

    audit, variant = entry['audit'], entry['row']
    audit['accepted'] = entry['preferred'] = False
    try:
        exposure, spans = [], []
        depths = []
        crowding = []
        blocked = []
        for r in (row, variant):
            _, pose, _, nets, index, _, solution, _, _ = r
            scene = build_scene(par, nets, pose, index, options=options, deadline=deadline)
            band = plan(par, scene, deadline)
            if not band:
                audit['outcome'] = 'no_supply_reference'
                return
            distance, detail = band.exposure(solution[0], scene)
            exposure.append(distance)
            spans.append(detail)
            depths.append(far_tracks(solution[0], scene))
            crowding.append(_crowding(solution, scene, deadline))
            blocked.append(band.obstructed(solution[0], scene, deadline))
        released = blocked[0] - blocked[1]
        gain = merit(row[6][1], variant[6][1], *exposure, options, released) - audit['added_spacing'] * .5
        check_deadline(deadline, 'channel_assessment')
        audit.update(exposure=exposure, close_crossings=crowding, obstructed_links=blocked,
                     metrics=[row[6][1], variant[6][1]], gain=round(gain, 4))
        audit['max_local_return'] = [max(depth.values(), default=0) for depth in depths]
        if deepened(*depths, options.cross_clearance):
            audit['outcome'] = 'new_local_loop'
            return
        if moved_return(*spans, options.cross_clearance):
            audit['outcome'] = 'displaced_return'
            return
        entry['preferred'] = gain > 0 and crowding[1] <= crowding[0]
        audit['outcome'] = 'eligible' if entry['preferred'] else 'trace_guard'
    except (RoutingFailure, RoutingValidationError) as error:
        audit['outcome'] = error.diagnostics.get('reason', 'assessment_failed')


def qualify_once(families, row, budget, check, reserve):
    """Check a sole family's finished alternative before optional time expires.

    Both layout attempts have finished. Cleanup of the *ordinary* result
    can consume the rest of the optional rendering window. Run the same
    bounded exporter at most once, with its full publication reserve. The
    selected drawing must still qualify and win the layout comparison.
    """
    from netlist2schematic.flow.corridor_check import MAX_CHECK_SECONDS
    from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE

    entry = families.get(id(row[1]))
    if (not entry or entry['pose'] is not row[1] or 'row' not in entry
            or 'checked' in entry or row[8] not in ('2', '3')):
        return
    available = budget.remaining(reserve=EXPORT_RESERVE)
    if not 0 < available < MAX_CHECK_SECONDS:
        return
    option = entry['row']
    validation = check(option)
    entry['audit']['early_check'] = dict(available=available, result=validation)
    if budget.remaining(reserve=EXPORT_RESERVE) <= 0:
        validation = dict(status='not_checked', reason='final_publication_reserve')
    # No mutable state or live placement escapes into the saved audit.
    entry['checked'] = option, validation, reserve


def _admit(entry, row, budget, check):
    """Bind the bounded formal-export verdict to the exact verified proposal."""
    from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE
    option, audit = entry['row'], entry['audit']
    if option[8] != row[8]:
        return False
    checked, validation, reserve = entry.get('checked', (None, None, EXPORT_RESERVE))
    if checked is not None and checked is not option:
        audit['outcome'] = 'changed_proposal'
        return False
    if budget.remaining(reserve=reserve) <= 0:
        audit['outcome'] = 'publication_reserve'
        return False
    if 'composition_family' in row[5]:
        option[5]['composition_family'] = row[5]['composition_family']
    if checked is None:
        validation = check(option)
    audit['presentation'] = validation
    risk = validation.get('assignment') or {}
    if (validation.get('status') != 'valid' or risk.get('far') or risk.get('ambiguous')
            or budget.remaining(reserve=reserve) <= 0):
        audit['outcome'] = 'presentation_guard'
        return False
    return True


def _record(entry, row, selection, records, cleanup):
    option, audit = entry['row'], entry['audit']
    validation = audit['presentation']
    selection['signal_choice'] = dict(layout_candidate=row[8], method=audit['selected'],
                                      metrics=deepcopy(option[6][1]), presentation=validation)
    for record in records:
        if record['candidate_id'] == row[8]:
            record['layout_metrics'] = deepcopy(record.get('metrics'))
            if 'passive_skeleton' in option[5]:
                record['passive_skeleton'] = deepcopy(option[5]['passive_skeleton'])
            record.update(metrics=deepcopy(option[6][1]), score=option[7]['score'],
                          quality=deepcopy(option[7]), metrics_stage='generated_signals',
                          presentation_validation=validation,
                          route_simplification=deepcopy(option[5].get('route_simplification')))
    # Keep the original selection and its per-candidate budget reproducible.
    details = dict(policy='layout-then-signal-v1', layout=cleanup, signal=entry['cleanup'])
    return option, details


def qualify_layouts(families, rows, selector, chosen, decision, records, cleanup, budget, check):
    """A failed presentation rules out a drawing, not all trees on its layout.

    Only a confirmed rejection opens a second slot. Finish all ordinary
    trials first. Unsupported, excluded or unchecked proposals stay out of
    this comparison. No search, cleanup or provisional wire edits occur here.
    """
    original = chosen, decision, cleanup
    proof = decision['presentation_eligibility']
    if not check or proof['stop_reason'] not in ('valid', 'no_verified_presentation'):
        return original
    rejected = {c['candidate_id']: c for c in proof['checks'] if c['status'] == 'failed'}
    if not rejected:
        return original
    alternatives, options = {}, []
    for i, row in enumerate(rows):
        if row[8] not in rejected:
            if row is chosen and proof['stop_reason'] == 'valid':
                options.append(row)
            continue
        entry = families.get(id(row[1]))
        if (not entry or entry['pose'] is not row[1] or not entry.get('preferred')
                or entry['row'][8] != row[8]):
            continue
        entry['audit']['ordinary_presentation'] = rejected[row[8]]
        if _admit(entry, row, budget, check):
            options.append(entry['row'])
            alternatives[id(entry['row'])] = i, entry
    if not alternatives:
        return original
    representative, selection = selector(options)
    if id(representative) not in alternatives:
        return original
    i, entry = alternatives[id(representative)]
    initial = rows[i]
    rows[i] = representative
    entry['audit']['outcome'] = 'qualified_for_comparison'
    selection['layout_metrics'] = deepcopy(initial[6][1])
    selection['presentation_eligibility'] = dict(
        proof, stop_reason='valid', selected_candidate=representative[8],
        checks=[c for c in proof['checks'] if c['candidate_id'] != representative[8]] +
               [dict(candidate_id=representative[8], **entry['audit']['presentation'])])
    if decision.get('structure_excluded_candidates'):
        selection['structure_excluded_candidates'] = decision['structure_excluded_candidates']
    _, detail = _record(entry, initial, selection, records, cleanup)
    return representative, selection, detail


def pick(families, row, selection, records, report, cleanup, budget, check):
    """Choose between previously verified, immutable drawings of the same layout."""
    if row is None or not families:
        return row, cleanup
    report['route_generation'] = dict(
        policy='layout-then-signal-v1', proposals=[v['audit'] for v in families.values()])
    if selection.get('presentation_eligibility', {}).get('stop_reason') == 'no_verified_presentation':
        return row, cleanup
    for entry in families.values():
        if entry.get('row') is row and entry['audit'].get('outcome') == 'qualified_for_comparison':
            entry['audit'].update(accepted=True, outcome='selected')
            return row, cleanup
    entry = families.get(id(row[1]))
    if not entry or entry.get('pose') is not row[1] or not entry.get('preferred') or not check:
        return row, cleanup
    if not _admit(entry, row, budget, check):
        return row, cleanup
    entry['audit'].update(accepted=True, outcome='selected')
    if isinstance(selection.get('selected_metrics'), dict):
        prior = selection['layout_metrics'] = selection['selected_metrics']
        selection['selected_metrics'] = {k: entry['row'][6][1].get(k, v) for k, v in prior.items()}
    return _record(entry, row, selection, records, cleanup)

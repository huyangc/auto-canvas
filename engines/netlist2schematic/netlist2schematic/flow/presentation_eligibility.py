"""Check formal delivery of existing candidates, without layout or routing.

The native quality order is unchanged. A definite presentation failure may
exclude a candidate; an unperformed check is unknown, never a failure or pass.
The original final exporter still independently verifies the delivered result.
"""
from copy import deepcopy
from pathlib import Path
import tempfile
from time import perf_counter

FLAG = 'NETLIST2SCHEMATIC_RSI_PRESENTATION_ELIGIBILITY'
VERSION = 'same-run-presentation-eligibility-v1'


def choose(results, selector, check):
    original, original_selection = selector(results)
    selected, selection = original, original_selection
    excluded = set(original_selection.get('structure_excluded_candidates', ()))
    pending = [r for r in results if r[8] not in excluded]
    checks = []
    while pending:
        # The original selection already accounts for structural exclusions.
        # Recompare only after a failed export has removed a candidate.
        outcome = check(selected)
        if outcome['status'] not in ('valid', 'failed', 'not_checked'):
            raise ValueError('Unsupported candidate presentation check status')
        checks.append(dict(candidate_id=selected[8], **outcome))
        if outcome['status'] != 'failed':
            break
        pending = [r for r in pending if r[8] != selected[8]]
        if pending:
            selected, selection = selector(pending)
    if not pending:
        # Preserve native failure diagnostics when no presentation can be
        # certified. Do not silently return an unverified alternative as good.
        selected, selection = original, original_selection
    selection = deepcopy(selection)
    # Filtering must not erase why a routed candidate was already ineligible.
    if excluded:
        selection['structure_excluded_candidates'] = sorted(
            excluded | set(selection.get('structure_excluded_candidates', ())))
    selection['presentation_eligibility'] = dict(version=VERSION, checks=checks,
        native_preferred_candidate=original[8],
        selected_candidate=selected[8],
        stop_reason=('no_verified_presentation' if not pending else checks[-1]['status']),
        final_independent_export_required=True, no_sa_or_astar=True)
    if selected is not original and 'route_choice' in original_selection:
        # Keep the attempted pair separate from the delivered drawing's rank.
        selection['presentation_eligibility']['initial_route_choice'] = deepcopy(
            original_selection['route_choice'])
    return selected, selection


def checker(source, cell, par, seed, budget, power_rails, source_hash):
    """Use the existing real exporter on disposable, immutable snapshots."""
    from netlist2schematic.common.sa_common import write_json
    from netlist2schematic.flow.candidate_state import snapshot
    from netlist2schematic.plugins.formal_output.formal_output import generate

    source = Path(source).resolve()

    def check(row, *, corridor=False, rejected_slots=None, supplies=False):
        started = perf_counter()
        # Normal candidate evaluation retains the existing admission guard.
        # Optional work after selection must also bound the entire exporter.
        reserve = 3.
        if corridor:
            from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE
            from netlist2schematic.flow.corridor_check import verify
            reserve = EXPORT_RESERVE
        available = budget.remaining(reserve=reserve)
        if available <= 0:
            return dict(status='not_checked', reason='final_publication_reserve', elapsed_seconds=0.)
        data = snapshot(tuple(row[1:7]), source, cell, par, seed, row[8], 'presentation-check',
            source_hash=source_hash, supply_policy=getattr(par, 'CURRENT_POLICY', None))
        # Existing run folders may already be deep on Windows. The real formal
        # exporter creates several nested transactional folders of its own.
        # Keep this disposable input under the system temp root, not under the
        # report hierarchy, and verify ownership before recursive cleanup.
        try:
            temporary_root = Path(tempfile.gettempdir()).resolve()
            directory_context = tempfile.TemporaryDirectory(prefix='n2s-present-', dir=temporary_root)
            with directory_context as directory:
                stage = Path(directory).resolve()
                assert stage.is_relative_to(temporary_root)
                path = stage/'candidate-placement.json'
                write_json(path, data)
                available = budget.remaining(reserve=reserve)
                if available <= 0:
                    return dict(status='not_checked', reason='final_publication_reserve',
                                elapsed_seconds=perf_counter()-started)
                try:
                    if corridor:
                        labels = verify(path, power_rails, source.stem, available)
                    else:
                        manifest = generate(path, stage/'formal', power_rails=power_rails,
                                            rail_seconds=min(5., available), title=source.stem)
                except TimeoutError:
                    outcome = dict(status='not_checked', reason='formal_check_timeout')
                except ValueError as error:
                    if rejected_slots is not None:
                        rejected_slots.update(getattr(error, 'wire_slots', {}))
                    outcome = dict(status='failed', reason=str(error))
                else:
                    outcome = dict(status='valid')
                    if supplies and not corridor:
                        # A local branch can save wire but split a shared supply
                        # when its new pin or caption blocks the common track.
                        # Report actual groups from the final exporter on request.
                        outcome['shared'] = [group['ports'] for group in
                                             manifest['power_snapshot']['view']['groups']]
                    if row[8] == '4' and row[5].get('passive_layout_policy') == 'port-sections':
                        from netlist2schematic.plugins.composition.compaction import label_risk
                        outcome['assignment'] = label_risk(
                            row[1], row[4], labels if corridor else manifest['style']['labels'])
        except OSError as error:
            # Temporary creation, export and cleanup are all optional I/O.
            # Their failure must not prevent independent native publication.
            return dict(status='not_checked', reason='temporary_snapshot_unavailable',
                        detail=str(error), elapsed_seconds=perf_counter()-started)
        outcome['elapsed_seconds'] = perf_counter()-started
        return outcome

    check.for_corridor = lambda row: check(row, corridor=True)
    check.with_supplies = lambda row: check(row, supplies=True)
    check.with_conflicts = lambda row, slots: check(row, rejected_slots=slots)
    return check

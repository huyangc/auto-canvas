"""A separate experimental contestant after the normal flow has a deliverable."""

from copy import deepcopy
from time import perf_counter

from netlist2schematic.layout.layout_quality import evaluate_quality
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .comparison import VERSION as SCORE_VERSION
from .comparison import decide, describe_stage
from .criterion import prefer
from .retention import VERSION, protect
from .search import search
from .topology import compile_model


def candidate(par, parent, pl, result):
    _, _, comps, nets, index, original = parent[:6]
    from netlist2schematic.flow.run_flow import _saved_positions

    # Transfer only electrical metadata. The old grid, poses, selection
    # claims, cached validation, offsets and supply records are not reusable.
    data = {
        key: deepcopy(original[key])
        for key in ("levels", "sym_pairs", "structs", "attach")
        if key in original
    }
    routes, metrics, _validation = result
    quality = evaluate_quality(par, pl, comps, nets, index, routes, metrics, data.get("structs", []))
    data.update(
        layout_grid={"column_x": pl.column_x, "row_y": pl.row_y},
        placement=_saved_positions(pl, comps),
        layout_style="structured",
        candidate_id="4",
        routing_stage="normal",
        source_note="incidence-columns-v1",
        optimization_metrics_stage="validated_column_tracks",
        optimization_metrics=deepcopy(metrics),
        passive_layout_policy="port-sections",
        passive_layout={"version": "incidence-columns-v1", "policy": "port-sections"},
        annealing={"used": False},
        quality={"score": quality["score"], "details": quality},
    )
    key = (quality["score"], metrics["crossings"], metrics["wirelength"], "4")
    return key, pl, comps, nets, index, data, result, quality, "4"


def compare(selected, selection, par, source, cell, options, policy, seconds, tradeoff, check, budget):
    """A failed or inconclusive experiment has no authority over the incumbent."""
    from netlist2schematic.flow.aesthetic_flow import _clean_primary_results

    started = perf_counter()
    incumbent = selected[8]
    report = {
        "version": VERSION,
        "ranking_version": SCORE_VERSION,
        "incumbent": incumbent,
        "stages": [],
        "choices": [],
    }

    def finish(reason, winner=selected, decision=selection):
        report.update(
            reason=reason, selected=winner[8], elapsed_seconds=round(perf_counter() - started, 6)
        )
        return winner, decision, report

    if check is None:
        return finish("formal_validation_required")
    if budget.remaining(reserve=9.0) < 0.25:
        return finish("publication_reserve")
    if any(c.get("fixed") for c in selected[2]):
        return finish("fixed_component")
    model = compile_model(par, selected[2])
    if model is None:
        return finish("unsupported_incidence")
    baseline = describe_stage(model, selected[1], selected[6][1])
    report["baseline"] = baseline
    deadline = started + min(3.5, budget.remaining(reserve=9.0))
    stats = {"stage": "incidence_columns"}
    report["stages"].append(stats)
    proposals = []
    try:
        proposals.extend(search(par, model, selected[3], selected[4], options, deadline, stats))
    except (RoutingFailure, RoutingValidationError) as error:
        stats["stop"] = str(error)[:200]
    stats["seconds"] = round(perf_counter() - started, 5)
    if not proposals:
        return finish("no_verified_alternative")
    # Do not charge a second full simplifier budget, even on the winning row.
    proposals.sort(key=lambda p: p[0])
    for _, pl, result, _ in proposals[:3]:
        remaining = min(1.0, started + 6.0 - perf_counter(), budget.remaining(reserve=7.0))
        if remaining <= 0:
            return finish("publication_reserve")
        row = candidate(par, selected, pl, result)
        rows, cleanup = _clean_primary_results(
            source, cell, par, [row], [], options, policy, seconds, tradeoff, budget_limit=remaining
        )
        row = rows[0]
        traits = describe_stage(model, pl, row[6][1])
        verdict = decide(baseline, traits)
        attempt_previous = prefer(baseline, traits)
        attempt = {"measurement": traits, "verdict": verdict, "rule_v2": attempt_previous}
        report["choices"].append(attempt)
        if verdict != "better":
            continue
        # Leave the full rail allowance (5 s) and rendering slack in
        # addition to the 7 s needed by the independent final export.
        if budget.remaining(reserve=14.0) <= 0:
            return finish("publication_reserve")
        checked = check(row)
        attempt["presentation"] = checked
        if checked["status"] != "valid":
            continue
        # Compare the exact two eligible drawings. No additional search on
        # veto, so this check can be audited independently of the ranking.
        issues = protect(model, selected[1], pl, baseline, traits)
        attempt["retention"] = {"version": VERSION, "issues": issues}
        if issues:
            return finish("preserved_existing_roles")
        report["cleanup"] = cleanup
        decision = {
            "policy": VERSION,
            "selected_candidate": row[8],
            "selected_metrics": deepcopy(row[6][1]),
            "comparison_stage": "after_shared_route_simplification",
            "primary_selection": deepcopy(selection),
            "presentation_eligibility": {
                "selected_candidate": "4",
                "checks": [dict(candidate_id="4", **checked)],
                "final_independent_export_required": True,
            },
            "reason": "port_section_improvement_under_trace_guards",
        }
        return finish("adopted", row, decision)
    return finish("no_publishable_gain")

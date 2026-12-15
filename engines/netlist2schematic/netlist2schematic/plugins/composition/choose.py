"""A separate bounded projection after the normal flow has a deliverable."""

from copy import deepcopy
from time import perf_counter

from netlist2schematic.layout.layout_quality import evaluate_quality
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .alternatives import projections
from .arms import correspondence
from .axis_reading import VERSION as SCORE_VERSION
from .rank_projection import VERSION, choose, describe_projection, priority
from .retention import VERSION as RETENTION
from .retention import protect
from .search import search, shape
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
    quality = evaluate_quality(
        par, pl, comps, nets, index, routes, metrics, data.get("structs", [])
    )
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


def compare(
    selected,
    selection,
    par,
    source,
    cell,
    options,
    policy,
    seconds,
    tradeoff,
    check,
    budget,
    *,
    archive=None,
):
    """Compare finished drawings against a validated incumbent, within its budget."""
    from netlist2schematic.flow.aesthetic_flow import _clean_primary_results

    started = perf_counter()
    report = {
        "version": VERSION,
        "ranking_version": SCORE_VERSION,
        "incumbent": selected[8],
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
    available = budget.remaining(reserve=14.0)
    if available < 0.25:
        return finish("publication_reserve")
    if any(c.get("fixed") for c in selected[2]):
        return finish("fixed_component")
    model = compile_model(par, selected[2])
    if model is None:
        return finish("unsupported_incidence")
    graph = correspondence(model)
    baseline = describe_projection(model, selected[1], selected[6][1], graph)
    report["baseline"] = baseline
    report["correspondence"] = [
        dict(role=a.origin, members=[model.names[k] for k in a.members]) for a in graph.arms
    ]
    stats = {"stage": "incidence_columns"}
    report["stages"].append(stats)
    proposals = []
    deadline = started + min(4.0, available)
    try:
        stop = min(deadline, started + (1.7 if model.gates else 3.5))
        for value, pl, result, _ in search(
            par, model, selected[3], selected[4], options, stop, stats
        ):
            proposals.append(("columns", pl, result, value))
    except (RoutingFailure, RoutingValidationError) as error:
        stats["stop"] = str(error)[:200]
    stats["seconds"] = round(perf_counter() - started, 5)
    if model.gates and deadline > perf_counter():
        tick = perf_counter()
        summary = {"stage": "projections", "families": {}}
        report["stages"].append(summary)
        try:
            for name, pl, result in projections(
                par, model, selected[3], selected[4], graph, options, deadline, summary["families"]
            ):
                proposals.append((name, pl, result, None))
        except (RoutingFailure, RoutingValidationError) as error:
            summary["stop"] = str(error)[:200]
        summary["seconds"] = round(perf_counter() - tick, 5)
    if not proposals:
        return finish("no_verified_alternative")

    distinct = {}
    for family, pl, result, cost in proposals:
        before = describe_projection(model, pl, result[1], graph)
        value = priority(before) if model.gates else cost
        signature = shape(pl)
        if signature not in distinct or value < distinct[signature][0]:
            distinct[signature] = value, family, pl, result
    pool = sorted(distinct.values(), key=lambda q: q[0])
    shortlist = []
    seen = set()
    for row in pool:
        if row[1] not in seen:
            seen.add(row[1])
            shortlist.append(row)
    # Diverse stage hypotheses first, with the best raw scoring projection
    # always included. All candidates face the identical final audit.
    for row in pool:
        if len(shortlist) >= 3:
            break
        if not any(row is v for v in shortlist):
            shortlist.append(row)
    eligible = []
    for _, family, pl, result in shortlist[:3]:
        remaining = min(0.8, started + 6.0 - perf_counter(), budget.remaining(reserve=14.0))
        if remaining <= 0:
            break
        row = candidate(par, selected, pl, result)
        rows, cleanup = _clean_primary_results(
            source, cell, par, [row], [], options, policy, seconds, tradeoff, budget_limit=remaining
        )
        row = rows[0]
        after = describe_projection(model, pl, row[6][1], graph)
        verdict = choose(baseline, after)
        audit = {
            "family": family,
            "measurement": after,
            "verdict": verdict,
            "priority": round(priority(after), 3),
        }
        report["choices"].append(audit)
        if archive is not None and not archive:
            archive.append(row)
        if verdict != "improved":
            continue
        issues = protect(model, selected[1], pl, baseline["early"], after["early"])
        audit["retention"] = {"version": RETENTION, "issues": issues}
        if not issues:
            eligible.append((priority(after), audit, row, cleanup))

    for _, audit, row, cleanup in sorted(eligible, key=lambda z: z[0]):
        if budget.remaining(reserve=14.0) <= 0:
            return finish("publication_reserve")
        checked = check(row)
        audit["presentation"] = checked
        if checked["status"] != "valid":
            continue
        report.update(cleanup=cleanup, family=audit["family"])
        row[5]["composition_family"] = audit["family"]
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
            "reason": "port_projection_improvement_under_trace_guards",
        }
        return finish("adopted", row, decision)
    return finish("no_publishable_gain")

"""Bounded synthesis from connectivity. Require independent publication approval."""

from copy import deepcopy
from time import perf_counter

from netlist2schematic.layout.layout_quality import evaluate_quality
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .alternatives import projections
from .arms import correspondence
from .axis_reading import VERSION as SCORE_VERSION
from .compaction import tighten
from .rank_projection import VERSION, choose, describe_projection, priority
from .retention import VERSION as RETENTION
from .retention import protect
from .search import search, shape
from .topology import compile_model


def candidate(par, parent, pl, result):
    comps, nets, index, original = parent[2:6]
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


def connectivity(source, cell):
    """Build the same visible components as structured placement, without an SA pose."""
    from netlist2schematic.layout import structured_placement as sp

    devices = sp.parse_netlist(source, cell=cell)
    doc = sp.to_document(devices)
    comps, nets = list(doc["components"]), dict(doc["nets"])
    index = {c["id"]: i for i, c in enumerate(comps)}
    levels = sp.dl.compute_levels(devices)
    active = {
        net
        for d in devices.values()
        if sp._active(d)
        for net in (d.get("d"), d.get("s"), d.get("c"), d.get("e"))
        if net is not None
    }
    meta = dict(
        levels=levels["device_levels"],
        structs=sp._structures(devices),
        sym_pairs=[],
        attach=sp.legacy.attach_info(devices, levels["net_levels"], active),
    )
    return (None, None, comps, nets, index, meta)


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
    missing = selected is None
    unreadable = (
        selection.get("presentation_eligibility", {}).get("stop_reason")
        == "no_verified_presentation"
    )
    recovery = missing or unreadable
    reserve = 4.75 if recovery else 14.0
    report = {
        "version": VERSION,
        "ranking_version": SCORE_VERSION,
        "incumbent": None if missing else selected[8],
        "recovery": "routing" if missing else "labels" if unreadable else None,
        "stages": [],
        "choices": [],
    }

    def finish(reason, winner=selected, decision=selection):
        report.update(
            reason=reason,
            selected=winner[8] if winner else None,
            elapsed_seconds=round(perf_counter() - started, 6),
        )
        return winner, decision, report

    if check is None:
        return finish("formal_validation_required")
    available = budget.remaining(reserve=reserve)
    if available < 0.25:
        return finish("publication_reserve")
    connection = connectivity(source, cell) if missing else selected
    if any(c.get("fixed") for c in connection[2]):
        return finish("fixed_component")
    model = compile_model(par, connection[2])
    if model is None:
        return finish("unsupported_incidence")
    graph = correspondence(model)
    baseline = (
        None
        if missing
        else describe_projection(model, selected[1], selected[6][1], graph, selected[6][0])
    )
    report["baseline"] = baseline
    report["correspondence"] = [
        dict(role=a.origin, members=[model.names[k] for k in a.members]) for a in graph.arms
    ]
    stats = {"stage": "incidence_columns"}
    report["stages"].append(stats)
    proposals = []
    from .decks import broad
    from .towers import build

    wide = bool(model.gates) and broad(model, build(model, graph))
    window = 6 if wide else 4
    # Always leave enough time for a small final cleanup and formal trial.
    deadline = started + min(window, available * (0.78 if recovery else 1.0))
    try:
        stop = min(deadline, started + (0.52 if wide else 1.7 if model.gates else 3.5))
        for value, pl, result, _ in search(
            par, model, connection[3], connection[4], options, stop, stats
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
                par,
                model,
                connection[3],
                connection[4],
                graph,
                options,
                deadline,
                summary["families"],
            ):
                proposals.append((name, pl, result, None))
        except (RoutingFailure, RoutingValidationError) as error:
            summary["stop"] = str(error)[:200]
        summary["seconds"] = round(perf_counter() - tick, 5)
    if not proposals:
        return finish("no_verified_alternative")

    distinct = {}
    for family, pl, result, cost in proposals:
        before = describe_projection(model, pl, result[1], graph, result[0])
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
        if len(shortlist) >= 4:
            break
        if not any(row is v for v in shortlist):
            shortlist.append(row)
    eligible = []

    # Keep the raw projection even if a contracted option is available.
    # Both versions share the same deadline. A changed drawing has its
    # own cleanup and fingerprint, never a re-use of the parent's check.
    def assess(family, row, cleanup, contracted=False):
        after = describe_projection(model, row[1], row[6][1], graph, row[6][0])
        verdict = "first_complete_drawing" if recovery else choose(baseline, after)
        audit = {
            "family": family,
            "compacted": contracted,
            "measurement": after,
            "verdict": verdict,
            "priority": round(priority(after), 3),
        }
        report["choices"].append(audit)
        if recovery:
            eligible.append((priority(after), audit, row, cleanup))
            return
        if verdict != "improved":
            return
        issues = protect(model, selected[1], row[1], baseline["early"], after["early"])
        audit["retention"] = {"version": RETENTION, "issues": issues}
        if not issues:
            eligible.append((priority(after), audit, row, cleanup))

    cutoff = started + window + (1.0 if recovery else 2.0)
    for _, family, pl, result in shortlist[:4]:
        remaining = min(
            0.28 if recovery else 0.70,
            cutoff - perf_counter(),
            budget.remaining(reserve=reserve) - (0.52 if recovery else 0.0),
        )
        if remaining <= 0:
            break
        row = candidate(par, connection, pl, result)
        rows, cleanup = _clean_primary_results(
            source, cell, par, [row], [], options, policy, seconds, tradeoff, budget_limit=remaining
        )
        row = rows[0]
        if archive is not None and not archive:
            archive.append(row)
        assess(family, row, cleanup)
        if recovery or not model.gates:
            continue
        end = min(cutoff, perf_counter() + min(0.14, budget.remaining(reserve=reserve)))
        try:
            for trial, session in tighten(
                par, model, pl, connection[3], connection[4], row[6], options, end
            ):
                proposal = candidate(par, connection, trial, session)
                remaining = min(0.20, cutoff - perf_counter(), budget.remaining(reserve=reserve))
                if remaining <= 0:
                    break
                data = proposal[5]
                # Keep the pre-compaction record separate. Its numbers and
                # route hash describe the parent and must never be replayed
                # as evidence about the final drawing.
                data["channel_compaction"] = {
                    "version": session[2]["router"],
                    "parent_cleanup_seconds": cleanup.get("elapsed_seconds"),
                    "before": deepcopy(row[6][1]),
                    "after": deepcopy(session[1]),
                }
                revised, reviewed = _clean_primary_results(
                    source,
                    cell,
                    par,
                    [proposal],
                    [],
                    options,
                    policy,
                    seconds,
                    tradeoff,
                    budget_limit=remaining,
                )
                assessed = revised[0]
                first, last = row[6][1], assessed[6][1]
                if all(last[key] <= first[key] for key in ("wirelength", "crossings", "bends")):
                    reviewed["after_compaction"] = deepcopy(session[1])
                    assess(family, assessed, reviewed, True)
                break
        except (RoutingFailure, RoutingValidationError):
            continue

    for _, audit, row, cleanup in sorted(eligible, key=lambda z: z[0]):
        if budget.remaining(reserve=reserve) <= 0:
            return finish("publication_reserve")
        checked = check(row)
        audit["presentation"] = checked
        if checked["status"] != "valid":
            continue
        risk = checked.get("assignment")
        if audit["compacted"] and (not risk or risk["ambiguous"] or risk["far"]):
            audit["verdict"] = "badge_space"
            continue
        if risk and risk["ambiguous"]:
            audit["verdict"] = "ambiguous_label"
            continue
        report.update(cleanup=cleanup, family=audit["family"], compacted=audit["compacted"])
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
            "reason": "first_verified_presentation"
            if recovery
            else "port_projection_improvement_under_trace_guards",
        }
        return finish("adopted", row, decision)
    return finish("no_publishable_gain")

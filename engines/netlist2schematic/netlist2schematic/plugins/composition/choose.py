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
from .rank_projection import VERSION, choose, describe_projection, independent_readability, priority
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
    return (None, None, comps, nets, index, {}), devices


def _recognition(devices):
    # Only supported projections need the primary pipeline's structure data.
    from netlist2schematic.layout import structured_placement as sp

    levels = sp.dl.compute_levels(devices)
    active = {
        net
        for d in devices.values()
        if sp._active(d)
        for net in (d.get("d"), d.get("s"), d.get("c"), d.get("e"))
        if net is not None
    }
    return dict(
        levels=levels["device_levels"],
        structs=sp._structures(devices),
        sym_pairs=[],
        attach=sp.legacy.attach_info(devices, levels["net_levels"], active),
    )


class ProjectionBatch:
    """One request's routed alternatives. Only the audit escapes into JSON."""

    def __init__(self):
        self.options = []
        self.route_options = {}
        self.raw_poses = {}
        self.channel_seconds = 1.
        self.routing = None
        self.model = self.graph = None
        self.report = dict(version=VERSION, ranking_version=SCORE_VERSION,
                           incumbent=None, recovery=None, stages=[], choices=[],
                           elapsed_seconds=0.0)

    def allocate_channels(self, row, budget, reserve):
        """Only spend a board search on a pose eligible for comparison.

        Direct and comparative admissions share one allocation. A pose with
        unresolved labels cannot win. Admit it first, then build competing
        trees from its original terminals before choosing its route.
        """
        if not self.routing or self.channel_seconds <= .04:
            return
        raw = self.raw_poses.pop(id(row[1]), None)
        if raw is None:
            return
        from netlist2schematic.flow import route_family

        par, source, cell, options, policy, seconds, tradeoff = self.routing
        started = perf_counter()
        end = started + min(self.channel_seconds, budget.remaining(reserve=reserve))
        if end > started + .04:
            route_family.prepare(self.route_options, par, source, cell, raw, options,
                                 policy, seconds, tradeoff, end)
            route_family.assess(self.route_options, par, row, options, end)
            self.channel_seconds -= perf_counter() - started

    def finish(self, started, reason, winner, decision):
        self.report.update(reason=reason, selected=winner[8] if winner else None,
                           elapsed_seconds=round(self.report["elapsed_seconds"]
                                                 + perf_counter() - started, 6))
        return winner, decision, self.report

    def accept(self, option, selection, reason):
        audit, row, cleanup = option
        self.report.update(cleanup=cleanup, family=audit["family"], compacted=audit["compacted"])
        row[5]["composition_family"] = audit["family"]
        # A translation to open a real track must preserve the same local
        # groups. An excellent direct return must still clear the direct gate.
        entry = self.route_options.get(id(row[1]))
        if entry and entry.get("preferred"):
            other = entry["row"]
            projection = describe_projection(self.model, other[1], other[6][1], self.graph, other[6][0])
            faults = protect(self.model, row[1], other[1], audit["measurement"]["early"],
                             projection["early"])
            if reason == "independent_excellence":
                faults += independent_readability(projection, len(row[2]))["reasons"]
            if faults:
                entry["preferred"] = False
                entry["audit"].update(outcome="composition_guard", issues=faults)
        decision = {
            "policy": VERSION,
            "selected_candidate": "4",
            "selected_metrics": deepcopy(row[6][1]),
            "comparison_stage": "independent_readability" if not selection and not self.report["recovery"]
                                else "after_shared_route_simplification",
            "primary_selection": deepcopy(selection),
            "presentation_eligibility": {
                "selected_candidate": "4",
                "checks": [dict(candidate_id="4", **audit["presentation"])],
                "final_independent_export_required": True,
            },
            "reason": reason,
        }
        return row, decision

    def needs_presentation(self):
        # A definitive verdict is reusable. Only an untried alternative or
        # a temporary failure requires more time for an actual export.
        return any(audit.get("presentation", {}).get("status", "not_checked") == "not_checked"
                   for audit, _, _ in self.options)

    def leading_index(self):
        return min(range(len(self.options)), key=lambda i: self.options[i][0]["priority"])

    def try_direct(self, check, budget, reserve):
        """Only the best absolute proposal can bypass comparative safeguards."""
        if not self.options or self.report["reason"] != "prepared":
            return None
        started = perf_counter()
        index = self.leading_index()
        best = self.options[index]
        audit, row, _ = best
        gate = independent_readability(audit["measurement"], len(row[2]))
        gate["choice_index"] = index
        self.report["readability"] = gate
        reasons = gate["reasons"]
        if not reasons:
            # A synchronous trial may spend five seconds on supply rails
            # above the three-second export floor. On a very short run,
            # compare after the primary attempts instead of starting it now.
            if budget.remaining(reserve=max(8., reserve)) <= 0:
                reasons.append("publication_reserve")
            else:
                if not _presentable(audit, row, check, direct=True):
                    reasons.append("presentation")
                else:
                    self.allocate_channels(row, budget, max(8., reserve))
        gate["direct"] = not reasons
        if reasons:
            self.finish(started, "needs_comparison", None, {})
            return None
        audit["verdict"] = "excellent"
        return self.finish(started, "adopted", *self.accept(best, {}, "independent_excellence"))


def _presentable(audit, row, check, *, direct=False):
    checked = audit.get("presentation")
    if checked is None or checked["status"] == "not_checked":
        if checked is not None:
            audit["initial_presentation"] = checked
        audit["presentation"] = checked = check(row)
    if checked["status"] != "valid":
        return False
    risk = checked.get("assignment")
    if direct and (not risk or risk["names"] != len(row[2]) or risk["far"]):
        return False
    if audit["compacted"] and (not risk or risk["ambiguous"] or risk["far"]):
        audit["verdict"] = "badge_space"
        return False
    if risk and risk["ambiguous"]:
        audit["verdict"] = "ambiguous_label"
        return False
    return True


def prepare(par, source, cell, options, policy, seconds, tradeoff, check, budget,
            *, parent=None, reserve=14.0, recovery=False):
    """Compile and route once. A deferred comparison keeps the actual cleaned rows."""
    started = perf_counter()
    batch = ProjectionBatch()
    try:
        reason = _populate(batch, par, source, cell, options, policy, seconds, tradeoff,
                           check, budget, parent, reserve, recovery, started)
    except (RoutingFailure, RoutingValidationError) as error:
        if error.diagnostics.get("reason") == "power_connections":
            raise
        batch.report["error"] = str(error)[:200]
        reason = "search_failed"
    batch.finish(started, reason, None, {})
    return batch


def _populate(batch, par, source, cell, options, policy, seconds, tradeoff,
              check, budget, parent, reserve, recovery, started):
    from netlist2schematic.flow import route_family
    from netlist2schematic.flow.aesthetic_flow import _clean_primary_results

    report = batch.report
    if check is None:
        return "formal_validation_required"
    available = budget.remaining(reserve=reserve)
    if available < 0.25:
        return "publication_reserve"
    if parent is None:
        connection, devices = connectivity(source, cell)
    else:
        connection = parent
    if any(c.get("fixed") for c in connection[2]):
        return "fixed_component"
    model = compile_model(par, connection[2])
    if model is None:
        return "unsupported_incidence"
    if parent is None:
        connection[5].update(_recognition(devices))
    graph = correspondence(model)
    batch.model, batch.graph = model, graph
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
        if error.diagnostics.get("reason") == "power_connections":
            raise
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
            if error.diagnostics.get("reason") == "power_connections":
                raise
            summary["stop"] = str(error)[:200]
        summary["seconds"] = round(perf_counter() - tick, 5)
    if not proposals:
        return "no_verified_alternative"

    distinct = {}
    for family, pl, result, cost in proposals:
        if result[2].get("valid") is not True:
            continue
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

    def assess(family, row, cleanup, raw, contracted=False):
        if row[6][2].get("valid") is not True:
            return
        after = describe_projection(model, row[1], row[6][1], graph, row[6][0])
        audit = {"family": family, "compacted": contracted, "measurement": after,
                 "verdict": "not_compared", "priority": round(priority(after), 3)}
        report["choices"].append(audit)
        batch.options.append((audit, row, cleanup))
        batch.raw_poses[id(row[1])] = raw

    cutoff = started + window + (1.0 if recovery else 2.0)
    for _, family, pl, result in shortlist[:4]:
        remaining = min(
            0.28 if recovery else 0.70,
            cutoff - perf_counter(),
            budget.remaining(reserve=reserve) - (0.52 if recovery else 0.0),
        )
        if remaining <= 0:
            if budget.remaining(reserve=4.75) <= 0:
                break
            # The cleanup window is shared. Its exhaustion must not drop
            # a completed topology: every earlier projection might split a
            # local branch when the reference becomes available. Keep the
            # same shortlist, without another solve, compaction or cleanup.
            # Only the leading route may use the recovery reserve.
            if batch.options:
                if recovery or not route_family.enabled() or budget.remaining(reserve=reserve) <= 0:
                    break
                report["unpolished_shortlist"] = report.get("unpolished_shortlist", 0) + 1
            remaining = 0.
        raw = candidate(par, connection, pl, result)
        rows, cleanup = _clean_primary_results(
            source, cell, par, [raw], [], options, policy, seconds, tradeoff, budget_limit=remaining
        )
        row = rows[0]
        assess(family, row, cleanup, raw)
        if remaining == 0 or recovery or not model.gates:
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
                    assess(family, assessed, reviewed, proposal, True)
                break
        except (RoutingFailure, RoutingValidationError) as error:
            if error.diagnostics.get("reason") == "power_connections":
                raise
            continue

    if not recovery and route_family.enabled() and getattr(check, "for_corridor", None):
        batch.routing = par, source, cell, options, policy, seconds, tradeoff
    return "prepared" if batch.options else "no_verified_alternative"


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
    prepared=None,
):
    """Compare the same cleaned alternatives with the winning primary drawing."""
    missing = selected is None
    unreadable = (selection.get("presentation_eligibility", {}).get("stop_reason")
                  == "no_verified_presentation")
    recovery = missing or unreadable
    # A prepared drawing has already paid for search and cleanup. Admit
    # last-resort trials down to the checker's 3 s floor. When a primary
    # has passed its trial, keep an extra second for final synchronous I/O.
    # This is an admission safeguard, not a hard timeout on the exporter.
    verified = selection.get("presentation_eligibility", {}).get("stop_reason") == "valid"
    reserve = 4.75 if recovery else 5.0
    if prepared is not None:
        reserve = 4.0 if verified and not missing else 3.0
    if prepared is None:
        prepared = prepare(par, source, cell, options, policy, seconds, tradeoff, check, budget,
                           parent=selected, reserve=4.75 if recovery else 14.0, recovery=recovery)
    started = perf_counter()
    report = prepared.report
    report.update(incumbent=None if missing else selected[8],
                  recovery="routing" if missing else "labels" if unreadable else None)
    if not prepared.options:
        return prepared.finish(started, report["reason"], selected, selection)
    if archive is not None:
        archive.append(prepared.options[0][1])
    model = prepared.model
    if not missing and ([c["id"] for c in selected[2]] != model.names
                        or [c["nodes"] for c in selected[2]] != model.nodes):
        raise ValueError("Candidate components changed during port comparison")
    baseline = (None if missing else describe_projection(
        model, selected[1], selected[6][1], prepared.graph, selected[6][0]))
    report["baseline"] = baseline
    eligible = []
    for option in prepared.options:
        audit, row, _ = option
        after = audit["measurement"]
        audit["verdict"] = "first_complete_drawing" if recovery else choose(baseline, after)
        if not recovery:
            if audit["verdict"] != "improved":
                continue
            issues = protect(model, selected[1], row[1], baseline["early"], after["early"])
            audit["retention"] = {"version": RETENTION, "issues": issues}
            if issues:
                continue
        eligible.append(option)

    skipped_check = False
    for option in sorted(eligible, key=lambda item: item[0]["priority"]):
        audit, row, _ = option
        # The cutoff applies to new I/O. A later option can already have a
        # definitive result from the first pass, at no extra export cost.
        if (audit.get("presentation", {}).get("status", "not_checked") == "not_checked"
                and budget.remaining(reserve=reserve) <= 0):
            skipped_check = True
            continue
        if not _presentable(audit, row, check):
            continue
        if not recovery:
            prepared.allocate_channels(row, budget, max(10., reserve))
        reason = ("first_verified_presentation" if recovery
                  else "port_projection_improvement_under_trace_guards")
        return prepared.finish(started, "adopted", *prepared.accept(option, selection, reason))
    reason = "publication_reserve" if skipped_check else "no_publishable_gain"
    return prepared.finish(started, reason, selected, selection)

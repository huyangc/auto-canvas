"""Single request, merit order, verification ledger and publication slot."""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from time import perf_counter

from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import final_route

from .delivery import SLOT, VERSION, context, package, polish, verify
from .frames import open_channels
from .geometry import pressure, relax
from .plan import Circuit
from .search import FAILURES, Frontier


@dataclass(frozen=True)
class Limits:
    normal: float
    repair: float
    rescue: float
    spacing: float
    scale: float
    reserve: float


def _error(exc):
    if exc.diagnostics.get("reason") == "power_connections":
        raise exc
    return dict(reason=exc.diagnostics.get("reason", "not_verified"), message=str(exc)[:180])


class Search:
    """Own all mutable search state. No access to previously generated drawings."""

    def __init__(self, circuit, budget, limits, check, presentation, cleanup):
        self.c = circuit
        self.budget = budget
        self.limits = limits
        self.check = check
        self.present = presentation
        self.cleanup = cleanup
        self.frontier = Frontier(circuit)
        self.history = []
        self.report = dict(version=VERSION, search=self.frontier.stats, attempts=self.history)
        self.witnesses = []
        self.normal_end = perf_counter() + budget.allocate(
            "unified_generation", limits.normal, reserve=limits.reserve)

    def remaining(self):
        return max(0., self.normal_end - perf_counter())

    def finish(self, state, routed, stamp):
        self.check()
        row = package(self.c, state, routed)
        stamp.update(router=routed[2]["router"], metrics=routed[1])
        completed = polish(self.c, row, self.present, self.budget, self.limits.reserve,
                           *self.cleanup, stamp)
        stamp["outcome"] = "eligible" if completed else "presentation_failed"
        return completed

    def confirm(self):
        for draft in self.frontier.shortlist:
            if not self.remaining():
                break
            stamp = dict(step="verify_sketch", geometry=draft.pose.family, score=draft.score)
            self.history.append(stamp)
            try:
                routed = verify(self.c, draft, self.normal_end)
            except FAILURES as exc:
                stamp.update(outcome="rejected", **_error(exc))
                continue
            finished = self.finish(context(self.c, draft.pose), routed, stamp)
            if finished:
                return finished
        return None

    def detail(self, pose, deadline):
        """Resolve a failed guide on its original frame with full obstacle state."""
        c = self.c
        state = context(c, pose)
        stamp = dict(step="detailed_route", geometry=pose.family)
        self.history.append(stamp)
        self.check()
        started = perf_counter()
        try:
            routed = final_route(c.par, c.nets, pose.placement, c.index, c.options, deadline)
        except FAILURES as exc:
            stamp.update(outcome="rejected", **_error(exc))
            self.witnesses.append((state, getattr(exc, "_rescue_context", None)))
            return None
        finally:
            stamp["seconds"] = round(perf_counter() - started, 6)
        return self.finish(state, routed, stamp)

    def rescue(self):
        from netlist2schematic.flow.run_flow import _try_local_rescue
        from netlist2schematic.recovery.primary_recovery import _spacing_allowed
        from netlist2schematic.recovery.spacing_retry import retry_spacing

        limits = self.limits
        # The most advanced checkpoint is bound to exactly one pose.
        ordered = sorted(self.witnesses,
                         key=lambda x: -len((x[1] or {}).get("completed", {})))
        if not ordered:
            return None
        state, checkpoint = ordered[0]
        if checkpoint and limits.rescue:
            seconds = self.budget.allocate("interface_rescue", limits.rescue, reserve=limits.reserve)
            if seconds > 0:
                stamp = dict(step="interface_rescue", stages=[])
                self.history.append(stamp)
                result = _try_local_rescue(
                    state, checkpoint, self.c.options, "auto", seconds, stamp["stages"],
                    deadline=perf_counter() + seconds, allow_module_channels=True)
                if result:
                    value = self.finish(result[:5], result[5], stamp)
                    if value:
                        return value
        if limits.spacing and _spacing_allowed(state, self.c.options, limits.scale):
            seconds = self.budget.allocate("open_channels", limits.spacing, reserve=limits.reserve)
            if seconds > 0:
                stamp = dict(step="open_channels", scale=limits.scale)
                self.history.append(stamp)
                try:
                    result = retry_spacing(state, routing_options=self.c.options, scale=limits.scale,
                                           seconds=seconds, deadline=perf_counter() + seconds)
                except FAILURES as exc:
                    stamp.update(outcome="rejected", **_error(exc))
                else:
                    return self.finish(result[:5], result[5], stamp)
        return None

    def solve(self, seed, iterations, layout_budget, preflight):
        frontier = self.frontier
        if self.remaining() <= 0:
            return None
        # A finite share of a short request always remains for ambiguous ports.
        frontier.explore(perf_counter() + .47 * self.remaining())
        reasons = pressure(frontier)
        self.report["relax_for"] = reasons
        wide = open_channels(self.c)
        steps = iterations // 3
        spent = 0
        relaxed = None
        if reasons and self.remaining() > .05:
            left = min(10. if frontier.shortlist else 23., self.remaining() * .46)
            relaxed = relax(frontier, perf_counter() + left,
                            seed=seed, steps=steps,
                            layout_budget=layout_budget, preflight=preflight, wide=wide)
            spent = steps
        frontier.stats["ranked"] = [
            dict(geometry=item.pose.family, metrics=item.metrics, cost=item.score,
                 branch_error=item.detail.get("penalty"), outside=item.detail.get("over"))
            for item in frontier.shortlist]
        chosen = self.confirm()
        if chosen:
            return chosen

        # No saved answer exists here. A legal static layout can still be
        # routable off the sparse board. Reopen its channels with A* only now.
        poses = ([relaxed] if relaxed else []) + frontier.unrouted
        visited = set()
        for pose in poses:
            if self.remaining() <= .05 or len(visited) == 2:
                break
            if id(pose) in visited:
                continue
            visited.add(id(pose))
            chosen = self.detail(pose, perf_counter() + .47 * self.remaining())
            if chosen:
                return chosen
        if self.limits.repair > 0:
            seconds = self.budget.allocate("frame_repair", self.limits.repair,
                                           reserve=self.limits.reserve)
            if seconds > .1:
                deadline = perf_counter() + seconds
                repaired = relax(frontier, perf_counter() + .48 * seconds, wide=not wide,
                                 seed=seed,
                                 steps=min(steps, iterations - spent),
                                 layout_budget=layout_budget, preflight=preflight)
                if repaired and perf_counter() < deadline:
                    self.normal_end = deadline
                    frontier.shortlist = [x for x in frontier.shortlist if x.pose is repaired]
                    chosen = self.confirm() or self.detail(repaired, deadline)
                    if chosen:
                        return chosen
        return self.rescue()


def synthesize(source, par, *, cell, options, iterations, seed, budget, limits, check_source,
               stages, presentation, cleanup, preflight, layout_budget=None,
               on_checkpoint=None, archive=None):
    started = perf_counter()
    check_source()
    if archive:
        archive.begin(SLOT)
    c = Circuit.read(par, source, cell, options or RoutingOptions())
    session = Search(c, budget, limits, check_source, presentation, cleanup)
    answer = session.solve(seed, iterations, layout_budget, preflight)
    check_source()
    elapsed = round(perf_counter() - started, 6)
    record = dict(candidate_id=SLOT, elapsed_seconds=elapsed, stages=session.history)
    pipeline = dict(version=VERSION, candidate_order=[SLOT], primary_candidates=[SLOT],
                    automatic_bus=False, reference_fallback_only=False,
                    reference_fallback_used=False, candidates=[record], elapsed_seconds=elapsed,
                    synthesis=session.report)
    if answer is None:
        record["status"] = "failed"
        pipeline.update(selected_candidate=None, selected_stage=None, stop_reason="no_verified_plan")
        if archive:
            archive.complete([], pipeline)
        raise RoutingFailure("No complete verified drawing within the synthesis budget",
                             dict(reason="candidate_pipelines_failed", automatic_bus=False,
                                  candidate_pipeline=pipeline, stages=stages))
    selected, cleanup_report = answer
    _, pl, comps, nets, index, data, routed, quality, _ = selected
    stage = data["routing_stage"]
    selection = dict(policy=VERSION, selected_candidate=SLOT, selected_metrics=deepcopy(routed[1]),
                     geometry=data["composition_family"], reason="lowest_verified_cost")
    record.update(status="valid", routing_stage=stage, metrics=deepcopy(routed[1]),
                  score=quality["score"], selected=True)
    pipeline.update(selected_candidate=SLOT, selected_stage=stage, stop_reason="verified_plan",
                    selection=selection, composition=dict(version=VERSION, selected=SLOT,
                                                          family=data["composition_family"]))
    data["candidate_pipeline"] = pipeline
    data["quality"].update(selected_candidate=SLOT, candidate_order=[SLOT], candidate_policy=VERSION,
                           reference_fallback_used=False, candidates=[record],
                           selection_policy=VERSION, routing_selection=selection,
                           candidate_cleanup=cleanup_report, score_usage="diagnostics")
    stages.append(dict(stage=stage, status="valid", elapsed_seconds=elapsed))
    if archive:
        archive.complete([selected], pipeline)
    notify = getattr(on_checkpoint, "selected", None)
    if notify:
        notify(SLOT)
    return pl, comps, nets, index, data, routed

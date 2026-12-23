"""Single request, merit order, verification ledger and publication slot."""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from time import perf_counter

from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import final_route

from .channels import allocate
from .delivery import CleanupBudget, SLOT, VERSION, context, package, polish, verify
from .frames import open_channels
from .geometry import pressure, relax
from .plan import Circuit
from .pockets import reserve
from .search import FAILURES, Frontier, assessment


# Once a connected sketch exists, all optional searches share the same
# earlier cutoff. Leave the last quarter second for original-pin validation.
VERIFY_MARGIN = .25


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

    def __init__(self, circuit, budget, limits, check, presentation, cleanup, on_checkpoint=None):
        self.c = circuit
        self.budget = budget
        self.limits = limits
        self.check = check
        self.present = presentation
        self.cleanup = cleanup
        self.cleaner = CleanupBudget()
        self.on_checkpoint = on_checkpoint
        reserve_finish = getattr(on_checkpoint, "reserve_finish", None)
        if reserve_finish:
            # A failed attempt may consume the normal allocation. Leave room
            # for the bridge to validate a draft before export, without
            # extending the diagram deadline or spending the export margin.
            reserve_finish(budget.remaining(min(5., limits.reserve)))
        self.frontier = Frontier(circuit)
        self.history = []
        self.report = dict(version=VERSION, search=self.frontier.stats, attempts=self.history)
        self.witnesses = []
        self.complete_frame = None
        self.normal_end = perf_counter() + budget.allocate(
            "unified_generation", limits.normal, reserve=limits.reserve)

    def remaining(self):
        return max(0., self.normal_end - perf_counter())

    def finish(self, state, routed, stamp):
        self.check()
        row = package(self.c, state, routed)
        stamp.update(router=routed[2]["router"], metrics=routed[1])
        blocked = {}
        completed = polish(self.c, row, self.present, self.budget, self.limits.reserve,
                           *self.cleanup, stamp, blocked, cleaner=self.cleaner)
        if not completed and blocked:
            note = stamp["name_channels"] = {}
            deadline = perf_counter() + min(2., self.budget.remaining(self.limits.reserve))
            for wires in reserve(self.c, row, blocked, deadline, note):
                self.check()
                adjusted = package(self.c, state, wires)
                if self.present(adjusted)["status"] != "valid":
                    continue
                completed = polish(self.c, adjusted, self.present, self.budget,
                                   self.limits.reserve, *self.cleanup, stamp, cleaner=self.cleaner)
                if completed:
                    stamp.update(router=wires[2]["router"], metrics=wires[1])
                    break
        stamp["outcome"] = "eligible" if completed else "presentation_failed"
        if not completed and self.complete_frame is None:
            # A complete electrical witness is preferable to a partial tree
            # when a name cannot fit near its owner. Keep its exact frame.
            self.complete_frame = state
        return completed

    def refine(self, draft, deadline):
        """Bound extra exploration across the whole request, not per pose."""
        log = self.frontier.stats
        spent = sum(x["seconds"] for x in log.get("track_allocation", ()))
        share = min(.88, max(0., 1.3 - spent))
        if share < .04:
            return draft
        alt = allocate(self.c, draft, min(deadline, perf_counter() + share), log)
        if alt is not draft and draft.pose.family == "branch_frame" and self.c.cell:
            from .entry_tracks import formal_names, occupied_ports

            names = formal_names(self.c)
            old = occupied_ports(self.c, draft.pose.placement, draft.paths, names)
            if occupied_ports(self.c, alt.pose.placement, alt.paths, names) - old:
                return draft
        return alt

    def confirm(self):
        drafts = self.frontier.shortlist
        refined = set()
        while drafts and self.remaining():
            draft = drafts.pop(0)
            improved = draft
            if id(draft.pose) not in refined and self.remaining() > VERIFY_MARGIN:
                improved = self.refine(draft, self.normal_end - VERIFY_MARGIN)
            refined.add(id(draft.pose))
            if improved is not draft:
                # Failed checks must retain access to the same, untouched plan.
                drafts.insert(0, draft)
                draft = improved
            if not self.remaining():
                break
            stamp = dict(step="verify_sketch", geometry=draft.pose.family, score=draft.score)
            self.history.append(stamp)
            try:
                routed = verify(self.c, draft, self.normal_end)
            except FAILURES as exc:
                stamp.update(outcome="rejected", **_error(exc))
                if len(self.frontier.unrouted) < 3:
                    self.frontier.unrouted.append(draft.pose)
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
            checkpoint = getattr(exc, "_rescue_context", None)
            self.witnesses.append((state, checkpoint))
            slot = pose.draft_slot
            if (slot is not None and callable(self.on_checkpoint)
                    and self.budget.remaining(min(5., self.limits.reserve)) > 0):
                self.check()
                # Isolate the bridge from the state used for in-process rescue.
                # The bridge separately checks all devices and completed nets.
                row = deepcopy(dict(candidate_id=slot, context=state, checkpoint=checkpoint,
                                    options=c.options))
                row["context"][4]["candidate_id"] = slot
                self.on_checkpoint(slot, rows=[row])
            return None
        finally:
            stamp["seconds"] = round(perf_counter() - started, 6)
        if perf_counter() + .09 < deadline:
            try:
                guide = assessment(c, pose, *routed[:2], deadline)
                better = self.refine(guide, deadline)
                if better is not guide:
                    improved = verify(c, better, deadline)
                    placed = self.finish(state, improved, stamp)
                    if placed:
                        return placed
            except FAILURES as exc:
                stamp["track_stop"] = _error(exc)
        return self.finish(state, routed, stamp)

    def _open(self, state):
        from netlist2schematic.recovery.primary_recovery import _spacing_allowed
        from netlist2schematic.recovery.spacing_retry import retry_spacing

        limits = self.limits
        if not limits.spacing or not _spacing_allowed(state, self.c.options, limits.scale):
            return None
        seconds = self.budget.allocate("open_channels", limits.spacing, reserve=limits.reserve)
        if seconds <= 0:
            return None
        stamp = dict(step="open_channels", scale=limits.scale,
                     complete_frame=state is self.complete_frame)
        self.history.append(stamp)
        try:
            result = retry_spacing(state, routing_options=self.c.options, scale=limits.scale,
                                   seconds=seconds, deadline=perf_counter() + seconds)
        except FAILURES as exc:
            stamp.update(outcome="rejected", **_error(exc))
            return None
        return self.finish(result[:5], result[5], stamp)

    def rescue(self):
        from netlist2schematic.flow.run_flow import _try_local_rescue

        # Reopen a fully connected drawing first when a label could not fit.
        # Its pose may be unrelated to the best incomplete electrical tree.
        self.check()
        opened = self.complete_frame is not None
        if opened:
            ready = self._open(self.complete_frame)
            if ready:
                return ready
        if not self.witnesses:
            return None
        state, checkpoint = max(self.witnesses,
                                key=lambda x: len((x[1] or {}).get("completed", {})))
        limits = self.limits
        if checkpoint and limits.rescue:
            self.check()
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
                else:
                    stamp["outcome"] = "rejected"
        return None if opened else self._open(self.complete_frame or state)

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
        widened = None
        if reasons and self.remaining() > .05:
            left = min(10. if frontier.shortlist else 23., self.remaining() * .46)
            relaxed = relax(frontier, perf_counter() + left,
                            seed=seed, steps=steps,
                            layout_budget=layout_budget, preflight=preflight, wide=wide)
            spent = steps
        # Congested compact frames can trap long transverse trees. Try
        # opening their channels before spending the detailed routing budget.
        if (not wide and relaxed and frontier.shortlist and self.remaining() > 2.
                and self.limits.repair > 0):
            lead = frontier.shortlist[0]
            bends = lead.metrics["bends"]
            if ((lead.detail.get("over", 0) > 18 * self.c.options.cross_clearance
                 and bends >= len(self.c.comps))
                    or lead.metrics["crossings"] > max(2, len(self.c.comps) * .33)):
                widened = relax(frontier, perf_counter() + min(10., self.remaining() * .35),
                                seed=seed, steps=steps, layout_budget=layout_budget,
                                preflight=preflight, wide=True)
                spent += steps
        from .contact_columns import propose
        from . import terminal_bank

        # Settle the block order first. A local proposal must compete
        # against the actual incumbent, not a displaced raw sketch.
        optional_end = self.normal_end - VERIFY_MARGIN
        frontier.prioritize_blocks(optional_end)
        # Contact columns can also produce the first connected sketch.
        # In that case there is no incumbent to reserve time for yet.
        propose(frontier, optional_end if frontier.shortlist else self.normal_end)
        terminal_bank.propose(frontier, optional_end)
        frontier.stats["ranked"] = [
            dict(geometry=item.pose.family, metrics=item.metrics, cost=item.score,
                 branch_error=item.detail.get("penalty"), outside=item.detail.get("over"))
            for item in frontier.shortlist]
        chosen = self.confirm()
        if chosen:
            return chosen

        # No saved answer exists here. A legal static layout can still be
        # routable off the sparse board. Reopen its channels with A* only now.
        # Projection failures can fill the bounded frontier before either
        # primary frame is built. Both frames remain eligible for detail.
        poses = [p for p in (relaxed, widened) if p is not None] + frontier.unrouted
        distinct = list({id(pose): pose for pose in poses}.values())[:2]
        for index, pose in enumerate(distinct):
            if self.remaining() <= .05:
                break
            deadline = self.normal_end
            if index + 1 < len(distinct):
                deadline = perf_counter() + .47 * self.remaining()
            chosen = self.detail(pose, deadline)
            if chosen:
                return chosen
        tried = frontier.stats.get("relaxations", ())
        repair_pitch = "compact" if wide else "open"
        # Avoid repeating the same completed frame under another name. A
        # rejected attachment can still release its hard packing constraint.
        changed = (not any(r.get("pitch") == repair_pitch and "geometry" in r for r in tried)
                   or any(r.get("insertion") for r in tried))
        if self.limits.repair > 0 and changed:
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
    session = Search(c, budget, limits, check_source, presentation, cleanup, on_checkpoint)
    answer = session.solve(seed, iterations, layout_budget, preflight)
    check_source()
    elapsed = round(perf_counter() - started, 6)
    record = dict(candidate_id=SLOT, elapsed_seconds=elapsed, stages=session.history)
    session.report["elapsed_seconds"] = elapsed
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
                     geometry=data["composition_family"], reason="first_verified_in_plan_order")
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

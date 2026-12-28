"""One publication boundary. A cost, beam entry or progress event cannot pass it."""
from __future__ import annotations

from copy import deepcopy
from time import perf_counter

from netlist2schematic.flow import route_family
from netlist2schematic.flow.aesthetic_flow import _clean_primary_results
from netlist2schematic.layout.layout_quality import evaluate_quality
from netlist2schematic.plugins.composition.compaction import tighten
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from .search import FAILURES

# The existing editor wire protocol accepts only IDs 1..4. Slot 4 denotes
# a composed drawing, requires composition.selected and cannot be a draft.
# No search decision is made from this value.
SLOT = "4"
VERSION = "unified-port-plan-v1"


def verify(c, draft, deadline):
    """Accept actual wires only after independent, original-pin validation."""
    started = perf_counter()
    paths, metrics, validation = validate_final_routes(
        c.par, c.nets, draft.pose.placement, c.index, draft.paths, c.options, deadline)
    validation.update(router="column-tracks-v1", routing_seconds=round(perf_counter() - started, 6))
    return paths, metrics, validation


def context(c, pose):
    pl = pose.placement
    data = deepcopy(pose.metadata or c.facts())
    data.update(layout_grid=dict(column_x=list(pl.column_x), row_y=list(pl.row_y)),
                layout_style="structured", candidate_id=SLOT, composition_family=pose.family)
    data.setdefault("source_note", VERSION)
    data.setdefault("annealing", {"used": False})
    data.setdefault("passive_layout_policy", "port-sections")
    data.setdefault("passive_layout", dict(version=VERSION, policy=data["passive_layout_policy"]))
    return pl, c.comps, c.nets, c.index, data


def package(c, state, routed):
    """Freeze the complete state associated with exactly this validated route."""
    pl, comps, nets, index, data = state
    if routed[2].get("valid") is not True:
        raise RoutingValidationError("Unverified signal plan", {"reason": "unverified"})
    data = deepcopy(data)
    data.setdefault("routing_stage", "normal")
    data.update(layout_grid=dict(column_x=list(pl.column_x), row_y=list(pl.row_y)))
    routes, metrics, _ = routed
    quality = evaluate_quality(c.par, pl, comps, nets, index, routes, metrics, c.structures)
    data["quality"] = dict(score=quality["score"], details=quality)
    rank = quality["score"], metrics["crossings"], metrics["wirelength"], SLOT
    return rank, pl, comps, nets, index, data, routed, quality, SLOT


class CleanupBudget:
    """Debit only simplification work, across every trial in one request."""

    def __init__(self):
        self.left = None

    def __call__(self, source, cell, par, rows, records, options, policy, seconds, tradeoff,
                 *, budget_limit):
        if self.left is None:
            if policy == "off":
                self.left = 0.
            elif seconds == "auto":
                from netlist2schematic.postprocess.simplify_budget import estimate_simplify_budget
                self.left = max(estimate_simplify_budget(
                    row[1], row[2], row[3], row[4], row[6][0])["selected_seconds"] for row in rows)
            else:
                self.left = seconds
        started = perf_counter()
        try:
            # Keep requested_seconds intact for the export replay check.
            return _clean_primary_results(
                source, cell, par, rows, records, options, policy, seconds, tradeoff,
                budget_limit=min(self.left, budget_limit))
        finally:
            self.left = max(0., self.left - (perf_counter() - started))


def polish(c, row, check, budget, reserve, policy, seconds, tradeoff, log, blocked=None,
           *, cleaner):
    """Finish one pose. A failed optional change never invalidates its parent."""
    start = perf_counter()
    families = {}
    bounded = getattr(check, "for_corridor", None)
    if bounded and route_family.enabled():
        route_family.prepare(families, c.par, c.source, c.cell, row, c.options, policy,
                             seconds, tradeoff, start + min(1., budget.remaining(reserve)),
                             cleaner=cleaner)
    cleaned, cleanup = cleaner(
        c.source, c.cell, c.par, [row], [], c.options, policy, seconds, tradeoff,
        budget_limit=budget.remaining(reserve=min(5., reserve)))
    base = cleaned[0]
    if families:
        route_family.assess(families, c.par, base, c.options,
                            perf_counter() + min(.14, budget.remaining(reserve)))
        base, cleanup = route_family.pick(families, base, {}, [], log, cleanup, budget, bounded)

    # Slack compaction moves a trunk with all its attached pins. Never use
    # it on a rigid module or when it would invalidate a frame's diagnostics.
    choices = []
    if (c.incidence and not row[5].get("passive_skeleton")
            and base[1] is row[1] and budget.remaining(reserve) > .04):
        deadline = perf_counter() + min(.19, budget.remaining(reserve))
        try:
            for pl, session in tighten(c.par, c.incidence, base[1], c.nets, c.index, base[6],
                                       c.options, deadline):
                data = deepcopy(base[5])
                for key in ("_candidate_cleanup", "route_simplification"):
                    data.pop(key, None)
                data["channel_compaction"] = dict(version=session[2]["router"],
                                                  before=base[6][1], after=session[1])
                revised = package(c, (pl, *base[2:5], data), session)
                trial, extra = cleaner(
                    c.source, c.cell, c.par, [revised], [], c.options, policy, seconds, tradeoff,
                    budget_limit=min(.23, budget.remaining(reserve)))
                choices.append((trial[0], extra))
                break
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            log["compaction_stop"] = exc.diagnostics.get("reason", "no_safe_change")
    choices.append((base, cleanup))
    if base is not row and base[6][0] != row[6][0]:
        choices.append((row, None))
    from .entry_tracks import formal_names, occupied_ports

    names = formal_names(c) if row[5].get("composition_family") == "branch_frame" else ()
    clear = occupied_ports(c, row[1], row[6][0], names)
    for finished, summary in choices:
        if names and occupied_ports(c, finished[1], finished[6][0], names) - clear:
            log["keep_formal_exits"] = True
            continue
        # Return feedback for the unchanged original only. Cleaner and
        # compaction trials may have occupied completely different sites.
        if (finished[1] is row[1] and finished[6][0] == row[6][0]
                and blocked is not None and check
                and getattr(check, "with_conflicts", None)):
            outcome = check.with_conflicts(finished, blocked)
        else:
            outcome = check(finished) if check else dict(status="not_checked", reason="disabled")
        log.setdefault("presentation", []).append(outcome)
        if outcome["status"] == "failed":
            continue
        risk = outcome.get("assignment") or {}
        if finished is not base and summary and (risk.get("far") or risk.get("ambiguous")):
            continue
        # The compacted frame can fail presentation. Give the actual
        # publishable geometry its interface check, exactly once.
        revised = _reserve_entry(c, finished, check, budget, reserve, log)
        if revised is not None and not (names and
                occupied_ports(c, revised[1], revised[6][0], names) - clear):
            finished, summary = revised, None
        if policy != "off" and seconds != 0:
            contact = _land_contacts(c, finished, check, budget, reserve, log)
            if contact is not None and not (names and
                    occupied_ports(c, contact[1], contact[6][0], names) - clear):
                finished, summary = contact, None
            gathered = _gather_branches(c, finished, check, budget, reserve, log)
            if gathered is not None:
                finished, summary = gathered, None
            grown = _rebuild_trunks(c, finished, check, budget, reserve, log)
            if grown is not None:
                finished, summary = grown, None
            # Resolve the hosts first. In-line spacing needs the final forks.
            linked = _space_passives(c, finished, check, budget, reserve, log, span=True)
            if linked is not None:
                finished, summary = linked, None
            seated = _space_passives(c, finished, check, budget, reserve, log)
            if seated is not None:
                finished, summary = seated, None
            connected = _exchange(c, finished, check, budget, reserve, log)
            if connected is not None:
                finished, summary = connected, None
            aligned = _level_contacts(c, finished, check, budget, reserve, log)
            if aligned is not None:
                finished, summary = aligned, None
        if summary is None and policy != "off":
            # Preserve the validated final channels. A second cleanup might
            # erase an interface slot or repeat a rejected shortcut.
            finished[5]["_candidate_cleanup"] = dict(
                requested_seconds=seconds, policy=policy, allocated_seconds=0.,
                allocated_candidates=0)
            summary = dict(policy=policy, stop_reason="retain_verified_wires")
        log["polish_seconds"] = round(perf_counter() - start, 5)
        return finished, summary
    return None


def _exchange(c, current, check, budget, reserve, log):
    """Find an access side and join retained branches at a cheaper pair of taps."""
    if ("supply_corridor" in current[5] or budget.remaining(reserve) <= .06
            or not c.options or not current[6][1]["bends"]):
        return None
    from . import control_contacts, tree_exchange
    from .entry_tracks import formal_names, occupied_ports

    start = perf_counter()
    end = start + min(.48, budget.remaining(reserve))
    pl, session = current[1], current[6]
    controls, nets = [], []
    if not current[5].get("passive_skeleton"):
        try:
            for alternative in control_contacts.refine(c, pl, session, min(end, start+.22)):
                pl, session, controls = alternative
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            log["contact_search_stop"] = exc.diagnostics.get("reason", "deadline")
    try:
        for n, session in tree_exchange.refine(c, pl, session, end):
            nets.append(n)
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log["link_search_stop"] = exc.diagnostics.get("reason", "deadline")
    if not (controls or nets) or budget.remaining(reserve) <= .03:
        return None
    before, after = current[6][1], session[1]
    if after["wirelength"] > before["wirelength"] + min(36, .025*before["wirelength"]):
        return None
    names = formal_names(c)
    if names and (occupied_ports(c, pl, session[0], names)
                  - occupied_ports(c, current[1], current[6][0], names)):
        return None
    data = deepcopy(current[5])
    data.pop("_candidate_cleanup", None)
    data["branch_access"] = dict(
        version="retained-trees-v1", controls=controls, nets=nets,
        before=before, after=after, prior=data.pop("route_simplification", None))
    result = package(c, (pl, *current[2:5], data), session)
    if check and not _can_publish(current, result, check, True, log, "exchange_stop"):
        return None
    return result


def _level_contacts(c, current, check, budget, reserve, log):
    """Move an orthogonal contact only with its entire set of constraints."""
    if (current[5].get("passive_skeleton") or "supply_corridor" in current[5]
            or budget.remaining(reserve) <= .06):
        return None
    from .contact_alignment import refine
    return _relocate(c, current, check, budget, reserve, log, refine, "contact_alignment",
                     "joint-displacement-v1", "alignment_stop", .26, True)


def _space_passives(c, current, check, budget, reserve, log, *, span=False):
    """Publish only validated accessory geometry with readable port labels."""
    if (current[5].get("passive_skeleton") or "supply_corridor" in current[5]
            or budget.remaining(reserve) <= .06):
        return None
    if span:
        from .bridge_spans import refine
        field, version, reason = "bridge_spans", "shared-branch-spans-v2", "span_stop"
    else:
        from .inline_seats import refine
        field, version, reason = "inline_seats", "tier-preserving-v2", "inline_stop"

    return _relocate(c, current, check, budget, reserve, log, refine, field, version, reason,
                     .25 if span else .20, span)


def _relocate(c, current, check, budget, reserve, log, refine, field, version, reason,
              seconds, preserve):
    from .entry_tracks import formal_names, occupied_ports
    end = perf_counter() + min(seconds, budget.remaining(reserve))
    moves = []
    best = None
    try:
        for pl, session, offsets in refine(c, current[1], current[6], end):
            moves.append(offsets)
            best = pl, session
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log[reason] = exc.diagnostics.get("reason", "deadline")
    if not moves or budget.remaining(reserve) <= .03:
        return None
    pl, session = best
    names = formal_names(c)
    if names and (occupied_ports(c, pl, session[0], names)
                  - occupied_ports(c, current[1], current[6][0], names)):
        return None
    data = deepcopy(current[5])
    data.pop("_candidate_cleanup", None)
    data[field] = dict(version=version, moves=moves, prior=data.pop("route_simplification", None))
    revised = package(c, (pl, *current[2:5], data), session)
    if check and not _can_publish(current, revised, check, preserve, log, reason):
        return None
    return revised


def _can_publish(current, revised, check, preserve, log, reason):
    detailed = getattr(check, "with_supplies", None) if preserve else None
    result = (detailed or check)(revised)
    log.setdefault("presentation", []).append(result)
    risk = result.get("assignment") or {}
    if result["status"] != "valid" or risk.get("far") or risk.get("ambiguous"):
        log[reason] = "presentation"
        return False
    if detailed:
        previous = detailed(current)
        if previous["status"] != "valid" or not _retains_rails(previous, result):
            log[reason] = "shared_supply"
            return False
    return True


def _retains_rails(before, after):
    """Compare membership, not counts. Joining two existing rails is fine."""
    groups = [{tuple(port) for port in group} for group in after["shared"]]
    for group in before["shared"]:
        if not any({tuple(port) for port in group} <= joined for joined in groups):
            return False
    return True


def _gather_branches(c, current, check, budget, reserve, log):
    """Take a collector only if the complete, presentable drawing survives."""
    if "supply_corridor" in current[5] or budget.remaining(reserve) <= .06:
        return None
    from .trace_lanes import refine

    return _select_tree(c, current, check, budget, reserve, log, refine,
                        "branch_collectors", "fork-lanes-v1", .42)


def _rebuild_trunks(c, current, check, budget, reserve, log):
    if "supply_corridor" in current[5] or budget.remaining(reserve) <= .06:
        return None
    from .control_trees import refine

    return _select_tree(c, current, check, budget, reserve, log, refine,
                        "trunk_plan", "anchored-growth-v3", .42)


def _select_tree(c, current, check, budget, reserve, log, refine, field, version, seconds):
    from .entry_tracks import formal_names, occupied_ports

    stop = "collector_stop" if field == "branch_collectors" else "trunk_stop"
    end = perf_counter() + min(seconds, budget.remaining(reserve))
    session = None
    nets = []
    try:
        for name, alternative in refine(c, current[1], current[6], end):
            nets.append(name)
            session = alternative
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log[stop] = exc.diagnostics.get("reason", "deadline")
    if session is None or budget.remaining(reserve) <= .03:
        return None
    names = formal_names(c)
    if (occupied_ports(c, current[1], session[0], names)
            - occupied_ports(c, current[1], current[6][0], names)):
        return None
    data = deepcopy(current[5])
    data.pop("_candidate_cleanup", None)
    data[field] = dict(
        version=version, nets=nets, before=current[6][1], after=session[1],
        prior=data.pop("route_simplification", None))
    revised = package(c, (*current[1:5], data), session)
    if check:
        result = check(revised)
        log.setdefault("presentation", []).append(result)
        risk = result.get("assignment") or {}
        if result["status"] != "valid" or risk.get("far") or risk.get("ambiguous"):
            log[stop] = "presentation"
            return None
    return revised


def _reserve_entry(c, current, check, budget, reserve, log):
    if not c.cell or "supply_corridor" in current[5] or budget.remaining(reserve) <= .06:
        return None
    from .entry_tracks import improve

    deadline = perf_counter() + min(.20, budget.remaining(reserve))
    try:
        alternative = improve(c, current[1], current[6], deadline)
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log["entry_stop"] = exc.diagnostics.get("reason", "no_safe_change")
        return None
    if alternative is None:
        return None
    net, session = alternative
    data = deepcopy(current[5])
    data.pop("_candidate_cleanup", None)
    data["entry_tracks"] = dict(
        version=session[2]["router"], net=net, before=current[6][1], after=session[1],
        previous_cleanup=data.pop("route_simplification", None))
    revised = package(c, (*current[1:5], data), session)
    if check:
        result = check(revised)
        log.setdefault("presentation", []).append(result)
        risk = result.get("assignment") or {}
        if result["status"] != "valid" or risk.get("far") or risk.get("ambiguous"):
            log["entry_stop"] = "presentation"
            return None
    return revised


def _land_contacts(c, current, check, budget, reserve, log):
    """A new contact must improve already polished wire, not a draft."""
    if (current[5].get("passive_skeleton")
            or "supply_corridor" in current[5] or budget.remaining(reserve) <= .08):
        return None
    from .port_seats import refine

    end = perf_counter() + min(.38, budget.remaining(reserve))
    best = None
    try:
        for option in refine(c, current[1], current[6], end):
            if best is None or option[0].score < best[0].score:
                best = option
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log["contact_stop"] = exc.diagnostics.get("reason", "unavailable")
    if best is None or budget.remaining(reserve) <= .03:
        return None
    draft, routed, method = best
    data = deepcopy(current[5])
    data.pop("_candidate_cleanup", None)
    data["contact_plan"] = dict(version="joint-contacts-v3", method=method,
                                before=current[6][1], after=routed[1],
                                prior=data.pop("route_simplification", None))
    revised = package(c, (draft.pose.placement, *current[2:5], data), routed)
    if check:
        result = check(revised)
        log.setdefault("presentation", []).append(result)
        risk = result.get("assignment") or {}
        if result["status"] != "valid" or risk.get("far") or risk.get("ambiguous"):
            log["contact_stop"] = "presentation"
            return None
    return revised

"""Translate evidence of an unresolved electrical relationship into more space."""
from __future__ import annotations

from time import perf_counter

from .frames import frame, open_channels
from .search import FAILURES


def pressure(frontier):
    """A missing relation is unknown, not a cost of zero.

    A cheap drawing with intact axes and signal access needs no stochastic
    relaxation. A crowded fork, split pair or stranded endpoint can justify
    relaxing the device frame before committing any physical wires.
    """
    if not frontier.shortlist:
        return ["no_complete_sketch"]
    first = frontier.shortlist[0]
    c = frontier.circuit
    detail, metrics = first.detail, first.metrics
    raw = detail.get("roles", {})
    n = len(c.comps)
    reasons = []
    if (any(raw.get(key, 0) for key in ("inner", "swap", "reverse", "direction", "flip"))
            or max(raw.get(key, 0) for key in ("tier", "axis", "series", "trunk")) > .24):
        reasons.append("displaced_branch")
    if detail.get("penalty", 0) > 18 * n or detail.get("stage_errors"):
        reasons.append("structure_pressure")
    if detail.get("over", 0) > 120 or detail.get("trace", {}).get("worst", 0) > 210:
        reasons.append("perimeter")
    if metrics["crossings"] > max(2, n * .3):
        reasons.append("crowding")
    if metrics["wirelength"] > 230 * n or metrics["bends"] > 1.44 * n:
        reasons.append("wiring_pressure")
    if (c.incidence and len(c.incidence.gates) * 2 <= n
            and (metrics["bends"] or metrics["crossings"])):
        reasons.append("module_access")
    return reasons


def relax(frontier, deadline, *, seed, steps, layout_budget, preflight, wide=None):
    """Relax one branch order under the request's remaining time and steps."""
    c = frontier.circuit
    if wide is None:
        wide = open_channels(c)
    started = perf_counter()
    stalled = any(item.get("insertion") for item in frontier.stats.get("relaxations", ()))
    report = {"release_modules": True} if stalled else {}
    frontier.stats.setdefault("relaxations", []).append(report)
    try:
        pose = frame(c, wide, seed, steps, deadline, layout_budget, preflight, report)
        if pose is None:
            report.setdefault("reason", "no_legal_frame")
            return None
        report["geometry"] = pose.family
        draft = frontier.offer(pose, deadline, relaxed=True)
        report["sketched"] = draft is not None
        return pose
    except FAILURES as error:
        reason = error.diagnostics.get("reason")
        if reason == "power_connections":
            raise
        report["reason"] = reason or str(error)[:180]
        return None
    finally:
        report["seconds"] = round(perf_counter() - started, 5)

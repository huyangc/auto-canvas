"""Allocate short internal tracks to signals at risk of a perimeter return.

Search a few disjoint orders on one fixed frame. An occupied track is never
erased from a published layout. Only a disposable sketch may be superseded.
"""
from dataclasses import replace
from time import perf_counter

from netlist2schematic.plugins.composition.tracks import Tracks, track_order
from netlist2schematic.routing import interior
from netlist2schematic.routing.routing_rules import check_deadline
from netlist2schematic.routing.sa_routing import measure_routes

from .search import FAILURES, assessment


def _orders(region, scene, routes, anchors):
    """Protect module guides and admit only signals that compete for access."""
    fixed = set(anchors)
    order = track_order(scene, False, fixed)
    exposure, spans = region.exposure(routes.items(), scene)
    priority = {}
    for (net, _), span in spans.items():
        if net not in fixed:
            priority[net] = priority.get(net, 0) + span
    for net in order:
        reach = sum(abs(a[1] - b[1]) for a, b in routes[net]
                    if a[0] == b[0] and not region.left <= a[0] <= region.right)
        if reach:
            priority[net] = priority.get(net, 0) + .6 * reach
    if not priority or max(exposure) < 6 * scene.options.cross_clearance:
        return
    critical = sorted((n for n in order if n in priority), key=lambda n: -priority[n])[:3]
    for net in critical:
        yield [net]
    if len(critical) > 1:
        yield critical
    # Retain short vertical links and let the requests for through tracks
    # precede longer, movable nets. Terminal geometry breaks ties.
    width = {n: max(p.escape[0] for p in scene.pins[n]) -
             min(p.escape[0] for p in scene.pins[n]) for n in order}
    rest = [n for n in order if n not in critical]
    narrow = [n for n in rest if width[n] <= scene.options.center_spacing]
    yield narrow + critical + [n for n in rest if n not in narrow]
    yield critical + rest
    yield track_order(scene, True, fixed)


def _prefer(base, trial, clearance):
    if trial.score >= base.score:
        return False
    a, b = base.detail, trial.detail
    # No displacing the same return to the other edge of the sheet.
    if b["over"] > a["over"] or b["side"] > a["side"] + clearance:
        return False
    saved = a["over"] + a["side"] - b["over"] - b["side"]
    if saved < 5 * clearance or b["blocked_rails"] > a["blocked_rails"]:
        return False
    m, n = base.metrics, trial.metrics
    return (n["wirelength"] <= m["wirelength"] + min(.035 * m["wirelength"], saved * .25)
            and n["crossings"] <= m["crossings"] + min(2, int(saved / 140))
            and n["bends"] <= m["bends"] + 2)


def allocate(c, draft, deadline, log):
    """The original sketch survives all deadlines and failed alternatives."""
    if (not interior.enabled() or max(draft.detail.get("over", 0),
                                      draft.detail.get("side", 0)) < 6 * c.options.cross_clearance):
        return draft
    started = perf_counter()
    scene = draft.pose.scene
    best = draft
    info = dict(trials=0, before=[draft.detail["over"], draft.detail["side"]])
    log.setdefault("track_allocation", []).append(info)
    try:
        check_deadline(deadline, "through_tracks")
        region = interior.plan(c.par, scene, deadline)
        if region is None:
            return draft
        region = replace(region, columns_first=True)
        board = Tracks(scene, interior=region, landings=True)
        if board.n > c.options.max_nodes:
            board = Tracks(scene, interior=region)
        if board.n > c.options.max_nodes:
            info["reason"] = "oversized_board"
            return draft
        anchors = {}
        if getattr(draft.pose.placement, "passive_module_guides", None):
            from netlist2schematic.plugins.passive_skeleton.module_connections import complete_routes
            anchors = complete_routes(c.par, draft.pose.placement, c.nets, c.index,
                                      scene, deadline=deadline)
        orders = _orders(region, scene, dict(draft.paths), anchors)
        seen = set()
        for order in orders:
            if not order or tuple(order) in seen:
                continue
            seen.add(tuple(order))
            check_deadline(deadline, "through_order")
            frozen = {n: lines for n, lines in best.paths if n not in order}
            info["trials"] += 1
            paths, _ = board.route(order, deadline, seeds=frozen)
            if paths is None:
                continue
            stats = measure_routes(c.par, paths, draft.pose.placement, scene, deadline)
            trial = assessment(c, draft.pose, paths, stats, deadline)
            if (_prefer(best, trial, c.options.cross_clearance)
                    and (best is draft or _prefer(draft, trial, c.options.cross_clearance))):
                best = trial
                info["changed"] = True
                # Other guides remain eligible if final validation fails.
                if not best.detail["over"] and not best.detail["side"]:
                    break
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        info["reason"] = exc.diagnostics.get("reason", "no_guide")
    finally:
        info["seconds"] = round(perf_counter() - started, 5)
        info["after"] = [best.detail["over"], best.detail["side"]]
    return best

"""Reserve real component-name rectangles while routing on an unchanged frame."""
from __future__ import annotations

from time import perf_counter

from netlist2schematic.plugins.composition.tracks import Tracks, track_order
from netlist2schematic.rendering.sa_render import _overlap, _wire_in_box
from netlist2schematic.routing.routing_rules import build_scene, check_deadline
from netlist2schematic.routing.sa_routing import validate_final_routes

from .search import FAILURES


def _sites(slots, scene, wires, locked, deadline):
    """Find the smallest simultaneous requests, excluding fixed terminal ink."""
    hard = [e for edges in scene.fixed_segments.values() for e in edges]
    frontier = [(frozenset(), ())]
    for rectangles in slots.values():
        eligible = []
        for r in rectangles:
            check_deadline(deadline, "name_sites")
            if any(_wire_in_box(a, b, r, 2) for a, b in hard):
                continue
            affected = frozenset(net for net, edges in wires
                                 if any(_wire_in_box(a, b, r, 2) for a, b in edges))
            if not affected or affected & locked:
                continue
            if any(n == affected and _overlap(r, previous, -6)
                   for n, previous in eligible):
                continue
            eligible.append((affected, r))
        if not eligible:
            return []
        next_sites = []
        for visited, boxes in frontier:
            for nets, r in eligible:
                if any(_overlap(r, other, 2) for other in boxes):
                    continue
                next_sites.append((visited | nets, (*boxes, r)))
        next_sites.sort(key=lambda plan: (len(plan[0]), sum(len(scene.pins[n]) for n in plan[0])))
        frontier = next_sites[:12]
    return frontier


def reserve(c, row, slots, deadline, note):
    """Only move obstructing wires. Reject even a single broken original pin."""
    pl, wires = row[1], row[6][0]
    started = perf_counter()
    note.update(owners=list(slots), trials=0)
    try:
        scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline=deadline)
        locked = set()
        if getattr(pl, "passive_module_guides", None):
            from netlist2schematic.plugins.passive_skeleton.module_connections import guide_routes
            locked.update(guide_routes(pl, scene, internal_only=True))
        sites = _sites(slots, scene, wires, locked, deadline)
        if not sites:
            note["reason"] = "fixed_obstacles"
            return
        for landings in (False, True):
            board = Tracks(scene, landings=landings)
            if board.n > c.options.max_nodes:
                continue
            bodies = board.bodies
            for affected, rectangles in sites:
                check_deadline(deadline, "name_tracks")
                order = [n for n in track_order(scene, False) if n in affected]
                frozen = {n: edges for n, edges in wires if n not in affected}
                board.bodies = bodies.copy()
                for box in rectangles:
                    board.paint(board.bodies, box, 2, closed=True)
                note["trials"] += 1
                paths, _ = board.route(order, deadline, seeds=frozen)
                if not paths or any(_wire_in_box(a, b, box, 2) for box in rectangles
                                    for net, edges in paths if net in affected for a, b in edges):
                    continue
                try:
                    paths, metrics, validation = validate_final_routes(
                        c.par, c.nets, pl, c.index, paths, c.options, deadline)
                except FAILURES as exc:
                    if exc.diagnostics.get("reason") == "power_connections":
                        raise
                    continue
                validation.update(router="name-tracks-v1", routing_seconds=perf_counter() - started)
                note.update(nets=order, rectangles=rectangles)
                yield paths, metrics, validation
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        note["reason"] = exc.diagnostics.get("reason", "tracks_unavailable")

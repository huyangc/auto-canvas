"""Provide a free landing for a formal signal at a bank of exposed gates.

Only reschedule the parallel tracks outside the pin escapes. The set of
terminals, vertical device spines, through connections and symbols stay fixed.
"""
from math import ceil

from netlist2schematic.routing.routing_rules import (
    build_scene, check_deadline, segment_hits_rect,
)
from netlist2schematic.routing.sa_routing import validate_final_routes

from .search import FAILURES


def _banks(scene, ports):
    """Only an unambiguous bank facing the outside of the sheet owns a slot."""
    terminals = [pin for pins in scene.pins.values() for pin in pins]
    for net, pins in scene.pins.items():
        if net not in ports or len(pins) < 2:
            continue
        edge = pins[0].point[0]
        sign = pins[0].direction[0]
        if (not sign or any(pin.pin not in ("G", "B", "IN+", "IN-")
                            or pin.point[0] != edge or pin.direction[0] != sign
                            for pin in pins)
                or any((p.point[0] - edge) * sign > 0 for p in terminals)):
            continue
        yield net, pins, edge, sign


def _seats(pins, edge, sign):
    # A native port lands 48 units from the source. Its oriented body
    # spans [-4,+14] along the outgoing axis and +/-7 perpendicular to it.
    x0, x1 = sorted(edge + sign * offset for offset in (42, 64))
    return [(x0, p.point[1] - 9, x1, p.point[1] + 9) for p in pins]


def _buried(paths, boxes):
    return {n for n, lines in paths for a, b in lines
            if any(segment_hits_rect(a, b, box) for box in boxes)}


def reassign(paths, bank, opts):
    """An outer bank hidden behind another trunk gets the nearest lane."""
    net, pins, edge, sign = bank
    boxes = _seats(pins, edge, sign)
    hits = _buried(paths, boxes)
    if net not in hits or len(hits) < 2:
        return None
    depths = {sign * (a[0] - edge) for n, runs in paths if n == net
              for a, b in runs if a[0] == b[0] and sign * (a[0] - edge) >= 42}
    if len(depths) != 1:
        return None
    trunk, = depths
    escape = max((p.escape[0] - edge) * sign for p in pins)
    tracks = sorted({(a[0] - edge) * sign for _, runs in paths for a, b in runs
                     if a[0] == b[0] and escape < (a[0] - edge) * sign <= trunk})
    if len(tracks) < 2:
        return None
    gap = max(opts.cross_clearance, opts.center_spacing)
    grid = opts.grid_step
    cursor = escape + opts.center_spacing
    move = {}
    for depth in [trunk, *tracks[:-1]]:
        cursor = grid * ceil(cursor / grid)
        if 42 <= cursor <= 64:
            cursor = grid * ceil((62 + opts.edge_clearance) / grid)
        move[edge + sign * depth] = edge + sign * cursor
        cursor += gap

    def shift(p):
        return move.get(p[0], p[0]), p[1]

    result = [(n, [(shift(a), shift(b)) for a, b in edges]) for n, edges in paths]
    if _buried(result, boxes):
        return None
    return result


def improve(c, pl, routed, deadline):
    """Try a permutation only if the existing drawing occludes an interface."""
    if not c.cell or getattr(pl, "passive_module_guides", None):
        return None
    from netlist2schematic.rendering.presentation import prepare_presentation

    ports = {p["net"] for p in prepare_presentation(
        c.source, c.cell, c.comps, c.nets)["named_ports"]
             if p["source"] == "formal" and len(p["terminals"]) > 1}
    if not ports:
        return None
    paths, before, _ = routed
    scene = build_scene(c.par, c.nets, pl, c.index, c.options, deadline=deadline)
    banks = list(_banks(scene, ports))
    for bank in banks:
        check_deadline(deadline, "gate_bank_access")
        trial = reassign(paths, bank, c.options)
        if not trial:
            continue
        if any(_buried(trial, _seats(*other[1:])) - _buried(paths, _seats(*other[1:]))
               for other in banks):
            continue
        try:
            routes, after, proof = validate_final_routes(
                c.par, c.nets, pl, c.index, trial, c.options, deadline)
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            continue
        if (after["crossings"] <= before["crossings"] and after["bends"] <= before["bends"]
                and after["wirelength"] <= before["wirelength"] * 1.01):
            proof["router"] = "entry-tracks-v1"
            return bank[0], (routes, after, proof)
    return None

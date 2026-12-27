"""The contact at one end of a tree edge may be on either side of its column.

Try the other access only if it faces the tree and does not undo an existing
pair. Conduction pins and unrelated tracks are fixed in world coordinates.
A control tied back to the same device is routed as part of the net.
"""
from collections import defaultdict
from itertools import chain

from netlist2schematic.plugins.composition import geometry, topology
from netlist2schematic.plugins.composition.tracks import Tracks
from netlist2schematic.routing import interior
from netlist2schematic.routing.routing_rules import check_deadline
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from .contact_columns import _clear_markers
from .search import static_pose
from .trace_lanes import _measure
from .tree_exchange import spaced


def _axis(m, pl, i):
    return pl.pin_world(i, "D" if "D" in m.nodes[i] else "C")[0]


def _roles(m, pl, graph=None):
    """Two isolated gates point out, a peer feedback or shared bias faces in."""
    wanted = defaultdict(set)
    arms = ((*arm.members, "arm") for arm in graph.arms) if graph else ()
    for i, j, role in chain(m.peers, arms):
        if i not in m.gates or j not in m.gates:
            continue
        x, y = _axis(m, pl, i), _axis(m, pl, j)
        if x == y or pl.pos_of(i)[1] != pl.pos_of(j)[1]:
            continue
        if role == "gate" and sum(p in topology.CONTROL for _, p in m.taps[m.gates[i]]) != 2:
            continue
        for a, b, step in ((i, j, 1 if x < y else -1), (j, i, -1 if x < y else 1)):
            direct = m.gates[a] in m.nodes[b].values()
            wanted[a].add(step if direct else -step)
    return wanted


def _options(m, pl, scene, paths, graph):
    wanted = _roles(m, pl, graph)
    old = scene.prepare_occupied(dict(paths))
    scores = {}
    for n, pins in scene.pins.items():
        if not (2 <= len(pins) <= 12) or n in m.rails or n not in old.topologies:
            continue
        length, bends = _measure(old.topologies[n])
        if bends < 1:
            continue
        eligible = {}
        for p in pins:
            i = p.component
            dx = p.direction[0]
            if (not dx or p.pin not in topology.CONTROL or i not in m.gates
                    or pl.orient[i] not in (0, 1)):
                continue
            if i in wanted and wanted[i] != {-dx}:
                continue
            x = _axis(m, pl, i)
            others = [q for q in pins if q.component != i]
            behind = [q for q in others if (q.point[0]-x)*dx < -6]
            if not behind and i not in wanted:
                continue
            # In a fan, favor an actual return around the device over a
            # remote tap on the back of an already straight control line.
            weight = min(length, 400) + 48*bends + 120*(i in wanted)
            if len(behind) < len(others):
                weight *= .6
            eligible[i] = weight
            scores[(i,)] = weight
        if 1 < len(eligible) <= 3:
            scores[tuple(sorted(eligible))] = sum(eligible.values())
    for i, j, _ in m.peers:
        if (i,) in scores and (j,) in scores:
            scores[tuple(sorted((i, j)))] = scores[i,] + scores[j,]
    for members in sorted(scores, key=lambda g: (-scores[g], sorted(pl.pos_of(i) for i in g))):
        yield members


def _mirror(c, m, pl, members):
    slots = {i: (*pl.pos_of(i), o) for i, o in enumerate(pl.orient)}
    for i in members:
        face = 1-pl.orient[i]
        pin = "D" if "D" in m.nodes[i] else "C"
        x = _axis(m, pl, i) - c.par.pin_pos(m.types[i], face, pin)[0]
        slots[i] = x, pl.pos_of(i)[1], face
    trial = geometry.placement(c.par, c.comps, slots)
    if any(trial.pin_world(i, p) != pl.pin_world(i, p)
           for i in members for p in m.nodes[i] if p not in topology.CONTROL):
        return None
    return trial


def _benefit(old, new):
    wire, bends, xs = (old[k]-new[k] for k in ("wirelength", "bends", "crossings"))
    if wire < -24 or bends < 0 or xs < 0:
        return False
    return (xs > 0 or bends >= 2 or (bends and wire >= 28) or wire >= 108)


def _alternatives(c, m, pl, scene, routed, deadline):
    paths, before, _ = routed
    old_band = interior.plan(c.par, scene, deadline)
    old_depth = interior.far_tracks(paths, scene)
    occupied = scene.prepare_occupied(dict(paths))
    for count, members in enumerate(_options(m, pl, scene, paths, c.arms)):
        if count >= 8:
            break
        check_deadline(deadline, "access_alternatives")
        trial = _mirror(c, m, pl, members)
        if trial is None:
            continue
        pose = static_pose(c, "access_exchanges", trial, {}, deadline)
        if pose is None or not _clear_markers(pose.scene, deadline):
            continue
        new = pose.scene
        order = sorted({m.gates[i] for i in members},
                       key=lambda n: sorted(p.point for p in new.pins[n]))
        seeds = {n: lines for n, lines in paths if n not in order}
        board = Tracks(new, interior=interior.plan(c.par, new, deadline), landings=True)
        if board.n > c.options.max_nodes:
            continue
        rebuilt, _ = board.route(order, deadline, seeds=seeds)
        if not rebuilt:
            continue
        wires = dict(rebuilt)
        proposed = [(n, wires[n] if n in order else lines) for n, lines in paths]
        try:
            result = validate_final_routes(c.par, c.nets, trial, c.index,
                                           proposed, c.options, deadline)
        except RoutingValidationError:
            continue
        if not _benefit(before, result[1]):
            continue
        if result[1]["crossings"] and not spaced(new, occupied, new.prepare_occupied(dict(result[0])), deadline):
            continue
        if interior.deepened(old_depth, interior.far_tracks(result[0], new), c.options.cross_clearance):
            continue
        if old_band and any(a > b for a, b in zip(
                old_band.distance(result[0], new), old_band.distance(paths, scene))):
            continue
        yield trial, result, [m.names[i] for i in members]


def refine(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step != 2 or any(p.get("fixed") for p in c.comps)
            or getattr(pl, "passive_module_guides", None)
            or getattr(pl, "power_connections", None) is not None):
        return
    m = c.incidence or topology.port_roles(c.par, c.comps)
    if not m or not m.gates:
        return
    pose = static_pose(c, "control_endpoints", pl, {}, deadline)
    if not pose:
        return
    best = float("inf")
    for trial, result, moved in _alternatives(c, m, pl, pose.scene, routed, deadline):
        after = result[1]
        rank = after["wirelength"] + 120*after["crossings"] + 58*after["bends"]
        if rank < best:
            best = rank
            yield trial, result, moved

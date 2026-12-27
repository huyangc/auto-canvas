"""Turn control pins towards their real destinations without moving a conduction column."""
from collections import defaultdict
from time import perf_counter

from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.plugins.composition.tracks import Tracks
from netlist2schematic.routing.sa_routing import measure_routes
from netlist2schematic.routing.routing_rules import check_deadline

from . import bridge_lanes, entry_tracks, outer_spines
from .branch_frames import crowded_controls
from .contact_columns import _clear_markers, retains_groups
from .search import FAILURES, assessment, sketch, static_pose


def _spine(m, pl, i):
    return pl.pin_world(i, "D" if "D" in m.nodes[i] else "C")[0]


def _desired(m, pl):
    """A fork can also contain a one-sided link to the opposite branch."""
    roles = defaultdict(set)
    for i, j, relation in m.peers:
        x, y = _spine(m, pl, i), _spine(m, pl, j)
        if x == y or abs(pl.pos_of(i)[1] - pl.pos_of(j)[1]) > 20:
            continue
        for device, other, outward in ((i, j, 1 if x > y else -1),
                                       (j, i, 1 if y > x else -1)):
            control = m.gates[device]
            if control in m.rails:
                continue
            coupled = any(net == control for pin, net in m.nodes[other].items()
                          if pin in ("C", "E", "D", "S"))
            roles[device].add(outward if relation == "fork" and not coupled else -outward)
    return roles


def _groups(m, pl, scene):
    roles = _desired(m, pl)
    choices = {}
    for net in scene.pins:
        pins = scene.pins[net]
        if net in m.rails:
            continue
        targets = {}
        for p in pins:
            i = p.component
            if p.pin not in ("G", "B") or i not in m.gates or pl.orient[i] not in (0, 1):
                continue
            face = p.direction[0]
            if not face or (roles.get(i) and roles[i] != {-face}):
                continue
            x = _spine(m, pl, i)
            behind = [q for q in pins if q.component != i and face*(q.point[0]-x) < -4]
            if not behind and not roles.get(i):
                continue
            reach = min((abs(q.point[0]-x)+abs(p.point[1]-q.point[1]) for q in behind), default=0)
            targets[i] = min(500, reach) + 160*int(bool(roles.get(i)))
        if not targets:
            continue
        for group in ([tuple(sorted(targets))] if len(targets) > 1 else []) + [
                (i,) for i in targets]:
            choices[group] = sum(targets[i] for i in group)
    # A reciprocal connection may need both approaches to be turned at once.
    for i, j, _ in m.peers:
        if (i,) in choices and (j,) in choices:
            choices[tuple(sorted((i, j)))] = choices[i,] + choices[j,]
    return sorted(choices, key=lambda g: (-choices[g], sorted(pl.pos_of(i) for i in g)))


def turn(c, m, pl, group):
    slots = dict(enumerate(shape(pl)))
    for i in group:
        face = 1 - pl.orient[i]
        if face not in (0, 1):
            return None
        pin = "D" if "D" in m.nodes[i] else "C"
        x = _spine(m, pl, i) - c.par.pin_pos(m.types[i], face, pin)[0]
        slots[i] = x, pl.pos_of(i)[1], face
    p = placement(c.par, c.comps, slots)
    if len(p.comp_at) != len(slots):
        return None
    if any(p.pin_world(i, k) != pl.pin_world(i, k)
           for i in group for k in m.nodes[i] if k not in ("G", "B")):
        return None
    return p


def _safer(before, after, turned):
    if not after or not retains_groups(before, after):
        return False
    a, b = before.metrics, after.metrics
    saved = a["wirelength"] - b["wirelength"]
    bends = a["bends"] - b["bends"]
    crosses = a["crossings"] - b["crossings"]
    if saved < -min(38, .03*a["wirelength"]) or crosses < 0 or bends < 0:
        return False
    if turned and after.score <= before.score + 1.e-6:
        return all(after.detail.get(k, 0) <= before.detail.get(k, 0)
                   for k in ("over", "blocked_rails"))
    if not (saved >= 90 or bends >= 2 or (crosses and saved >= -20)):
        return False
    return (after.score + 35 < before.score and
            all(after.detail.get(k, 0) <= before.detail.get(k, 0)
                for k in ("over", "blocked_rails")))


def _control_roots(m, scene, paths):
    """Rank long, multiply tapped controls. Never split a net or omit its source."""
    controls = set(m.gates.values()) - set(m.rails)
    jobs = []
    for n, lines in paths:
        if n not in controls:
            continue
        pins = scene.pins[n]
        if len(pins) < 3:
            continue
        wire = sum(abs(a[0]-b[0])+abs(a[1]-b[1]) for a, b in lines)
        span = sum(max(p.point[k] for p in pins)-min(p.point[k] for p in pins)
                   for k in range(2))
        default = min(pins, key=lambda p: (
            -sum(q.point[0] == p.point[0] for q in pins), p.point))
        if wire-span < scene.options.cross_clearance and len(lines) < len(pins)+2:
            continue
        for pin in pins:
            if pin == default or pin.pin not in ("G", "B"):
                continue
            urgency = wire-span, sum(abs(a-b) for a, b in zip(default.point, pin.point))
            jobs.append((urgency, pin.point, n))
    return sorted(jobs, key=lambda j: (tuple(-x for x in j[0]), j[1]))


def _route(c, leader, jobs, rims, deadline, log):
    p = leader.pose
    board = Tracks(p.scene, landings=True, interior=outer_spines.corridor(rims))
    if board.n > c.options.max_nodes:
        return
    for _, point, n in jobs[:6]:
        check_deadline(deadline, "access_root")
        log["trials"] += 1
        kept = {net: lines for net, lines in leader.paths if net != n}
        paths, _ = board.route([n], deadline, seeds=kept, root=point)
        if paths is not None:
            stats = measure_routes(c.par, paths, p.placement, p.scene, deadline)
            yield assessment(c, p, paths, stats, deadline)


def _search(c, m, leader, deadline, counts, log):
    pl = leader.pose.placement
    groups = _groups(m, pl, leader.pose.scene)
    jobs = [] if getattr(pl, "passive_module_guides", None) else _control_roots(
        m, leader.pose.scene, leader.paths)
    if not groups and not jobs:
        return
    roles = _desired(m, pl)
    names = entry_tracks.formal_names(c)
    occupied = entry_tracks.single_terminal_obstacles(leader.pose.scene, leader.paths, names)
    controls = crowded_controls(m, pl, leader.paths, c.options)
    rims = outer_spines.spines(leader.pose.scene)
    old_spill = outer_spines.spill(rims, leader)

    def acceptable(alt, paired):
        if not _safer(leader, alt, paired) or outer_spines.escapes(rims, old_spill, alt):
            return False
        if names and entry_tracks.single_terminal_obstacles(alt.pose.scene, alt.paths, names) - occupied:
            return False
        return not (crowded_controls(m, alt.pose.placement, alt.paths, c.options) - controls)

    if jobs:
        for draft in _route(c, leader, jobs, rims, deadline, log):
            if acceptable(draft, False):
                yield draft
    for group in groups[:6]:
        check_deadline(deadline, "turn_controls")
        trial = turn(c, m, pl, group)
        if not trial:
            continue
        pose = static_pose(c, "control_faces", trial, leader.pose.metadata, deadline)
        if not pose or not _clear_markers(pose.scene, deadline):
            continue
        log["trials"] += 1
        retained = bridge_lanes.retained(leader, pose)
        alt = sketch(c, pose, deadline, counts, retained=retained, formal_exits=names,
                     interior_hint=outer_spines.corridor(rims))
        if acceptable(alt, any(i in roles for i in group)):
            yield alt


def propose(frontier, deadline):
    if not frontier.shortlist or deadline - perf_counter() < .06:
        return
    c, leader = frontier.circuit, frontier.shortlist[0]
    pl = getattr(leader.pose, "placement", None)
    if (pl is None or not c.options or c.options.grid_step != 2 or any(p.get("fixed") for p in c.comps)
            or getattr(pl, "power_connections", None) is not None):
        return
    m = c.incidence or port_roles(c.par, c.comps)
    if not m or not m.gates:
        return
    start = perf_counter()
    log = dict(trials=0)
    best = None
    try:
        for alt in _search(c, m, leader, min(deadline, start + .24), frontier.counts, log):
            if not best or alt.score < best.score:
                best = alt
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log["stop"] = exc.diagnostics.get("reason", "not_verified")
    if log["trials"]:
        log.update(seconds=round(perf_counter()-start, 5), selected=bool(best))
        frontier.stats["control_faces"] = log
    if best:
        frontier.shortlist.insert(0, best)

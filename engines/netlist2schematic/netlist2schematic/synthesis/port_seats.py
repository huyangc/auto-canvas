"""Seat two-terminal loads and sources without displacing the active frame.

A junction may have several hosts. Compute landing axes from actual contacts on
both sides of the component, then compare rerouted boards. Generated slots are
only suggestions. A pre-existing routed alternative stays in the queue.
"""
from collections import defaultdict
from time import perf_counter

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import check_deadline

from . import branch_frames, bridge_lanes, entry_tracks, outer_spines, terminal_bank
from .contact_columns import _clear_markers, retains_groups
from .delivery import verify
from .search import FAILURES, sketch, static_pose


def targets(m, pl, i):
    """Ignore supplies as hosts. A ground connection serves no other load."""
    sides = {}
    for pin, net in m.nodes[i].items():
        if net in m.rails:
            continue
        taps = [bridge_lanes.port(pl, j, q) for j, q in m.taps[net] if j != i]
        if taps:
            origin = pl.pin_world(i, pin)
            sides[pin] = sorted(taps, key=lambda t: (
                abs(t[0]-origin[0])+abs(t[1]-origin[1]), t))[:4]
    return sides


def _directions(par, part, o):
    return {p["name"]: (p["at"]["x"], p["at"]["y"], *par.DIR_VEC[p["direction"]])
            for p in par.GEO_DOC[part]["orientations"][o]["pins"]}


def _cost(par, pins, sides, x, y):
    total = 0
    for p, anchors in sides.items():
        a, b, u, v = pins[p]
        cost = float("inf")
        for px, py, side in anchors:
            i, j = par.DIR_VEC[side]
            dx, dy = px+i*16-(x+a+u*16), py+j*16-(y+b+v*16)
            back = (dx*u+dy*v < 0) + (dx*i+dy*j > 0)
            elbows = (1 if u*j or v*i else 2*int(u*dy != v*dx or (i,j)==(u,v)))
            cost = min(cost, abs(dx)+abs(dy)+36*elbows+62*back)
        total += cost
    return total


def _sites(par, pins, sides, origin):
    """Project towards both available pin rays and the surviving power row."""
    xs, ys = [origin[0]], [origin[1]]
    for p, anchors in sides.items():
        a, b, u, v = pins[p]
        for x, y, side in anchors:
            i, j = par.DIR_VEC[side]
            for gap in (18, 32, 60, 84):
                xx = x-a+gap*(i-u)
                yy = y-b+gap*(j-v)
                xs.append(xx)
                ys.append(yy)
                yield xx, yy
            xs.append(x-a)
            ys.append(y-b)
    for xx in dict.fromkeys(xs):
        for yy in dict.fromkeys(ys):
            yield xx, yy


def _eligible(m, pl):
    groups = defaultdict(list)
    for i, part in enumerate(m.types):
        if part in branch_frames.SOURCE | branch_frames.PASSIVE:
            nodes = frozenset(m.nodes[i].values())
            if len(nodes) == 2:
                groups[nodes].append(i)
    tails = {f for _, _, f, _ in branch_frames.feeds(m, pl)}
    for nodes, group in groups.items():
        if len(group) > 1 or not any(n not in m.rails and len(m.taps[n]) > 1 for n in nodes):
            continue
        i, = group
        # Dedicated tail placement belongs to the branch organizer.
        if i in tails or (m.types[i] in branch_frames.SOURCE and not nodes.intersection(m.rails)):
            continue
        yield i


def _seats(c, m, pl, i, original, deadline):
    sides = targets(m, pl, i)
    if not sides:
        return
    par, part = c.par, m.types[i]
    x0, y0, o0 = original[i]
    old = _cost(par, _directions(par, part, o0), sides, x0, y0)
    if old < 60:
        return
    contacts = terminal_bank.rail_contacts(m, pl, [i])
    power = next(((p, m.rails[n]) for p, n in m.nodes[i].items() if n in m.rails), None)
    ranked = []
    for orient in range(len(par.GEO_DOC[part]["orientations"])):
        check_deadline(deadline, "load_seat")
        pins = _directions(par, part, orient)
        if power and pins[power[0]][3] != power[1]:
            continue
        if contacts and orient != o0:
            continue
        sites = set()
        for x, y in _sites(par, pins, sides, original[i]):
            x, y = geometry.snap(x), y0 if contacts else geometry.snap(y)
            if (x, y) in sites:
                continue
            sites.add((x, y))
            if (x, y, orient) == original[i]:
                continue
            gain = old - _cost(par, pins, sides, x, y)
            if gain < 42:
                continue
            rank = gain - .08*(abs(x-x0)+abs(y-y0))
            ranked.append((-rank, (x,y,orient), gain))
    n = 0
    for rank, slot, gain in sorted(ranked):
        if terminal_bank.room(original, {i:slot}):
            yield rank, slot, gain
            n += 1
            if n == 24:
                break


def positions(c, m, pl, deadline):
    original = dict(enumerate(shape(pl)))
    options = []
    protected = terminal_bank.guide_locks(c, pl)
    if protected is None:
        return
    mates = branch_frames.companion_pairs(m)
    for i in _eligible(m, pl):
        if i in protected:
            continue
        for rank, slot, gain in _seats(c, m, pl, i, original, deadline):
            options.append((rank, slot, gain, i))
    offered = defaultdict(int)
    for _, slot, gain, i in sorted(options):
        if offered[i] >= 5:
            continue
        check_deadline(deadline, "access_static")
        changed = {i:slot}
        trial = geometry.placement(c.par, c.comps, {**original, **changed})
        if branch_frames.split_pair(mates, pl, trial, changed):
            continue
        pose = static_pose(c, "port_seats", trial, {}, deadline)
        if pose and _clear_markers(pose.scene, deadline):
            offered[i] += 1
            yield gain, pose


def useful(original, candidate, gain):
    if not candidate or not retains_groups(original, candidate):
        return False
    a, b = original.metrics, candidate.metrics
    length = a["wirelength"] - b["wirelength"]
    crossings = a["crossings"] - b["crossings"]
    turns = a["bends"] - b["bends"]
    # An exact access axis may require a small extension, provided
    # that it actually removes a crossing or a corner.
    if (crossings < 0 or turns < 0 or
            length < -min(40, .03*a["wirelength"], 18*turns + 34*crossings)):
        return False
    if turns == crossings == 0 and (length < 54 or gain < 90):
        return False
    if candidate.score > original.score - 24:
        return False
    return all(candidate.detail.get(k, 0) <= original.detail.get(k, 0)
               for k in ("over", "blocked_rails"))


def _search(frontier, leader, m, deadline, log):
    c = frontier.circuit
    scene = leader.pose.scene
    rims = outer_spines.spines(scene)
    outside = outer_spines.spill(rims, leader)
    names = entry_tracks.formal_names(c)
    occupied = entry_tracks.single_terminal_obstacles(scene, leader.paths, names)
    for gain, pose in positions(c, m, leader.pose.placement, deadline):
        if log["trials"] >= 10:
            break
        log["trials"] += 1
        retained = bridge_lanes.retained(leader, pose)
        alt = sketch(c, pose, deadline, frontier.counts, retained=retained,
                     interior_hint=outer_spines.corridor(rims), formal_exits=names)
        if (not useful(leader, alt, gain) or outer_spines.escapes(rims, outside, alt)
                or names and entry_tracks.single_terminal_obstacles(
                    pose.scene, alt.paths, names) - occupied):
            continue
        # Retained channels are a speed-up only. Confirm old copper is
        # still legal around the new device before ranking this option.
        try:
            verify(c, alt, deadline)
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            continue
        yield alt.score - min(90, .25*gain), alt


def propose(frontier, deadline):
    if not frontier.shortlist or deadline - perf_counter() < .05:
        return
    c, leader = frontier.circuit, frontier.shortlist[0]
    pl = getattr(leader.pose, "placement", None)
    if (pl is None or not c.options or c.options.grid_step != 2 or
            any(p.get("fixed") for p in c.comps) or getattr(pl, "power_connections", None) is not None):
        return
    m = c.incidence or port_roles(c.par, c.comps)
    if not m or not m.gates:
        return
    start = perf_counter()
    log = dict(trials=0)
    best = None
    try:
        for merit, alt in _search(frontier, leader, m, min(deadline, start+.32), log):
            if best is None or merit < best[0]:
                best = merit, alt
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        log["stop"] = exc.diagnostics.get("reason", "not_verified")
    if log["trials"]:
        log.update(seconds=round(perf_counter()-start, 5), selected=bool(best))
        frontier.stats["port_seats"] = log
    if best:
        frontier.shortlist.insert(0, best[1])

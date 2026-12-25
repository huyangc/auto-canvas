"""Space passive symbols along an existing run between two real connections.

The two nets of a component are always separate. Only the pieces immediately
next to its pins may change length. The support points stay where they were,
even for an elbow or T on another branch of the same tree.
"""
from collections import Counter
from dataclasses import dataclass

from netlist2schematic.plugins.composition.geometry import placement, snap
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import canonical_topology, check_deadline, intersection
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes

from .branch_frames import PASSIVE, companion_pairs
from .contact_columns import _clear_markers
from .search import static_pose


@dataclass(frozen=True)
class Strip:
    component: int
    axis: int
    left: tuple
    right: tuple
    first: tuple
    last: tuple


def _barrier(trees, net, start, end, axis):
    """An alien crossing constrains travel without defining the visual span."""
    return min((p for n, t in trees.items() if n != net for a, b in t["runs"]
                if (p := intersection(start, end, a, b)) is not None),
               key=lambda p: abs(p[axis]-start[axis]), default=end)


def _strips(m, pl, trees, deadline):
    for i, kind in enumerate(m.types):
        check_deadline(deadline, "inline_contacts")
        table = m.nodes[i]
        if (kind not in PASSIVE or len(set(table.values())) != 2 or len(table) != 2
                or any(n in m.rails or len(m.taps[n]) < 2 or n not in trees
                       for n in table.values())):
            continue
        (a, u), (b, v) = sorted((pl.pin_world(i, pin), net) for pin, net in table.items())
        axis = int(a[0] == b[0])
        l, r = trees[u]["adjacency"].get(a, ()), trees[v]["adjacency"].get(b, ())
        if len(l) != 1 or len(r) != 1:
            continue
        lpt, = l
        rpt, = r
        if (lpt[1-axis] == a[1-axis] == b[1-axis] == rpt[1-axis]
                and lpt[axis] < a[axis] < b[axis] < rpt[axis]):
            yield Strip(i, axis, (u, a), (v, b), lpt, rpt)


def _chains(strips):
    """Follow only reciprocal straight pin-to-pin contacts, in drawing order."""
    lookup = {s.left: s for s in strips}
    done = set()
    for s in sorted(strips, key=lambda p: p.left[1]):
        if s.component in done:
            continue
        chain = [s]
        done.add(s.component)
        while True:
            other = lookup.get((s.right[0], s.last))
            if (not other or other.component in done or other.axis != s.axis
                    or other.first != s.right[1]):
                break
            chain.append(other)
            done.add(other.component)
            s = other
        yield chain


def _tiers(m, pl, chain):
    """Rows across a vertical strip, or columns across a horizontal strip.

    An existing parallel accessory or a repeated device line is a reference.
    The moving members do not vote for their own coordinates.
    """
    axis = chain[0].axis
    moving = {s.component for s in chain}
    votes = Counter()
    for i, kind in enumerate(m.types):
        if i not in moving:
            votes[pl.pos_of(i)[axis]] += 2 if kind in PASSIVE else 1
    return {x for x, n in votes.items() if n >= 2}


def _on_tier(old, step, tiers, clearance):
    # Preserve a row even through small grid rounding differences. For new
    # seats use only a unique nearby line, so mirroring doesn't change a tie.
    if any(abs(old-x) <= clearance/3 for x in tiers):
        return 0
    target = old+step
    distance = min((abs(x-target) for x in tiers), default=clearance+1)
    if distance <= clearance:
        near = [x for x in tiers if abs(x-target) == distance]
        if len(near) == 1:
            return snap(near[0]-old)
    return step


def _offsets(chain, clearance, pl, tiers):
    axis = chain[0].axis
    widths = [s.right[1][axis]-s.left[1][axis] for s in chain]
    low, high = chain[0].first[axis], chain[-1].last[axis]
    gap = (high-low-sum(widths))/(len(chain)+1)
    if gap < 2*clearance:
        return {}
    shift, gaps, original = {}, [], []
    previous = previous_before = low
    foot = low
    for s, width in zip(chain, widths):
        foot += gap
        step = snap(foot-s.left[1][axis])
        delta = _on_tier(pl.pos_of(s.component)[axis], step, tiers, clearance)
        shift[s.component] = delta
        original.append(s.left[1][axis]-previous_before)
        previous_before = s.right[1][axis]
        gaps.append(s.left[1][axis]+delta-previous)
        previous = s.right[1][axis]+delta
        foot += width
    gaps.append(high-previous)
    original.append(high-previous_before)
    # Constraining one member must not push a neighbour into a short stub.
    error = max(abs(v-gap) for v in gaps)
    if min(gaps) < clearance or error > clearance or error >= max(abs(v-gap) for v in original):
        return {}
    if max(map(abs, shift.values())) < 1.5*clearance:
        return {}
    return shift


def _offers(m, pl, trees, clearance, deadline):
    companions = {i for pair in companion_pairs(m) for i in pair}
    strips = list(_strips(m, pl, trees, deadline))
    for chain in _chains(strips):
        if any(s.component in companions for s in chain):
            continue
        delta = _offsets(chain, clearance, pl, _tiers(m, pl, chain))
        if not delta:
            continue
        axis = chain[0].axis
        for s in chain:
            offset = delta[s.component]
            if not offset:
                continue
            (net, at), end = (s.right, s.last) if offset > 0 else (s.left, s.first)
            limit = _barrier(trees, net, at, end, axis)
            if limit != end and abs(offset)+clearance > abs(at[axis]-limit[axis]):
                break
        else:
            yield -max(map(abs, delta.values())), chain[0].first, chain, delta


def _move(c, pl, trees, chain, delta):
    axis = chain[0].axis

    def shift(i, p):
        offset = delta.get(i, 0)
        return (p[0], p[1] + offset) if axis else (p[0] + offset, p[1])

    positions = {i: (*shift(i, pl.pos_of(i)), o) for i, o in enumerate(pl.orient)}
    other = placement(c.par, c.comps, positions)
    joints = {key: shift(s.component, key[1]) for s in chain for key in (s.left, s.right)}
    paths = [(n, [(joints.get((n, a), a), joints.get((n, b), b))
                  for a, b in tree["segments"]]) for n, tree in trees.items()]
    return other, paths


def refine(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step != 2 or any(p.get("fixed") for p in c.comps)
            or getattr(pl, "passive_module_guides", None)
            or getattr(pl, "power_connections", None) is not None
            or not any(part["symbol"] in PASSIVE for part in c.comps)):
        return
    m = c.incidence or port_roles(c.par, c.comps)
    if not m:
        return
    edited = set()
    for _ in range(3):
        check_deadline(deadline, "inline_seats")
        base = static_pose(c, "original", pl, {}, deadline)
        if base is None:
            return
        trees = {n: canonical_topology(lines, base.scene.all_pins[n], deadline)
                 for n, lines in routed[0]}
        offers = sorted(_offers(m, pl, trees, c.options.cross_clearance, deadline),
                        key=lambda row: row[:2])
        for _, _, chain, delta in offers[:6]:
            if edited.intersection(delta):
                continue
            check_deadline(deadline, "inline_seats")
            trial, paths = _move(c, pl, trees, chain, delta)
            pose = static_pose(c, "inline_seats", trial, {}, deadline)
            if not pose or not _clear_markers(pose.scene, deadline):
                continue
            try:
                session = validate_final_routes(c.par, c.nets, trial, c.index, paths,
                                                c.options, deadline)
            except RoutingValidationError:
                continue
            if any(session[1][k] != routed[1][k] for k in ("wirelength", "bends", "crossings")):
                continue
            pl, routed = trial, session
            edited.update(delta)
            yield pl, session, dict(axis=chain[0].axis, shifts={m.names[i]: d for i, d in delta.items()})
            break
        else:
            return

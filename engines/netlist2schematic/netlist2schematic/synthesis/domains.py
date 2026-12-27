"""Place electrically related column strips together, then check their finished wires.

A strip follows the real D/S or C/E axis. Its identity and vertical tiers
survive all permutations. A left/right mirror pivots around the same axis.
"""
from collections import Counter, defaultdict
from itertools import chain

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import check_deadline

from . import branch_frames, bridge_lanes, entry_tracks, outer_spines
from .contact_columns import _clear_markers, retains_groups
from .delivery import verify
from .search import FAILURES, assessment, sketch, static_pose


def _bank(m, pl):
    return tuple(branch_frames.axis(m, pl, i) for i in range(len(m.types)))


def _circuits(m):
    """Exclude power and avoid counting a diode-connected device twice."""
    return [tuple(sorted({i for i, _ in taps})) for n, taps in m.taps.items()
            if n not in m.rails and len(taps) > 1]


def _adjacency(lines, xs):
    """Prefer shorter reach. A foreign strip between immediate peers costs space."""
    levels = sorted(set(xs))
    ix = {x: k for k,x in enumerate(levels)}
    total = 0
    for net in lines:
        used = {xs[i] for i in net}
        if len(used) > 1:
            a,b = min(used),max(used)
            total += (b-a + 42*(ix[b]-ix[a]+1-len(used)))/max(1,len(net)-1)
    return total


def _requests(m, xs):
    """A gate with all external drivers on one side can face them directly."""
    out = {}
    for i,n in m.gates.items():
        if n in m.rails:
            continue
        others = [xs[j] for j,p in m.taps[n] if j != i]
        if not others:
            continue
        if max(others) < xs[i]:
            out[i] = -1
        elif min(others) > xs[i]:
            out[i] = 1
    for i,j,role in m.peers:
        if role == "fork" and xs[i] != xs[j]:
            for a,b in ((i,j),(j,i)):
                if len(m.taps[m.gates[a]]) == 1:
                    out[a] = 1 if xs[a] > xs[b] else -1
    return out


def _orders(xs):
    """Try moving a complete column past a short adjacent interval."""
    cols = sorted(set(xs))
    yield xs
    for size in (2,3,4,5):
        for i in range(len(cols)-size+1):
            old = cols[i:i+size]
            moves = [old[1:] + old[:1]]
            if size > 2:
                moves.extend((old[-1:] + old[:-1], old[::-1]))
            for rotated in moves:
                renumber = dict(zip(rotated, old))
                yield tuple(renumber.get(x,x) for x in xs)


def _strips(xs):
    """Close horizontal space once per interval while keeping all tiers together.

    A pair and its feed can span several strips. Scaling their *coordinates*
    by the same ratio preserves the midpoint up to grid rounding. Symbols and
    their leads retain their original dimensions. Local seam moves also let a
    dense neighboring block stay completely intact.
    """
    cols = sorted(set(xs))
    if len(cols) < 2:
        return
    center = (cols[0] + cols[-1]) / 2
    for ratio in (.74, .84, .91):
        yield tuple(geometry.snap(center + ratio * (x - center)) for x in xs)
    for a, b in zip(cols, cols[1:]):
        gap = b - a
        if gap <= 100:
            continue
        for pitch in (92, 126):
            if gap <= pitch + 12:
                continue
            shift = geometry.snap(.5 * (gap - pitch))
            yield tuple(x + shift if x <= a else x - shift for x in xs)


def _agreements(m, pl, base, faces):
    """Preserve a shared gate bridge, crossed controls or private fork inputs.

    An extremal tap alone may suggest turning one device even when it destroys
    an already legible pair. Freeze just the *satisfied* side constraints.
    """
    for i, j, role in m.peers:
        if base[i] == base[j] or pl.pos_of(i)[1] != pl.pos_of(j)[1]:
            continue
        if base[i] > base[j]:
            i, j = j, i
        if role == "fork":
            if any(len(m.taps[m.gates[k]]) != 1 for k in (i, j)):
                continue
            direction = -1
        else:
            direction = 1
        if faces[i] == direction and faces[j] == -direction:
            yield i, j


def _gather(m, pl, base, lines):
    """Bring related strips onto a shared feasible track or a neighboring lane.

    The position comes from a signal partner, not the global origin. A pair of
    pins sharing a rail is never an adjacency request. Translate, do not stretch,
    the real symbols on a strip.
    """
    targets = defaultdict(set)
    cols = sorted(set(base))
    for group in lines:
        used = sorted({base[i] for i in group})
        for a, b in zip(used, used[1:]):
            for source, host in ((a, b), (b, a)):
                sign = 1 if source > host else -1
                targets[source].add(host)
                for pitch in (84, 112):
                    if abs(source-host) > pitch+24:
                        targets[source].add(host+sign*pitch)
    for a, b, tail, pin in branch_frames.feeds(m, pl):
        center = geometry.snap(.5*(base[a]+base[b]))
        if abs(center-base[tail]) >= 8:
            targets[base[tail]].add(center)
    for source in cols:
        for dest in sorted(targets[source]):
            if dest == source:
                continue
            yield tuple(dest if x==source else x for x in base)


def _access(m, pl, base):
    """Propose column centres from the two actual landing axes of each net."""
    for net, taps in m.taps.items():
        if net in m.rails or len(taps) < 2:
            continue
        contacts = []
        for i, p in taps:
            u = pl.pin_dir(i,p)
            edge = {"east":1, "west":-1}.get(u,0)
            contacts.append((pl.pin_world(i,p)[0],edge,i))
        contacts.sort()
        for x,side,i in contacts:
            for y,face,j in contacts:
                if i==j or base[i]==base[j]:
                    continue
                # Facing terminals need two exits. Aligned vertical
                # terminals can coincide. These are proposed axes only.
                for lead in ((0,) if side==face else (18,32)):
                    dx = y-x + lead*(face-side)
                    if not dx or abs(dx)>2*abs(x-y)+48:
                        continue
                    yield tuple(col+dx if col==base[i] else col for col in base)


def _control_reach(m, pl, base):
    """Track the real side of the nearest non-supply contact."""
    edges = []
    for n,taps in m.taps.items():
        if n in m.rails or len(taps)<2:
            continue
        contacts = []
        for i,p in taps:
            u = pl.pin_dir(i,p)
            edge = {"east":1, "west":-1}.get(u,0)
            pos = pl.pin_world(i,p)[0] - base[i]+18*edge
            contacts.append((i,pos))
        edges.append(contacts)
    def cost(xs, flips):
        total = 0
        for group in edges:
            coords = [xs[i]+(-offset if i in flips else offset) for i,offset in group]
            total += max(coords)-min(coords)
        return total
    return cost


def _gap(pl, m, before, after):
    """Leave room for labels. Tiny shifts must not consume an existing lane."""
    rows = [pl.pos_of(i)[1] for i in range(len(before))]
    for i, x in enumerate(after):
        if x==before[i]:
            continue
        for j, other in enumerate(after):
            if i==j or abs(rows[i]-rows[j])>62:
                continue
            margin = 84 if i in m.gates or j in m.gates else 68
            if abs(x-other) < min(abs(before[i]-before[j]), margin):
                return False
    return True


def _plan(c, m, pl, deadline):
    base = _bank(m, pl)
    lines = _circuits(m)
    original = dict(enumerate(shape(pl)))
    faces = {i: c.par.DIR_VEC[pl.pin_dir(i,"G" if "G" in m.nodes[i] else "B")][0]
             for i in m.gates}
    if not all(faces.values()) or any(pl.orient[i] not in (0,1) for i in m.gates):
        return
    initial = _requests(m, base)
    old = _adjacency(lines, base) + 100*sum(faces[i] != face for i,face in initial.items())
    reach_cost = _control_reach(m, pl, base)
    old_reach = reach_cost(base,set())
    spans = [(i,j,abs(base[i]-base[j])) for i,j,kind in m.peers
             if pl.pos_of(i)[1] == pl.pos_of(j)[1]]
    mates = branch_frames.companion_pairs(m)
    keep = tuple(_agreements(m, pl, base, faces))
    ranked = {}
    seen = set()
    proposals = chain(_strips(base), _orders(base), _gather(m,pl,base,lines),
                      _access(m,pl,base))
    for count,xs in enumerate(proposals):
        if count%12 == 0:
            check_deadline(deadline, "column_order")
        if xs in seen:
            continue
        seen.add(xs)
        if any(abs(xs[i]-xs[j]) > span+12 or (xs[i]-xs[j])*(base[i]-base[j]) <= 0
               for i,j,span in spans if span):
            continue
        if not _gap(pl,m,base,xs):
            continue
        new = _requests(m, xs)
        wrong = {i for i,side in new.items() if faces[i] != side}
        # Let the physical lead trial arbitrate ambiguous inputs separately.
        shared = {i for i in wrong if len(m.taps[m.gates[i]]) > 1}
        masks = [wrong]
        if xs == base:
            if shared != wrong:
                masks.append(shared)
            masks.extend({i} for i in sorted(wrong, key=lambda i: (xs[i],pl.pos_of(i)[1])))
        else:
            masks.append(set())
        reach = _adjacency(lines,xs)
        moved = {i for i,x in enumerate(xs) if x!=base[i]}
        for mirrored in masks:
            if any(i in mirrored or j in mirrored for i, j in keep):
                continue
            changed = moved | mirrored
            gain = .35*(old - reach - 100*len(wrong-mirrored)) + old_reach-reach_cost(xs,mirrored)
            if not changed or gain < 3:
                continue
            pos = original.copy()
            for i in changed:
                o = pl.orient[i]
                branch_frames._move(c,m,pos,i,xs[i],1-o if i in mirrored else o)
            key = tuple(pos.values())
            distance = sum(abs(xs[i]-base[i]) for i in moved)
            priority = gain - .06*distance - 5*len(changed)
            if key not in ranked:
                ranked[key] = (-priority, changed)
    for slots, (_, changed) in sorted(ranked.items(), key=lambda v:(v[1][0],v[0]))[:56]:
        check_deadline(deadline, "column_pose")
        if len({(x,y) for x,y,_ in slots}) != len(slots):
            continue
        trial = geometry.placement(c.par,c.comps,dict(enumerate(slots)))
        if (not branch_frames.preserves_axes(m,pl,trial) or
                branch_frames.split_pair(mates,pl,trial,changed)):
            continue
        pose = static_pose(c, "ordered_domains", trial, {}, deadline)
        if pose and _clear_markers(pose.scene, deadline):
            yield pose


def _protect(c, before, after, deadline):
    if not c.structures:
        return True
    from netlist2schematic.layout.layout_quality import _structure_quality

    def grouped(pl):
        err, span, groups = _structure_quality(
            pl,c.comps,c.index,c.structures,deadline)
        return err, span, [set(x['interlopers']) for x in groups]
    err0,span0,g0 = grouped(before)
    err1,span1,g1 = grouped(after)
    return (err1 <= err0+1e-6 and span1 <= span0+1e-6 and len(g1)==len(g0)
            and all(y<=x for x,y in zip(g0,g1)))


def beneficial(first, second):
    if not second or not retains_groups(first,second):
        return False
    a,b = first.metrics,second.metrics
    wire = a['wirelength'] - b['wirelength']
    crosses = a['crossings'] - b['crossings']
    turns = a['bends'] - b['bends']
    if (crosses < 0 or turns < -min(1,crosses) or wire < -min(72,.05*a['wirelength'])):
        return False
    # Avoid changing the reading order for a small horizontal squeeze alone.
    if not turns and not crosses and wire < .05*a["wirelength"]:
        return False
    if any(second.detail.get(k, 0) > first.detail.get(k, 0)
           for k in ("over", "blocked_rails", "stage_errors")):
        return False
    return (wire + 150*crosses + 48*turns >= 70 and second.score < first.score+16)


def reorganize(c, pl, routed, deadline):
    if (not c.options or c.options.grid_step!=2 or any(v.get("fixed") for v in c.comps)
            or getattr(pl,"power_connections", None) is not None
            or getattr(pl,"passive_module_guides", None)):
        return
    m = c.incidence or port_roles(c.par,c.comps)
    if not m or not m.gates or len(m.types) > 64:
        return
    pose = static_pose(c,"intact",pl,{},deadline)
    if not pose:
        return
    parent = assessment(c,pose,routed[0],routed[1],deadline)
    rims = outer_spines.spines(pose.scene)
    before = outer_spines.spill(rims,parent)
    names = entry_tracks.formal_names(c)
    free = entry_tracks.single_terminal_obstacles(pose.scene,parent.paths,names)
    counts = Counter()
    for j,alt in enumerate(_plan(c,m,pl,deadline)):
        if j>=15:
            break
        kept = bridge_lanes.retained(parent,alt)
        proposal = sketch(c,alt,deadline,counts,retained=kept,
                          interior_hint=outer_spines.corridor(rims),formal_exits=names)
        if (not beneficial(parent,proposal) or outer_spines.escapes(rims,before,proposal)
                or not _protect(c,pl,alt.placement,deadline)
                or names and entry_tracks.single_terminal_obstacles(
                    alt.scene,proposal.paths,names)-free):
            continue
        try:
            witness = verify(c,proposal,deadline)
        except FAILURES as exc:
            if exc.diagnostics.get("reason")=="power_connections":
                raise
            continue
        yield proposal,witness,"column_order"

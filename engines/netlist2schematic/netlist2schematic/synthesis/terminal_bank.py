"""Place terminal RLC banks around the contacts they actually serve.

No device levels or electrical nets change. A private passive subnet may
occupy new rows or columns, but all external contacts remain fixed. A trial
has to compete as a connected board before it goes to the normal verifier.
"""
from collections import defaultdict
from time import perf_counter

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import estimate, shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import check_deadline

from . import branch_frames, bridge_lanes, entry_tracks, outer_spines
from .contact_columns import _clear_markers, retains_groups
from .search import FAILURES, sketch, static_pose


RLC = bridge_lanes.RLC


def parts(m):
    """Collect exact pairs of electrical nodes before assigning a host."""
    by_nodes = defaultdict(list)
    for i, kind in enumerate(m.types):
        ends = frozenset(m.nodes[i].values())
        if kind in RLC and len(ends) == 2:
            by_nodes[ends].append(i)
    return [tuple(sorted(group, key=lambda i: (m.types[i], m.keys[i])))
            for group in by_nodes.values()]


def ports(m, pl, net, exclude):
    for i, p in m.taps[net]:
        if i not in exclude:
            yield i, pl.pin_world(i, p), pl.pin_dir(i, p)


def pin(m, i, n):
    return next(p for p, k in m.nodes[i].items() if k == n)


def device(par, m, i, contact, face, cx, cy):
    ori = geometry.direction(par, m.types[i], pin(m, i, contact), face)
    return geometry.snap(cx), geometry.snap(cy), ori


def leaves(m, pl):
    """Return private parallel groups on one node, plus grounded loads."""
    fan = defaultdict(list)
    for group in parts(m):
        if len(group) > 4:
            continue
        for n in m.nodes[group[0]].values():
            if n in m.rails:
                continue
            other, = set(m.nodes[group[0]].values()) - {n}
            hosts = [t for t in ports(m, pl, n, group) if t[0] in m.gates]
            if not hosts:
                continue
            if other in m.rails:
                yield n, group, other, hosts
            elif not list(ports(m, pl, other, group)):
                fan[n].append(group)
            elif len(group) >= 2 and not any(
                    i in m.gates for i, _ in m.taps[other]):
                # A local feedback tap may feed a series arm on its far side.
                yield n, group, None, hosts
    for n, banks in fan.items():
        # Preserve existing outer-to-inner ordering under otherwise
        # interchangeable output names.
        banks.sort(key=lambda g: (min(pl.pos_of(i)[1] for i in g),
                                  min(pl.pos_of(i)[0] for i in g)))
        group = tuple(i for g in banks for i in g)
        if 2 <= len(group) <= 6:
            yield n, group, None, [t for t in ports(m, pl, n, group) if t[0] in m.gates]


def fan_sites(par, m, pl, n, group, rail, hosts, *, external=()):
    xs, ys = zip(*(pt for _, pt, _ in hosts))
    if not rail:
        if len(hosts) != 1 or hosts[0][-1] not in ('west', 'east'):
            return
        sign = 1 if hosts[0][-1] == 'east' else -1
        face = "west" if sign > 0 else "east"
        for pitch in (60, 72):
            for gap in (84, 130, 166):
                change = {i: device(par, m, i, n, face, xs[0] + sign * gap,
                                    ys[0] + pitch * (j - (len(group) - 1)/2))
                          for j, i in enumerate(group)}
                yield change
                # Along with the bank, offer a private pull-up or pull-down
                # that was on the wrong side of the new port.
                if len({frozenset(m.nodes[i].values()) for i in group}) != 1:
                    continue
                far, = set(m.nodes[group[0]].values()) - {n}
                pulls = [(i, v) for i, _ in m.taps[far] if i not in group and m.types[i] in RLC
                         for v in m.nodes[i].values() if v in m.rails]
                if len(pulls) == 1:
                    i, bus = pulls[0]
                    up = m.rails[bus] < 0
                    # Keep the outside terminal usable by a formal signal port.
                    # Its lead, cap and clearance occupy a 76-unit channel.
                    reach = 64
                    if far in external:
                        group_radius = max(abs(par.pin_pos(
                            m.types[j], change[j][2], pin(m, j, far))[0]) for j in group)
                        reach = group_radius + 84
                    extra = device(par, m, i, far, 'south' if up else 'north',
                                   xs[0]+sign*(gap+reach), ys[0]+(-46 if up else 46))
                    yield {**change, i: extra}
                    # Allow the outer contact to meet an existing rail
                    # without moving the bank back over the input pin.
                    for new_y in sorted({pt[1] for _, pt, pole in ports(m, pl, bus, group + (i,))
                                         if pole == ('north' if up else 'south')}):
                        lane = new_y - par.pin_pos(m.types[i], extra[2], pin(m, i, bus))[1]
                        yield {**change, i: (extra[0], lane, extra[2])}
        return

    # Series-connected loads stay above or below their anchor. With a
    # shared junction allow a free flank of the vertical branch as well.
    side = m.rails[rail]
    face = 'north' if side > 0 else 'south'
    start = 'south' if side > 0 else 'north'
    px = sum(pl.pos_of(i)[0] for i in group) / len(group)
    host_choices = sorted(hosts, key=lambda h: (abs(h[1][0] - px), h[1]))[:3]
    if len(set(xs)) == 1 and max(ys) - min(ys) > 36:
        host_choices.append((None, (xs[0], (min(ys)+max(ys))/2), None))
    for _, (x, y), direction in host_choices:
        signs = (1, -1) if px >= x else (-1, 1)
        sites = []
        if direction == start:
            sites.extend((x, y + side * step, signs[0]) for step in (62, 84))
        for sign in signs:
            if direction in ('west', 'east') and sign != (1 if direction == 'east' else -1):
                continue
            dx = 54 if direction in ('west', 'east') else 86
            deltas = (20, 48) if direction in ('west', 'east', None) else (42, 0)
            sites.extend((x + sign * dx, y + side * d, sign) for d in deltas)
        # Offer the same physical header, even when the terminal has
        # drifted far across the frame from its junction.
        header = sorted({pt[1] for j, pt, d in ports(m, pl, rail, group)
                         if j in m.gates and d == start})
        for yy in header[:3]:
            sym = m.types[group[0]]
            contact = pin(m, group[0], n)
            ori = geometry.direction(par, sym, contact, face)
            pole = pin(m, group[0], rail)
            lane = yy - par.pin_pos(sym, ori, pole)[1]
            sites.extend((x+sign*78, lane, sign) for sign in signs)
        if len(group) > 1:
            ys0 = sorted({pl.pos_of(i)[1] for i in group}, key=lambda yy: abs(yy-y))
            sites = [(x, yy, signs[0]) for yy in ys0] + sites
        # Use both possible orders for a heterogeneous parallel pair.
        for cx, cy, sign in sites:
            orders = [group, group[::-1]] if len(group) == 2 else [group]
            for order in orders:
                yield {i: device(par, m, i, n, face, cx+sign*j*66, cy)
                       for j, i in enumerate(order)}


def room(slots, change):
    """Fast reject only. The original body, power and pin checks are definitive."""
    for i, (x, y, _) in change.items():
        for j, (xx, yy, _) in slots.items():
            if j not in change and abs(x-xx) < 48 and abs(y-yy) < 48:
                return False
    return True


def fit(m, pl, n, group):
    """Mismatched turns in an electrically parallel pair break the visual bank."""
    score = 0
    for i in group:
        p = pin(m, i, n)
        x, y = pl.pin_world(i, p)
        side = pl.pin_dir(i, p)
        if side in ('north','south'):
            s = (0, 1 if side == 'south' else -1)
        else:
            s = (1 if side == 'east' else -1, 0)
        # Distance to a served terminal rather than to the sheet origin.
        dist = min((abs(x-xx)+abs(y-yy)+46*int(s[0]*(xx-x)+s[1]*(yy-y)<0)
                    for _, (xx, yy), _ in ports(m, pl, n, group)), default=0)
        score += min(dist, 460)
        for pole, rail in m.nodes[i].items():
            if rail in m.rails:
                y0 = pl.pin_world(i, pole)[1]
                other = [pt[1] for j, pt, _ in ports(m, pl, rail, group) if j in m.gates]
                if other:
                    # Keep an aligned power tap on the header unless there
                    # is a substantial reason to leave it.
                    score += min(110, min(abs(y0-yy) for yy in other))
        for j in group:
            if i >= j or set(m.nodes[i].values()) != set(m.nodes[j].values()):
                continue
            p2 = pin(m, j, n)
            xx, yy = pl.pin_world(j, p2)
            score += (200 if side != pl.pin_dir(j, p2)
                      else min(200, 3 * abs(s[0]*(x-xx)+s[1]*(y-yy))))
    return score


def rail_contacts(m, pl, moved):
    """Identify aligned contacts, including pairs with no global supply bus.

    The drawing stage still validates the ability to merge the symbols.
    Here we only protect opportunities which already exist on this board.
    """
    shared = set()
    for i in moved:
        for p, n in m.nodes[i].items():
            if n not in m.rails:
                continue
            d = pl.pin_dir(i, p)
            if d not in ("north", "south"):
                continue
            _, y = pl.pin_world(i, p)
            for j, q in m.taps[n]:
                if i != j and pl.pin_dir(j, q) == d and pl.pin_world(j, q)[1] == y:
                    shared.add((i, j, d))
    return shared


def options(c, m, pl, deadline):
    slots = dict(enumerate(shape(pl)))
    before = estimate(m, pl, c.index, c.nets)
    seen = set()
    external = None
    for n, group, rail, hosts in leaves(m, pl):
        old = fit(m, pl, n, group)
        if old < 79*len(group):
            continue
        if c.cell and not rail and external is None:
            from netlist2schematic.rendering.presentation import prepare_presentation

            external = {p["net"] for p in prepare_presentation(
                c.source, c.cell, c.comps, c.nets)["named_ports"] if p["source"] == "formal"}
        for change in fan_sites(c.par, m, pl, n, group, rail, hosts, external=external or ()):
            check_deadline(deadline, "terminal_sites")
            if not room(slots, change):
                continue
            poses = {**slots, **change}
            key = tuple(poses.values())
            if key in seen:
                continue
            seen.add(key)
            trial = geometry.placement(c.par, c.comps, poses)
            if not rail_contacts(m, pl, change).issubset(rail_contacts(m, trial, change)):
                continue
            gain = old - fit(m, trial, n, group)
            delta = estimate(m, trial, c.index, c.nets) - before
            if gain >= 42 and delta < min(90, gain * .55):
                yield delta - .42 * gain, gain, trial
            if len(seen) >= 96:
                return


def guide_locks(c, pl):
    """Unchanged guided modules retain their geometry and remain a fallback.

    A new placement never borrows guides from a different frame. Allow
    independent bridges only, with every member of a compound module fixed.
    Unknown or partial guide metadata is not safe to project.
    """
    guides = getattr(pl, "passive_module_guides", None)
    if not guides:
        return frozenset()
    if not isinstance(guides, dict):
        return None
    groups = {g["id"]: g["members"] for g in c.modules["groups"]}
    if not guides.keys() <= groups.keys():
        return None
    return frozenset(c.index[name] for k in guides if len(groups[k]) > 1
                     for name in groups[k])


def rigid_guides(c, before, after, changed):
    """Translation requires all members. Never copy an obsolete route."""
    guides = getattr(before, "passive_module_guides", {})
    for group in c.modules["groups"]:
        if group["id"] not in guides:
            continue
        members = {c.index[key] for key in group["members"]}
        if members.isdisjoint(changed):
            continue
        translations = {tuple(x-y for x, y in zip(after.pos_of(i), before.pos_of(i)))
                        for i in members}
        if len(translations) != 1 or any(before.orient[i] != after.orient[i] for i in members):
            return False
    return True


def choose(frontier, leader, deadline, log, m, protected):
    c, pl = frontier.circuit, leader.pose.placement
    choices = [(x, gain, alt, "branch_frame")
               for x, gain, alt in branch_frames.choices(c, m, pl, deadline)]
    if not getattr(pl, "passive_module_guides", None):
        choices.extend((x, gain, alt, "terminal_bank")
                       for x, gain, alt in options(c, m, pl, deadline))
    choices.extend((x, gain, alt, "bridge_lane")
                   for x, gain, alt in bridge_lanes.choices(c, m, pl, deadline))
    choices.sort(key=lambda x: x[0])
    if not choices:
        return None
    mates = branch_frames.companion_pairs(m)
    names = entry_tracks.formal_names(c)
    occupied = entry_tracks.single_terminal_obstacles(leader.pose.scene, leader.paths, names)
    mixed = branch_frames.crowded_controls(m, pl, leader.paths, c.options)
    best = None
    rims = outer_spines.spines(leader.pose.scene)
    band = outer_spines.corridor(rims)
    baseline = outer_spines.spill(rims, leader)
    if rims:
        log.update(spines=len(rims), outside_before=sum(baseline.values()))
    for _, gain, trial, kind in choices:
        if deadline - perf_counter() <= .035 or log["trials"] >= 8:
            break
        changed = {i for i, (p, q) in enumerate(zip(shape(pl), shape(trial))) if p != q}
        if changed & protected and not (kind == "branch_frame" and
                                        rigid_guides(c, pl, trial, changed)):
            continue
        if branch_frames.split_pair(mates, pl, trial, changed):
            continue
        try:
            pose = static_pose(c, kind, trial, {}, deadline)
            if not pose or not _clear_markers(pose.scene, deadline):
                continue
            log["trials"] += 1
            seeds = bridge_lanes.retained(leader, pose) if kind != "terminal_bank" else None
            if seeds and baseline:
                # Unfreeze a signal travelling beyond the common-source
                # spine so it can use the new clearance inside the frame.
                for (_, net, _), distance in baseline.items():
                    if distance >= 6 * pose.scene.options.cross_clearance:
                        seeds.pop(net, None)
            exits = names if kind == "branch_frame" else ()
            draft = sketch(c, pose, deadline, frontier.counts, retained=seeds,
                           interior_hint=band, formal_exits=exits)
            if seeds and draft is None:
                draft = sketch(c, pose, deadline, frontier.counts, interior_hint=band,
                               formal_exits=exits)
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            continue
        if not draft or not retains_groups(leader, draft):
            continue
        if rims and outer_spines.escapes(rims, baseline, draft):
            continue
        if names and entry_tracks.single_terminal_obstacles(
                draft.pose.scene, draft.paths, names) - occupied:
            log["port_conflicts"] = 1 + log.get("port_conflicts", 0)
            continue
        if (kind == "branch_frame" and
                branch_frames.crowded_controls(m, trial, draft.paths, c.options) - mixed):
            continue
        a, b = leader.metrics, draft.metrics
        if (b['crossings'] > a['crossings'] or
                b['bends'] > a['bends'] + int(gain >= 160) or
                b['wirelength'] > a['wirelength'] * 1.04 or
                b['wirelength'] + 48 * b['bends'] >
                a['wirelength'] + 48 * a['bends'] + min(46, gain * .12)):
            continue
        # Avoid displacing a module just to shave a few units off a lead.
        if (kind != "branch_frame" and a['wirelength'] - b['wirelength'] < 44 and b['bends'] >= a['bends']
                and b['crossings'] >= a['crossings'] and gain < 160):
            continue
        if kind == "terminal_bank" and b["bends"] >= a["bends"] and b["crossings"] >= a["crossings"]:
            if len(changed) == 1 and a["wirelength"] - b["wirelength"] < 60:
                i, = changed
                # A small nudge is useful if it completes a real parallel
                # bank. An existing lone load keeps its original host tap.
                aligned = rail_contacts(m, trial, changed) - rail_contacts(m, pl, changed)
                if not any(m.types[j] in RLC and set(m.nodes[j].values()) ==
                           set(m.nodes[i].values()) for _, j, _ in aligned):
                    continue
        price = draft.score - .36 * min(380, gain)
        if price + 42 < leader.score and (not best or price < best[0]):
            best = price, draft
            if rims:
                log["outside_after"] = sum(outer_spines.spill(rims, draft).values())
    return best


def propose(frontier, deadline):
    c = frontier.circuit
    if not frontier.shortlist or deadline <= perf_counter():
        return
    m = c.incidence or port_roles(c.par, c.comps)
    if not m or not m.gates:
        return
    leader = frontier.shortlist[0]
    if any(v.get("fixed") for v in c.comps):
        return
    protected = guide_locks(c, leader.pose.placement)
    if protected is None:
        return
    log = {"trials": 0}
    start = perf_counter()
    try:
        best = choose(frontier, leader, min(start + .44, deadline), log, m, protected)
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
        return
    if log["trials"]:
        log.update(seconds=round(perf_counter()-start, 5), selected=bool(best))
        frontier.stats["terminal_bank"] = log
    if best:
        frontier.shortlist.insert(0, best[1])

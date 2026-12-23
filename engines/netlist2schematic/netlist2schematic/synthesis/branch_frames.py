"""Organize two-arm levels around the pins they share.

The topology of a differential stage constrains its local frame, including
nested forks and independent input sources. Display roles do not add nets.
Preserve the order of branches, allowing only isolated switch leaves to
exchange positions within their own pair. Check the complete drawing.
"""
from collections import defaultdict
from math import ceil
from time import perf_counter

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import POS


PASSIVE = {"resistor", "inductor", "capacitor"}
SOURCE = {"current-source", "voltage-source"}


def _axis_pin(m, i):
    return "D" if "D" in m.nodes[i] else "C"


def _source(m, i):
    return "S" if "S" in m.nodes[i] else "E"


def axis(m, pl, i):
    if i in m.gates:
        return pl.pin_world(i, _axis_pin(m, i))[0]
    return pl.pos_of(i)[0]


def feeds(m, pl):
    """A fork and its single feed. Tap and row ambiguity forbid expansion."""
    for i, j, role in m.peers:
        if role != "fork" or i not in m.vertical or j not in m.vertical:
            continue
        pin = _source(m, i)
        net = m.nodes[i][pin]
        a, b = sorted((i, j), key=lambda k: axis(m, pl, k))
        if pl.pin_world(a, pin)[1] != pl.pin_world(b, pin)[1] or axis(m, pl, a) == axis(m, pl, b):
            continue
        other = [(f, p) for f, p in m.taps[net] if f not in (a, b)]
        if len(other) != 1:
            continue
        f, p = other[0]
        if f not in m.vertical or p in ("G", "B"):
            continue
        yield a, b, f, p


def offset(m, pl, fork):
    a, b, f, pin = fork
    return abs(pl.pin_world(f, pin)[0] - (axis(m, pl, a) + axis(m, pl, b))/2)


def preserves_axes(m, before, after):
    """Do not fix a local column by displacing a different near-centered feed."""
    for fork in feeds(m, before):
        a, b, _, _ = fork
        if pl_y(after, a) != pl_y(after, b):
            return False
        old = offset(m, before, fork)
        if offset(m, after, fork) > max(10, old + 4):
            return False
    return True


def pl_y(pl, i):
    return pl.pos_of(i)[1]


def companion_pairs(m):
    """Find interchangeable paths for preservation only.

    Ignore polarity on a two-terminal accessory when recognizing matching
    silhouettes. Electrical polarity, orientation and the original port order
    are kept by placement and validation. Large classes have no unique mate.
    """
    if not any(t in PASSIVE for t in m.types):
        return ()

    def port(i, p):
        return "*" if m.types[i] in PASSIVE | SOURCE else p

    colors = m.types
    for _ in range(5):
        descriptors = {
            n: (m.rails.get(n, 0), tuple(sorted((colors[i], port(i, p)) for i, p in taps)))
            for n, taps in m.taps.items()
        }
        signatures = [(colors[i], tuple(sorted((port(i, p), descriptors[n])
                                                for p, n in pins.items())))
                      for i, pins in enumerate(m.nodes)]
        codes = {key: i for i, key in enumerate(sorted(set(signatures)))}
        colors = [codes[s] for s in signatures]
    groups = defaultdict(list)
    for i, color in enumerate(colors):
        if m.types[i] in PASSIVE:
            groups[color].append(i)
    return [pair for pair in groups.values() if len(pair) == 2 and
            set(m.nodes[pair[0]].values()) != set(m.nodes[pair[1]].values())]


def split_pair(mates, before, after, changed):
    for a, b in mates:
        if (a in changed) == (b in changed):
            continue
        dx, dy = (abs(x-y) for x, y in zip(before.pos_of(a), before.pos_of(b)))
        nx, ny = (abs(x-y) for x, y in zip(after.pos_of(a), after.pos_of(b)))
        # Keep a matched tier intact. Also keep an existing compact stack
        # from being split across two or more device rows or columns.
        if (dy <= 6 and ny > 36) or (dx <= 6 and nx > 36):
            return True
        if max(dx, dy) < 88 and max(nx, ny) > max(108, 2*max(dx, dy)):
            return True
    return False


def _move(c, m, pos, i, x, orient=None):
    _, y, o = pos[i]
    o = o if orient is None else orient
    off = c.par.pin_pos(m.types[i], o, _axis_pin(m, i))[0] if i in m.gates else 0
    pos[i] = (geometry.snap(x-off), y, o)


def _x(c, m, pos, i):
    x, _, o = pos[i]
    return x+c.par.pin_pos(m.types[i], o, _axis_pin(m, i))[0] if i in m.gates else x


def _private_driver(m, i):
    net = m.gates[i]
    taps = [(j, p) for j, p in m.taps[net] if i != j]
    if len(taps) != 1 or net in m.rails:
        return None
    j, p = taps[0]
    if m.types[j] not in SOURCE:
        return None
    other, = set(m.nodes[j].values()) - {net}
    return (j, p, other) if other in m.rails else None


def _face_pair(m, a, b):
    # A forward-facing bias or a cross connection takes precedence over
    # a gate's appearance. Independent drives and repeated balanced switch
    # controls on the same stage have an unambiguous free side.
    for i in (a, b):
        gate = m.gates[i]
        if gate in m.rails or any(p not in ("B", "G") for _, p in m.taps[gate]):
            return False
    return True


def _center(c, m, pos, forks):
    # Evaluate child forks before the fork containing their feeds. This
    # order works for both polarities without a global voltage reference.
    remaining = list(forks)
    while remaining:
        sinks = {f for a, b, f, pin in remaining}
        ready = [row for row in remaining if not set(row[:2]) & sinks]
        if not ready:
            return
        for a, b, f, pin in ready:
            remaining.remove((a, b, f, pin))
            if sum(f == t for _, _, t, _ in forks) != 1:
                continue
            side = -1 if m.types[a] in POS else 1
            if (pos[f][1] - pos[a][1]) * side <= 0:
                continue
            if f in m.gates and pin != _axis_pin(m, f):
                continue
            if f not in m.gates and m.types[f] not in SOURCE | PASSIVE:
                continue
            x = (_x(c, m, pos, a) + _x(c, m, pos, b)) / 2
            old = _x(c, m, pos, f)
            if abs(x-old) < c.options.grid_step:
                continue
            if f not in m.gates:
                if c.par.pin_pos(m.types[f], pos[f][2], pin)[0]:
                    continue
            # Do not tear the continuation of a straight stack away from
            # its established axis. A branching feeder is treated above.
            other, = set(m.vertical[f]) - {m.nodes[f][pin]}
            if other not in m.rails and any(j != f and j in m.vertical and
                    p not in ("B", "G") and len(m.taps[other]) == 2 and _x(c, m, pos, j) == old
                    for j, p in m.taps[other]):
                continue
            _move(c, m, pos, f, x)


def shared_stage(c, m, pl, forks, taps):
    """Recognize two child pairs which are fed by a parent pair.

    Both outputs must be shared, each by one member of each child.
    Reserve the middle for the actual facing control pins and their local
    bias groups. Mirror only the spacing, never the electrical assignment.
    """
    children = defaultdict(list)
    for a, b, host, p in forks:
        if host in m.gates and p == _axis_pin(m, host):
            children[host].append((a, b))
    original = dict(enumerate(shape(pl)))
    for u, v, root, root_pin in forks:
        if len(children[u]) != 1 or len(children[v]) != 1:
            continue
        left, right = children[u][0], children[v][0]
        row = left + right
        if (len(set(row + (u, v, root))) != 7 or
                len({(pl_y(pl, i), m.types[i]) for i in row}) != 1 or
                list(row) != sorted(row, key=lambda i: axis(m, pl, i))):
            continue
        outputs = {m.nodes[i][_axis_pin(m, i)] for i in left}
        if (outputs != {m.nodes[i][_axis_pin(m, i)] for i in right}
                or outputs & m.rails.keys() or
                {m.gates[i] for i in left} != {m.gates[i] for i in right}):
            continue
        loads = []
        for net in outputs:
            load = [(k, p) for k, p in m.taps[net] if m.types[k] in PASSIVE
                    and set(m.nodes[k].values()) & m.rails.keys()]
            if len(load) == 1:
                i, pin = load[0]
                if pl.pin_dir(i, pin) in ("north", "south"):
                    loads.append(i)
        if len(loads) != 2 or len({(pl_y(pl, i), m.types[i]) for i in loads}) != 1:
            continue
        loads.sort(key=lambda i: axis(m, pl, i))
        cx = geometry.snap(sum(axis(m, pl, i) for i in row) / 4)
        if abs(pl.pin_world(root, root_pin)[0]-cx) > c.options.halo:
            continue
        # Gate-to-conduction reach, not the symbol origin, sets the
        # minimum column pitch. The expanded pitch adds space for a bend.
        reach = max(abs(pl.pin_world(i, "G" if "G" in m.nodes[i] else "B")[0] -
                        axis(m, pl, i)) for i in row)
        gap = reach + c.options.halo + c.options.center_spacing
        for i in row:
            for j, p in m.taps[m.gates[i]]:
                if j in taps:
                    gap = max(gap, abs(pl.pin_world(j, p)[0] - cx) +
                              2*reach + c.options.center_spacing)
        gap = geometry.snap(gap)
        # A whole number of grid steps on each side keeps the midpoint
        # reachable without rounding a feed into an adjacent gate bend.
        radius = max(c.options.halo, c.options.cross_clearance, c.options.center_spacing)
        pitch = 2*c.options.grid_step*ceil((reach+radius)/c.options.grid_step)
        # A two-terminal cross-load needs room for the exits of both
        # differential outputs, including the formal signal landings.
        across = [i for i, pins in enumerate(m.nodes)
                  if m.types[i] in PASSIVE and set(pins.values()) == outputs]
        if len(across) > 1:
            continue
        for step in (pitch, 2*(reach+c.options.halo+c.options.edge_clearance)):
            for extent in (gap + step, gap):
                pos = {**original, **taps}
                for i, x in zip(row, (-gap-step, -gap, gap, gap+step)):
                    _move(c, m, pos, i, cx+x)
                for i, x in zip(loads, (-extent, extent)):
                    _move(c, m, pos, i, cx+x)
                if across:
                    i, = across
                    _, _, o = pos[i]
                    if any(pl.pin_dir(i, p) not in ("west", "east") for p in m.nodes[i]):
                        continue
                    first = loads[0]
                    contact = next(p for p, net in m.nodes[first].items() if net in outputs)
                    y = pl.pin_world(first, contact)[1]
                    sign = 1 if pl_y(pl, row[0]) > y else -1
                    y += sign * (c.options.halo + c.options.center_spacing)
                    pos[i] = cx, geometry.snap(y), o
                _center(c, m, pos, forks)
                if all(abs(_x(c, m, pos, i)-cx) < gap+step for i in (u, v)):
                    yield pos, len(taps), True


def crowded_controls(m, pl, paths, opts):
    """Return isolated control nets routed through both output tracks.

    Only a control spanning two different source groups can take an
    independent channel. Do not count a diode, an intentional cross-coupling
    or a control tied to an actual component on the load side.
    """
    horizontal = {n: [(min(a, b), max(a, b), y) for (a, y), (b, v) in runs if y == v]
                  for n, runs in paths}
    flagged = set()
    separation = max(opts.center_spacing, opts.cross_clearance)
    for gate in set(m.gates.values()) - m.rails.keys():
        taps = m.taps[gate]
        if len(taps) != 2 or any(p not in ("G", "B") for _, p in taps):
            continue
        (a, p), (b, q) = taps
        if a == b or m.types[a] != m.types[b]:
            continue
        source = _source(m, a)
        if m.nodes[a][source] == m.nodes[b][source]:
            continue
        d = _axis_pin(m, a)
        outs = {m.nodes[i][d] for i in (a, b)}
        if len(outs) < 2 or outs & m.rails.keys():
            continue
        y = pl.pin_world(a, p)[1]
        if y != pl.pin_world(b, q)[1]:
            continue
        sign = 1 if m.types[a] in POS else -1
        for x0, x1, h in horizontal.get(gate, ()):
            if (h-y)*sign <= 0:
                continue
            # Each output must run closely alongside the control for at
            # least a gate lead. A mere perpendicular crossing is harmless.
            if all(any(0 < abs(h-v) <= 3*separation and
                       min(x1, hi)-max(x0, lo) >= 3*separation
                       for lo, hi, v in horizontal.get(net, ())) for net in outs):
                flagged.add(gate)
    return flagged


def _drivers(c, m, pos, pair, padding, rise):
    """Pin-compatible sources, either polarity. Keep the symbol lead clear."""
    drivers = [_private_driver(m, i) for i in pair]
    if not all(drivers):
        return
    for i, sign, (j, pin, supply) in zip(pair, (-1, 1), drivers):
        _move(c, m, pos, i, _x(c, m, pos, i), int(sign > 0))
        x, y, o = pos[i]
        g = "G" if "G" in m.nodes[i] else "B"
        dx, dy = c.par.pin_pos(m.types[i], o, g)
        face = "north" if m.rails[supply] > 0 else "south"
        orient = geometry.direction(c.par, m.types[j], pin, face)
        sx, sy = c.par.pin_pos(m.types[j], orient, pin)
        pos[j] = (geometry.snap(x+dx+sign*padding-sx),
                  geometry.snap(y+dy+m.rails[supply]*rise-sy), orient)


def access_rows(m, pl, forks):
    """Exchangeable switch leaves, never the stems or stacked outputs.

    A row of identical pairs feeding independent one-terminal exits may
    alternate its two control phases. Neighboring gates then share local
    taps rather than crossing an entire branch before they can join.
    """
    rows = defaultdict(list)
    for a, b, f, pin in forks:
        controls = frozenset((m.gates[a], m.gates[b]))
        if controls & m.rails.keys():
            continue
        if not all(len(m.taps[m.nodes[i][_axis_pin(m, i)]]) == 1 for i in (a, b)):
            continue
        rows[pl_y(pl, a), m.types[a], controls].append((a, b))
    for (y, _, controls), pairs in rows.items():
        if len(pairs) < 2:
            continue
        members = {i for pair in pairs for i in pair}
        if (any(j not in members for net in controls for j, _ in m.taps[net])
                or any(pl_y(pl, j) == y and j not in members for j in m.gates)):
            continue
        pairs.sort(key=lambda pair: axis(m, pl, pair[0]))
        order = [axis(m, pl, i) for pair in pairs for i in pair]
        if all(x < z for x, z in zip(order, order[1:])):
            yield pairs


def switch_tiers(c, m, pl, forks):
    """Tile comparable pairs, not individual devices. Keep every leaf on
    the same stem and align each lower feed to its own child midpoint.
    """
    original = shape(pl)
    for pairs in access_rows(m, pl, forks):
        members = {i for pair in pairs for i in pair}
        low, hi = pairs[0][0], pairs[-1][1]
        reach = abs(axis(m, pl, low) -
                    pl.pin_world(low, "G" if "G" in m.nodes[low] else "B")[0])
        cx = geometry.snap((axis(m, pl, low) + axis(m, pl, hi)) / 2)
        gap = 2*(reach + c.options.halo + c.options.edge_clearance)
        for span in (2*(c.options.halo + c.options.center_spacing) + c.options.cross_clearance,
                     2*reach):
            pos = dict(enumerate(original))
            gate = m.gates[low]
            for k, pair in enumerate(pairs):
                mid = cx + (k-(len(pairs)-1)/2)*(gap+span)
                if (m.gates[pair[0]] == gate) != (k % 2 == 0):
                    pair = pair[::-1]
                for j, i in enumerate(pair):
                    _move(c, m, pos, i, mid + (j-.5)*span, j)
            _center(c, m, pos, forks)
            for a, b, f, p in forks:
                if a not in members and _face_pair(m, a, b):
                    for i, o in ((a, 0), (b, 1)):
                        _move(c, m, pos, i, _x(c, m, pos, i), o)
            yield pos, 0, False


def _ordered(m, before, trial, changed, exchangeable):
    for i in changed & m.gates.keys():
        for j in m.gates:
            if pl_y(before, j) != pl_y(before, i) or i == j or (i, j) in exchangeable:
                continue
            if ((axis(m, before, i) - axis(m, before, j)) *
                    (axis(m, trial, i) - axis(m, trial, j)) <= 0):
                return False
    return True


def _cost(m, pl, forks):
    penalty = 0
    for a, b, f, pin in forks:
        penalty += min(200, offset(m, pl, (a, b, f, pin)))
        if _face_pair(m, a, b):
            penalty += 76 * (int(pl.orient[a] != 0) + int(pl.orient[b] != 1))
        for i in (a, b):
            drv = _private_driver(m, i)
            if drv:
                x, y = pl.pin_world(i, "G" if "G" in m.nodes[i] else "B")
                u, v = pl.pin_world(*drv[:2])
                penalty += .5*(abs(x-u)+abs(y-v))
                if (u-axis(m, pl, i))*(1 if i == a else -1) >= 0:
                    penalty += 108
    return penalty


def _port_group(m, pl, i):
    """A translated accessory must agree with every facing host it serves.

    A centered tail or two-host tee may be close to either arm individually.
    Never try to line it up with just one device of that pair.
    """
    axes = []
    for pin, net in m.nodes[i].items():
        if net in m.rails:
            continue
        direction = pl.pin_dir(i, pin)
        dim, sign, opposite = {
            "west": (0, -1, "east"), "east": (0, 1, "west"),
            "north": (1, -1, "south"), "south": (1, 1, "north"),
        }[direction]
        at = pl.pin_world(i, pin)
        for j, p in m.taps[net]:
            if j not in m.gates or pl.pin_dir(j, p) != opposite:
                continue
            target = pl.pin_world(j, p)
            distance = sign * (target[dim] - at[dim])
            if 28 <= distance <= 160:
                axes.append((dim, target[1-dim] - at[1-dim]))
    if len(set(axes)) != 1:
        return None
    dim, delta = axes[0]
    if not 0 < abs(delta) <= 52:
        return None
    return (0, geometry.snap(delta)) if not dim else (geometry.snap(delta), 0)


def paired_taps(m, pl):
    """Commit facing loads and series interfaces as a coordinated set."""
    changes = {}
    for i, t in enumerate(m.types):
        if t not in PASSIVE | SOURCE:
            continue
        offset = _port_group(m, pl, i)
        if offset:
            x, y = pl.pos_of(i)
            changes[i] = (x+offset[0], y+offset[1], pl.orient[i])
    # A shared junction with another passive part is already a useful
    # straight run. Keep its axis when translating the external group.
    for i in list(changes):
        for p, n in m.nodes[i].items():
            if n in m.rails:
                continue
            for j, q in m.taps[n]:
                if j == i or j in m.gates:
                    continue
                x, y = pl.pin_world(i, p)
                u, v = pl.pin_world(j, q)
                if abs(x-u)+abs(y-v) > 120:
                    continue
                dim = 1 if pl.pin_dir(i, p) in ("east", "west") else 0
                if (x, y)[dim] != (u, v)[dim]:
                    continue
                if j not in changes or (changes[i][dim]-pl.pos_of(i)[dim] !=
                                        changes[j][dim]-pl.pos_of(j)[dim]):
                    changes.pop(i, None)
                    break
            if i not in changes:
                break
    return changes


def anchored_sources(c, m, pl, fork):
    """Move a small input stage as a unit when aligned sources need room."""
    from .bridge_lanes import _bounds, openings

    a, b, f, p = fork
    drivers = [_private_driver(m, i) for i in (a, b)]
    if not all(drivers):
        return
    original = dict(enumerate(shape(pl)))
    halo = c.options.halo
    boxes = {i: _bounds(c.par, m.types[i], pt, halo) for i, pt in original.items()}
    for span, lift in ((56, 26), (26, 56)):
        pos = original.copy()
        _center(c, m, pos, [fork])
        _drivers(c, m, pos, (a, b), span, lift)
        inside = {a, b, f, drivers[0][0], drivers[1][0]}
        change = {i: pos[i] for i in inside}
        for trial in openings(c.par, m, boxes, change, halo):
            if trial[a][1] == pos[a][1]:
                yield {**original, **trial}


def _shapes(c, m, pl, forks):
    original = dict(enumerate(shape(pl)))
    taps = paired_taps(m, pl)
    if len(taps) > 1:
        yield {**original, **taps}, len(taps), False
    if not forks:
        return
    for fork in forks:
        for pos in anchored_sources(c, m, pl, fork):
            yield pos, 0, False
    yield from switch_tiers(c, m, pl, forks)
    yield from shared_stage(c, m, pl, forks, taps)
    for center, faces in ((True, True), (True, False), (False, True)):
        pos = original.copy()
        if center:
            _center(c, m, pos, forks)
        for a, b, f, pin in forks:
            if faces and _face_pair(m, a, b):
                for i, o in ((a, 0), (b, 1)):
                    _move(c, m, pos, i, _x(c, m, pos, i), o)
        yield pos, 0, False
        if len(taps) > 1 and not taps.keys() & {i for i in pos if pos[i] != original[i]}:
            yield {**pos, **taps}, len(taps), False


def choices(c, m, pl, deadline):
    """Bounded complete level moves. No name, model number or corpus data."""
    if perf_counter() >= deadline:
        return
    forks = list(feeds(m, pl))
    original = shape(pl)
    seen = {original}
    exchangeable = {(i, j) for pairs in access_rows(m, pl, forks)
                     for a, b in pairs for i, j in ((a, b), (b, a))}
    old = _cost(m, pl, forks)
    for pos, taps, bank in _shapes(c, m, pl, forks):
        if deadline <= perf_counter() or len(seen) > 20:
            return
        key = tuple(pos.values())
        if key in seen or len({p[:2] for p in key}) != len(key):
            continue
        seen.add(key)
        changed = {i for i, item in enumerate(key) if item != original[i]}
        trial = geometry.placement(c.par, c.comps, pos)
        if not _ordered(m, pl, trial, changed, exchangeable) or not preserves_axes(m, pl, trial):
            continue
        gain = old - _cost(m, trial, forks) + 48*taps
        if gain >= 18 or (bank and gain >= 0):
            # Give a shared level a chance to route. Its rank does not
            # confer any credit at selection time: it must earn its place
            # through measurable axis, lead or trace improvements.
            yield (-260 if bank else -min(260, 2*gain)), gain * 2, trial

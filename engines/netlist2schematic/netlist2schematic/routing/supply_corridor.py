"""Pull a returning signal tree inside the original supply terminals.

Only new candidate drawings participate. A trial keeps every true pin, fixed
escape and locally connected part. A narrow horizontal channel may grow once
between intact rows. Native validation is the commit point for both changes.
"""
from __future__ import annotations

from copy import copy
from math import ceil
from time import perf_counter

from netlist2schematic.postprocess.route_tradeoff import crossing_identities, crossing_spacing
from netlist2schematic.postprocess.simplify_routes import (
    _anchors, _covers_fixed, _cycle_rank, _trim_tails, _wire_metrics,
)
from netlist2schematic.routing.corridor_graph import reconnect
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import (
    EPS, build_scene, canonical_topology, check_deadline,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, _verify


VERSION = 'interior-tree-v2'
MAX_ATTEMPTS = 7
MAX_SECONDS = .22


def _limits(par, nets, placement, index, *, scene=None, deadline=None):
    """Use native lead tips. A fixed stub is a cheap prefilter before scene construction."""
    upper, lower, grounds = [], [], []
    negative_tips = []
    if scene:
        for record in scene.negative_connections:
            check_deadline(deadline, 'supply_corridor_limits')
            negative_tips.append(record['anchor'][1])
    for net, members in nets.items():
        check_deadline(deadline, 'supply_corridor_limits')
        symbol = par.power_marker_sym(net)
        if not symbol:
            continue
        if symbol == 'vdd-port':
            levels = upper
        elif symbol == 'vee-port' and negative_tips:
            continue
        elif symbol == 'vee-port' or net.casefold().rstrip('!') == 'vss':
            levels = lower
        else:
            levels = grounds
        for c, pin in members:
            check_deadline(deadline, 'supply_corridor_limits')
            levels.append(placement.pin_world(index[c], pin)[1])
    limits = {}
    if upper:
        limits[-1] = min(upper) - par.STUB_LEN
    bottom = negative_tips + [y + par.STUB_LEN for y in lower]
    if bottom:
        limits[1] = max(bottom)
    elif grounds:
        limits[1] = max(grounds) + par.STUB_LEN
    return limits


def _excursions(routes, limits, deadline=None):
    work = []
    for net, lines in routes:
        check_deadline(deadline, 'supply_corridor_excursions')
        for sign, edge in limits.items():
            width = 0
            for i, (a, b) in enumerate(lines):
                if not i % 64:
                    check_deadline(deadline, 'supply_corridor_excursions')
                if a[1] == b[1] and (a[1] - edge) * sign > EPS:
                    width += abs(a[0] - b[0])
            if width:
                work.append((-width, sign, net))
    return sorted(work)


def _cut(scene, net, segments, sign, edge, deadline):
    anchors = _anchors(scene, net)
    # A peripheral terminal needs its wire. Never fold that terminal back.
    if any((p[1] - edge) * sign > EPS for p in anchors):
        return None
    remaining = [(a, b) for a, b in segments
                 if a[1] != b[1] or (a[1] - edge) * sign <= EPS]
    if len(remaining) == len(segments):
        return None
    forest = _trim_tails(scene, net, remaining, deadline)
    graph = canonical_topology(forest, anchors, deadline)['adjacency']
    pending = set(graph) | anchors
    islands = []
    while pending:
        check_deadline(deadline, 'supply_corridor_components')
        start = min(pending)
        todo, component = [start], {start}
        while todo:
            for p in graph.get(todo.pop(), ()):
                if p not in component:
                    component.add(p)
                    todo.append(p)
        pending -= component
        if not component.intersection(anchors):
            return None
        islands.append(component)
    # A redundant exterior loop is not a disconnected tree to repair.
    if 2 <= len(islands) <= 10:
        return forest, islands
    return None


def _gap(scene, routes, sign, deadline=None):
    """An empty cut through only extendible vertical signal segments."""
    blocked = [(b, d) for _, (_, b, _, d) in scene.body_rects + scene.marker_rects]
    blocked.extend((min(a[1], b[1]), max(a[1], b[1]))
                   for lines in scene.fixed_segments.values() for a, b in lines)
    ys = {y for interval in blocked for y in interval}
    ys.update(p[1] for _, lines in routes for segment in lines for p in segment)
    ordered = sorted(ys, reverse=sign == 1)
    options = scene.options
    start = None
    candidates = []
    for a, b in zip(ordered, ordered[1:]):
        check_deadline(deadline, 'supply_corridor_seam')
        middle = (a + b) / 2
        if start is not None and abs(middle - start) > 8 * options.cross_clearance:
            break
        if any(lo <= middle <= hi for lo, hi in blocked):
            continue
        if not (any(box[1] > middle for _, box in scene.body_rects) and
                any(box[3] < middle for _, box in scene.body_rects)):
            continue
        if start is None:
            start = middle
        candidates.append((abs(b - a), middle))
    if not candidates:
        return None
    width, middle = max(candidates, key=lambda pair: pair[0])
    # One side needs track spacing, the other may be a junction.
    step = options.grid_step
    required = options.center_spacing + options.cross_clearance
    extra = ceil((required - width) / step) * step
    if 0 < extra <= 2 * options.center_spacing:
        return middle, extra
    return None


def _open_channel(placement, routes, gap, *, stagger=None):
    """Open a seam without changing any local pin geometry.

    A detached bend between two rows may stay against the outside row.
    In that second proposal only, move that bend's inner leg instead of
    translating every bend across the seam. Verify the entire graph later.
    """
    if (not hasattr(placement, 'row_y') or getattr(placement, 'fixed', None) or
            getattr(placement, 'fixed_cells', None)):
        return None
    line, extra = gap
    pivot = line
    if stagger is not None:
        scene, net, sign = stagger
        clearance = scene.options.cross_clearance
        step = scene.options.grid_step
        # Use one inward-positive frame for a top and a bottom channel.
        inside = -sign
        free = [a[1]*inside for name, segments in routes if name != net
                for a, b in segments if a[1] == b[1] and
                0 < inside*(a[1]-line) <= clearance]
        if not free:
            return None
        inward = [v*inside for _, box in scene.body_rects for v in (box[1], box[3])]
        inward.extend(p[1]*inside for lines in scene.fixed_segments.values()
                      for edge in lines for p in edge)
        stop = min((v for v in inward if v > inside*line), default=None)
        if stop is None:
            return None
        extra = max(extra, ceil((max(free)+clearance-stop)/step)*step)
        if extra > 2*clearance:
            return None
        pivot = inside*(max(free)+step/4)

    def shift(p, cutoff=line):
        return (p[0], p[1] + extra) if p[1] > cutoff else tuple(p)

    trial = copy(placement)
    trial.row_y = [y + extra if y > line else y for y in placement.row_y]
    # Never split an offset attachment from its row. If the logical axis and
    # the actual device straddle this seam, the trial must be discarded.
    if any(trial.pos_of(i) != shift(placement.pos_of(i)) for i in range(len(placement.comps))):
        return None
    adjusted = []
    for name, lines in routes:
        cut = line if stagger is None or name == net else pivot
        adjusted.append((name, [(shift(a, cut), shift(b, cut)) for a, b in lines]))
    return trial, adjusted, (line, extra)


def _benefit(old, new, width, options, initial):
    """Use the real total after paying for every elongated vertical wire."""
    saved = old['wirelength'] - new['wirelength']
    bends = new['bends'] - old['bends']
    added = new['crossings'] - old['crossings']
    if saved < -EPS or bends > 1 or new['crossings'] - initial > 2:
        return False
    if bends > 0 and saved < 8 * options.cross_clearance:
        return False
    if added > 1 and saved < 2 * options.cross_clearance:
        return False
    # The removed exterior span has value even for a nearly equal length path.
    credit = min(12 * options.cross_clearance, width * .5)
    return (saved + credit > max(0, added) * options.crossing_cost * .4 +
            bends * options.bend_cost + EPS)


def _outside(topologies, supplies, limits, deadline):
    """Measure horizontal exposure independently for each net and each boundary."""
    spans = {}
    for name, topology in topologies.items():
        if name in supplies:
            continue
        for i, (a, b) in enumerate(topology['runs']):
            if i % 64 == 0:
                check_deadline(deadline, 'supply_corridor_exposure')
            if a[1] != b[1]:
                continue
            for side, y in limits.items():
                if side * (a[1] - y) > EPS:
                    key = name, side
                    spans[key] = spans.get(key, 0) + abs(a[0]-b[0])
    return spans


def _attempt(par, nets, pl, index, routes, scene, net, sign, width, limits, before,
             initial, deadline, *, unshifted=None):
    table = dict(routes)
    pieces = _cut(scene, net, table[net], sign, limits[sign], deadline)
    if not pieces:
        return None
    forest, islands = pieces
    topologies = {other: canonical_topology(lines, scene.all_pins.get(other, ()), deadline)
                  for other, lines in routes}
    crosses = crossing_identities(topologies, scene.power_nets, deadline)
    ceiling = (_wire_metrics(table[net], deadline)[0] - _wire_metrics(forest, deadline)[0]
               + 2 * scene.options.crossing_cost)
    trial = reconnect(scene, net, table, limits, forest, islands, topologies, crosses,
                      ceiling, deadline)
    if trial is None or _cycle_rank(trial, deadline) or not _covers_fixed(scene, net, trial, deadline):
        return None
    table[net] = trial
    try:
        adjusted, metrics, analysis = _verify(par, nets, pl, index, list(table.items()),
                                              scene, deadline=deadline)
    except RoutingValidationError:
        return None
    if not _benefit(before, metrics, width, scene.options, initial):
        return None
    after = crossing_identities(analysis['topologies'], scene.power_nets, deadline)
    if unshifted is not None:
        # The graph search must see the opened channel. The spacing audit
        # must also charge crossings moved by opening it, on *every* net.
        original_scene, original_routes, original_limits = unshifted
        original = {name: canonical_topology(lines, original_scene.all_pins.get(name, ()), deadline)
                    for name, lines in original_routes}
        # A shifted tap can leave another horizontal run outside. Don't pay
        # for one rescued net by creating an outing on a different boundary.
        old_spans = _outside(original, original_scene.power_nets, original_limits, deadline)
        new_spans = _outside(analysis['topologies'], scene.power_nets, limits, deadline)
        if any(span > old_spans.get(key, 0) + EPS for key, span in new_spans.items()):
            return None
        crosses = crossing_identities(original, original_scene.power_nets, deadline)
    density = crossing_spacing(crosses, after, 2 * scene.options.cross_clearance, deadline)
    if density['conflict'] is not None:
        return None
    from netlist2schematic.rendering.formal_svg import has_nearby_names
    check_deadline(deadline, 'supply_corridor_labels')
    if not has_nearby_names(scene, pl, adjusted, net, deadline):
        return None
    check_deadline(deadline, 'supply_corridor_commit')
    return adjusted, metrics


def refine_candidate(par, nets, pl, index, result, options, seconds, *, allow_gap=True):
    """Return only complete, independently checked proposals within a shared budget."""
    started = perf_counter()
    deadline = started + min(seconds, MAX_SECONDS)
    routes, metrics, validation = result
    if (seconds <= 0 or not validation.get('valid') or not hasattr(par, 'power_marker_sym')
            or getattr(pl, 'power_connections', None) is not None):
        return pl, result, None
    report = dict(version=VERSION, before=metrics, changes=[], attempts=0,
                  stop_reason='examined', budget_seconds=min(seconds, MAX_SECONDS))
    initial = metrics['crossings']
    try:
        limits = _limits(par, nets, pl, index, deadline=deadline)
        work = _excursions(routes, limits, deadline)
        if not work:
            return pl, result, None
        scene = build_scene(par, nets, pl, index, options=options, deadline=deadline)
        if scene.power_connections is not None or scene.options.grid_step != 2:
            return pl, result, None
        if scene.negative_connections:
            # VEE can exit sideways or around its owner. Recheck before spending
            # any trial on a signal still inside the actual downward contacts.
            limits = _limits(par, nets, pl, index, scene=scene, deadline=deadline)
            work = _excursions(routes, limits, deadline)
            if not work:
                return pl, result, None
        opened = False
        shifted = set()
        for negative_width, sign, net in work[:MAX_ATTEMPTS]:
            check_deadline(deadline, 'supply_corridor')
            width = -negative_width
            if net not in scene.pins or width < 5 * scene.options.cross_clearance:
                continue
            for mode in ('fixed', 'open', 'stagger'):
                stretch = mode != 'fixed'
                if report['attempts'] >= MAX_ATTEMPTS:
                    report['stop_reason'] = 'trial_limit'
                    break
                gap = None
                candidate, lines, context, bounds = pl, routes, scene, limits
                if stretch:
                    if not allow_gap or opened or (sign, mode) in shifted or scene.negative_connections:
                        continue
                    if width < 8 * scene.options.cross_clearance:
                        continue
                    shifted.add((sign, mode))
                    gap = _gap(scene, routes, sign, deadline)
                    if not gap:
                        continue
                    stagger = (scene, net, sign) if mode == 'stagger' else None
                    shifted_trial = _open_channel(pl, routes, gap, stagger=stagger)
                    if shifted_trial is None:
                        continue
                    candidate, lines, gap = shifted_trial
                    context = build_scene(par, nets, candidate, index, options=options,
                                          deadline=deadline)
                    if context.power_connections is not None:
                        continue
                    bounds = _limits(par, nets, candidate, index, scene=context, deadline=deadline)
                report['attempts'] += 1
                improved = _attempt(par, nets, candidate, index, lines, context, net,
                                    sign, width, bounds, metrics, initial, deadline,
                                    unshifted=(scene, routes, limits) if stretch else None)
                if improved is None:
                    continue
                routes, metrics = improved
                pl, scene, limits = candidate, context, bounds
                opened = opened or stretch
                result = (routes, metrics, validation)
                report['changes'].append(dict(net=net, side='top' if sign < 0 else 'bottom',
                                              gap=gap, mode=mode, removed_span=width, metrics=metrics))
                break
    except RoutingFailure as exc:
        if exc.diagnostics.get('reason') != 'quality_time_budget':
            raise
        report['stop_reason'] = 'time_budget'
    report.update(after=metrics, elapsed_seconds=round(perf_counter() - started, 6))
    return pl, result, report

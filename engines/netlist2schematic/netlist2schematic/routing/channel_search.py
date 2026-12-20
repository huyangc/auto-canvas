"""Choose a whole route at synthesis time before selecting or cleaning layouts."""
from dataclasses import asdict, replace
from time import perf_counter

from netlist2schematic.postprocess.route_tradeoff import crossing_identities
from netlist2schematic.routing.interior import deepened, enabled, far_tracks, moved_return, plan
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import (
    build_scene, canonical_topology, check_deadline,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, _verify


def _crowding(result, scene, deadline):
    topologies = {net: canonical_topology(lines, deadline=deadline) for net, lines in result[0]}
    xs = sorted(p for _, _, p in crossing_identities(topologies, scene.power_nets, deadline))
    limit = 2 * scene.options.cross_clearance
    total = 0
    for i, (x, y) in enumerate(xs):
        check_deadline(deadline, 'channel_density')
        for j in range(i + 1, len(xs)):
            a, b = xs[j]
            if a - x >= limit:
                break
            total += abs(b - y) < limit
    return total


def merit(base, trial, old, new, options, released=0, *, provisional=False):
    """Prefer material clearance improvements without creating a different long loop."""
    saved = base['wirelength'] - trial['wirelength']
    turns = trial['bends'] - base['bends']
    hits = trial['crossings'] - base['crossings']
    clearance = options.cross_clearance
    interior = old[0] - new[0]
    sides = old[1] - new[1]
    removed = interior + sides
    # Require a significant improvement in the signal itself, even if it
    # also opens an opportunity to consolidate several supply terminals.
    # A short return can obstruct supply access. Measure
    # its own saving even if the other side still has a longer run.
    access_gain = (released > 0 and turns <= 1 and hits <= 2
                   and saved >= .5 * options.crossing_cost * max(1, hits))
    if (interior < 0 or sides < -clearance or removed < 6 * clearance or
            (removed < 16 * clearance and removed < sum(old) / 2 and hits >= -2
             and not access_gain)):
        return 0.
    # A shared supply run may need a slightly wider interior cut. Pay
    # for extra approach length only if all upper/lower returns disappear,
    # the channel releases multiple supply contacts and turns decrease.
    shared = released >= 2 and not new[0] and turns < 0
    premium = min((6 if hits < -1 else 4) * clearance, base['wirelength'] * .025)
    if shared:
        premium = min(12 * clearance, base['wirelength'] * .04, removed * .4)
    # Before the common simplifier, an otherwise competitive proposal
    # can still contain small jogs. The final test gives no such allowance.
    allowance = 2 if provisional else 0
    if saved < -premium or turns > allowance + (4 if hits < -1 else 2):
        return 0.
    # A single through track may pass several upright stacks. It has
    # to pay for every crossing in avoided perimeter distance, preserve
    # or improve bends and length and free real supply access.
    through = (released > 0 and saved > 0 and turns <= 0
               and hits <= base['crossings'] // 4 and interior >= hits * options.crossing_cost
               and 3 * new[0] <= old[0])
    # Long excursions on more than one edge of the drawing can isolate
    # whole branches. Allow a clean internal trunk only when it eliminates
    # *all* exterior exposure, saves at least twice the price per crossing,
    # removes a fifth of the wire and adds no turns. Both comparisons also
    # independently reject extra crossing clusters and deeper local loops.
    wraps = (0 < hits <= base['crossings'] and turns <= 0 and not any(new)
             and old[0] > 0 and old[1] > 0 and saved >= base['wirelength'] / 5
             and saved >= 2 * hits * max(options.crossing_cost, 10 * clearance))
    if not (through or wraps):
        if hits > max(3 if shared else 2, base['crossings'] // 5):
            return 0.
        if hits > 2 and not shared and (turns > -3 or saved < hits * clearance * 4):
            return 0.
    if hits > 0 and not base['crossings'] and not shared:
        if turns > allowance or (saved < 0 and not provisional):
            return 0.
        if hits > 1 and (released <= 0 or saved < 12 * clearance):
            return 0.
    clear = 5 * clearance if old[0] and not new[0] else 0.
    access = max(-3, min(3, released)) * 3 * clearance
    return (saved + clear + access + .65 * interior + .35 * sides
            - hits * .65 * options.crossing_cost - turns * 1.5 * options.bend_cost)


def _search(par, nets, pl, index, scene, board, seeds, order, deadline):
    # Both orders start at the same immutable data, including mandatory
    # passive paths. No edge, congestion or tree from the other order leaks.
    for _ in range(2):
        paths, failed = board.route(order, deadline, seeds=seeds)
        if paths is not None:
            try:
                return _verify(par, nets, pl, index, paths, scene, deadline)
            except RoutingValidationError:
                return None
        if order[0] == failed:
            return None
        order.remove(failed)
        order.insert(0, failed)


def _choices(par, nets, pl, index, scene, region, seeds, compose, deadline, board, *, local_done):
    from netlist2schematic.plugins.composition.signal_slot import demand, separated, slots
    from netlist2schematic.plugins.composition.tracks import Tracks, track_order

    first = track_order(scene, False, seeds)
    if not first:
        return

    def columns():
        def breadth(net):
            cuts = [p.escape[0] for p in scene.pins[net]]
            return max(cuts) - min(cuts)
        # Solve short upright connections first. Wider trees can use the
        # free segments on either side of a completed stack.
        full = replace(region, columns_first=True)
        dense = Tracks(scene, interior=full, landings=True)
        return pl, scene, dense, sorted(first, key=breadth), 'columns', 0

    fixed_leads = scene.power_connections is not None
    if fixed_leads:
        # With fixed bends, local trees must find their way out before
        # the longer columns take the clearance around marker entries.
        yield pl, scene, board, first.copy(), 'local', 0
        yield columns()
    elif not compose:
        yield columns()
        if not local_done:
            yield pl, scene, board, first.copy(), 'local', 0

    allow_space = (compose and scene.power_connections is None
                   and not seeds and not getattr(pl, 'passive_module_guides', None)
                   and not getattr(pl, 'passive_local_offsets', None)
                   and not any(c.get('fixed') for c in pl.comps))
    if allow_space:
        for placed, gap in slots(pl, scene, region, deadline):
            trial = build_scene(par, nets, placed, index, options=scene.options, deadline=deadline)
            raised = plan(par, trial, deadline)
            if raised:
                shifted = Tracks(trial, interior=raised, landings=True)
                if shifted.n <= trial.options.max_nodes:
                    yield placed, trial, shifted, track_order(trial, False), 'channel', gap
    for request in demand(pl, scene, region, seeds, allow_space, deadline):
        check_deadline(deadline, 'allocate_lane')
        piece = separated(pl, request.cut, request.gap)
        local = (scene if piece is pl else build_scene(
            par, nets, piece, index, options=scene.options, deadline=deadline))
        band = plan(par, local, deadline)
        if band is None or not band.upper <= request.y <= band.lower:
            continue
        spine = Tracks(local, interior=band, landings=True, preferred=request)
        if spine.n <= local.options.max_nodes:
            # The reserved window also serves longer transverse trees.
            order = track_order(local, request.shared, seeds)
            order.remove(request.net)
            yield piece, local, spine, [request.net, *order], 'trunk', request.gap
    if compose and not fixed_leads:
        yield pl, scene, board, first.copy(), 'local', 0
        yield columns()
    second = track_order(scene, True, seeds)
    if second != first:
        yield pl, scene, board, second, 'spines', 0


def _boards(par, nets, pl, index, scene, region, seeds, compose, deadline, spans, groups):
    from netlist2schematic.plugins.composition.tracks import Tracks, track_order
    from netlist2schematic.routing.channel_window import windows

    board = Tracks(scene, interior=region, landings=True)
    if board.n > scene.options.max_nodes:
        return
    # If several nets compete for the same passage, or a transverse
    # channel spans most of the drawing, try a suitably sized opening
    # before spending all available time on the narrow, fixed board.
    # Explicit supply bends are bound to this exact placement.
    # Composition already tries single tracks in slots() and demand().
    # Give the two-track cut a turn before more single-track variants.
    offers = (windows(pl, index, scene, spans, seeds, groups, deadline, wide_first=compose)
              if scene.power_connections is None else iter(()))
    first = next(offers, None)
    local_done = False
    if first is not None:
        _piece, request, wide = first
        xs = [p.escape[0] for p in scene.pins[request.net]]
        reach = max(spans.get((request.net, side), 0) for side in (-1, 1))
        across = (not wide and max(xs) - min(xs) > (region.right - region.left) / 2
                  and reach >= 2 * scene.options.crossing_cost)
        if not compose and ((wide and request.shared) or across):
            if wide:
                # A* and this grid do not grow trees in the same order.
                # Try the original spacing once before opening a shared cut.
                order = track_order(scene, False, seeds)
                if order:
                    yield pl, scene, board, order, 'local', 0, seeds
                    local_done = True
            yield from _opened(par, nets, index, scene, seeds, deadline, first, across=across)
            first = None

    for proposal in _choices(par, nets, pl, index, scene, region, seeds, compose, deadline, board,
                             local_done=local_done):
        yield (*proposal, seeds)
    if first is not None:
        yield from _opened(par, nets, index, scene, seeds, deadline, first)
    for offer in offers:
        yield from _opened(par, nets, index, scene, seeds, deadline, offer)


def _opened(par, nets, index, scene, seeds, deadline, offer, *, across=False):
    from netlist2schematic.plugins.composition.tracks import Tracks, track_order
    from netlist2schematic.plugins.passive_skeleton.module_connections import complete_routes
    from netlist2schematic.plugins.preflight.placement_preflight import _static_faults

    piece, request, wide = offer
    faults = _static_faults(par, piece, nets, index, scene.options, deadline)
    if faults['count'] or faults['hard']:
        return
    trial = build_scene(par, nets, piece, index, options=scene.options, deadline=deadline)
    band = plan(par, trial, deadline)
    if not band or not band.upper <= request.y <= band.lower:
        return
    anchors = {}
    if getattr(piece, 'passive_module_guides', None):
        try:
            anchors = complete_routes(par, piece, nets, index, trial, deadline)
        except RoutingValidationError:
            return
    if anchors.keys() != seeds.keys():
        return
    order = track_order(trial, False, anchors)

    def span(net, axis=0):
        tips = [p.escape[axis] for p in trial.pins[net]]
        return max(tips) - min(tips)

    if not wide:
        if across:
            first = sorted(order, key=lambda n: span(n) - span(n, 1))
        else:
            first = track_order(trial, True, anchors)
            if anchors or len(trial.pins[request.net]) <= 3:
                first.remove(request.net)
                first.insert(0, request.net)
        trunk = Tracks(trial, interior=band, landings=True, preferred=request, transverse=across)
        if trunk.n <= trial.options.max_nodes:
            name = 'transverse' if across else 'window_trunk'
            yield piece, trial, trunk, first, name, request.gap, anchors

    board = Tracks(trial, interior=band, landings=True)
    if board.n <= trial.options.max_nodes:
        yield piece, trial, board, order, 'window_local', request.gap, anchors
        narrow = sorted(order, key=span)
        if narrow != order:
            yield piece, trial, board, narrow, 'window_columns', request.gap, anchors


def _settled(outside, base, trial, clearance):
    """Stop competing for time with verification on an already short return.

    The winner has passed the geometric and cost filters. Below the
    admission distance, a removed crossing can also pay for one corner.
    The independent comparison after both cleanups remains mandatory.
    """
    removed = max(0, base['crossings'] - trial['crossings'])
    return (max(outside) < 6 * clearance and trial['wirelength'] <= base['wirelength']
            and trial['bends'] <= base['bends'] + removed)


def race(par, nets, pl, index, primary, options, deadline, *, compose=False, groups=()):
    """Compare fresh trees. Skip extra searches at zero exterior cost."""
    if not enabled() or not primary[2].get('valid'):
        return pl, primary
    best, price, busy = primary, 0., None
    selected = pl
    seeds = {}
    started = perf_counter()
    stop = started + .9
    if deadline is not None:
        stop = min(stop, deadline - .02)
    if stop <= started:
        return pl, primary
    tried, winner, reason = 0, 'original', 'complete'
    added = 0
    try:
        scene = build_scene(par, nets, pl, index, options=options, deadline=stop)
        region = plan(par, scene, stop)
        if region is None:
            return pl, primary
        old, spans = region.exposure(primary[0], scene)
        after = old
        if max(old) < 6 * scene.options.cross_clearance:
            return pl, primary
        depths = far_tracks(primary[0], scene)
        blocked = region.obstructed(primary[0], scene, stop)
        if getattr(pl, 'passive_module_guides', None):
            from netlist2schematic.plugins.passive_skeleton.module_connections import complete_routes
            seeds = complete_routes(par, pl, nets, index, scene, deadline=stop)
        choices = _boards(par, nets, pl, index, scene, region, seeds, compose, stop, spans, groups)
        for layout, trial, board, order, kind, gap, anchors in choices:
            check_deadline(stop, 'channel_order')
            tried += 1
            solution = _search(par, nets, layout, index, trial, board, anchors, order.copy(), stop)
            if solution is None:
                continue
            routes, metrics, _ = solution
            outside, new_spans = board.interior.exposure(routes, trial)
            if moved_return(spans, new_spans, scene.options.cross_clearance):
                continue
            released = blocked - board.interior.obstructed(routes, trial, stop)
            value = merit(primary[1], metrics, old, outside, scene.options,
                          released, provisional=True) - .5 * gap
            if value <= price:
                continue
            if deepened(depths, far_tracks(routes, trial), scene.options.cross_clearance):
                continue
            if busy is None:
                busy = _crowding(primary, scene, stop)
            if _crowding(solution, trial, stop) > busy:
                continue
            check_deadline(stop, 'channel_selection')
            best, price, winner = solution, value, kind
            selected, after, added = layout, outside, gap
            if not any(outside) and metrics['crossings'] <= primary[1]['crossings']:
                break
            # Once below the original admission threshold, prefer reserving
            # time for final checks over starting another whole-board search.
            if _settled(outside, primary[1], metrics, scene.options.cross_clearance):
                reason = 'below_threshold'
                break
    except RoutingFailure as exc:
        if exc.diagnostics.get('reason') != 'quality_time_budget':
            raise
        if not tried:
            return pl, primary
        reason = 'time_budget'

    elapsed = perf_counter() - started
    audit = dict(method='route-generation-v1', selected=winner, orders=tried,
                 before=old, after=after, added_spacing=added,
                 stop_reason=reason, seconds=round(elapsed, 6))
    if best is primary:
        return pl, (primary[0], primary[1], dict(primary[2], channel_search=audit))
    validation = {
        'valid': True, 'router': 'channel-tracks-v1',
        'parameters': asdict(scene.options), 'signal_nets': len(scene.pins),
        'power_connections_checked': best[2]['power_connections_checked'],
        'violations': [], 'pushed_tracks': 0, 'postprocess_rejections': [],
        'channel_search': audit, 'primary_router': primary[2].get('router'),
        'routing_seconds': round(elapsed, 6),
    }
    return selected, (best[0], best[1], validation)

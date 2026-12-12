"""Input-pair refinement on an already organized active frame."""
from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
from itertools import product
from time import perf_counter

from netlist2schematic.common.retained_strategies import strategy_mode
from netlist2schematic.layout.column_pin_alignment import EPS, HPWL_RATIO, measure
from netlist2schematic.layout.series_alignment import _fixed_ids
from netlist2schematic.netlist.netlist_core import parse_netlist, terminal_nets
from netlist2schematic.plugins.columns.column_layout import preserves_columns
from netlist2schematic.plugins.layout_shared.branch_alignment import _grid_offset, _hpwl
from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
from netlist2schematic.recognition.transistor_topology import CHANNELS, CONTROLS, common_kind
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import build_scene, check_deadline


@dataclass(frozen=True)
class InputPair:
    members: tuple
    tail: str
    terminal: str


def _high_confidence_pair(struct):
    return common_kind(struct['kind']) == 'differential_pair' and struct.get('confidence') == 'high'


def confirmed_pairs(comps, nets, structs, ports, *, hidden_nets=()):
    """Require both visible port roles and exclusive electrical connectivity."""
    parts = {c['id']: c for c in comps}
    external = {p['net'] for p in ports if p['source'] == 'formal'}
    independent = {p['net'] for p in ports if p['source'] == 'formal'
                   and p['role'] == 'control' and len(nets.get(p['net'], ())) == 1}
    matches = [s['roles'] for s in structs if _high_confidence_pair(s)]
    cross = {n for s in structs if s['kind'] == 'cross_coupled' for n in s['devices']}
    result = []
    for roles in matches:
        a, b = roles['left'], roles['right']
        if len(roles['tail']) != 1:
            continue
        tail, = roles['tail']
        group = {a, b, tail}
        if len(group) != 3 or group & cross or not group <= parts.keys():
            continue
        if any(group.intersection([r['left'], r['right'], *r['tail']])
               for r in matches if r is not roles):
            continue
        symbol = parts[a]['symbol']
        if symbol not in CHANNELS or symbol != parts[b]['symbol']:
            continue
        drain, source = CHANNELS[symbol]
        control = CONTROLS[symbol]
        x, y, z = (parts[n]['nodes'] for n in (a, b, tail))
        gates = {x[control], y[control]}
        node = x[source]
        if node in hidden_nets or not gates.isdisjoint(hidden_nets):
            continue
        if (len(gates) != 2 or not gates <= independent or x[drain] == y[drain]
                or node != y[source] or node in external or len(nets[node]) != 3):
            continue
        terminals = [p for p, net in z.items() if net == node]
        if len(terminals) != 1:
            continue
        pin, = terminals
        if parts[tail]['symbol'] != 'current-source' and (
                parts[tail]['symbol'] != symbol or pin != drain):
            continue
        if set(nets[node]) == {(a, source), (b, source), (tail, pin)}:
            result.append(InputPair((a, b), tail, pin))
    return tuple(result)


def _axis_mode():
    return strategy_mode('NETLIST2SCHEMATIC_RSI_LOCAL_AXIS')


def input_pairs(path, cell, comps, nets, structs, *, devices=None):
    if not cell or _axis_mode() not in ('outward', 'centered') or not any(map(_high_confidence_pair, structs)):
        return ()
    from netlist2schematic.rendering.presentation import prepare_presentation
    ports = prepare_presentation(path, cell, comps, nets)['named_ports']
    if devices is None:
        devices = parse_netlist(path, cell=cell)
    # Symbol projection may omit MOS bulk, BJT substrate or supply pins.
    electrical = Counter(net for dev in devices.values() for net in terminal_nets(dev))
    hidden = {net for net, pins in nets.items() if electrical[net] != len(pins)}
    return confirmed_pairs(comps, nets, structs, ports, hidden_nets=hidden)


def _stack(root, index, edges):
    members = {root}
    while True:
        before = len(members)
        for edge in edges:
            a, b = index[edge['a']], index[edge['b']]
            if a in members or b in members:
                members.update((a, b))
        if before == len(members):
            return members


def _shift(trial, i, delta, step):
    target = trial.offset_x[i] + delta
    offset = _grid_offset(trial, i, target, step)
    if offset is None or abs(target - offset) > EPS:
        return False
    trial.offset_x[i] = offset
    return True


def _outward(pl, ordered, index, edges, fixed, step, fraction):
    trial = deepcopy(pl)
    if not hasattr(trial, 'offset_x'):
        trial.offset_x = [0.] * len(pl.comps)
    changed = False
    for i, direction in zip(ordered, ('west', 'east')):
        symbol = pl.comps[i]['symbol']
        control = CONTROLS[symbol]
        if pl.pin_dir(i, control) == direction:
            continue
        flipped = 1 - pl.orient[i]
        if i in fixed or flipped not in pl.allowed_orientations(i):
            return None
        trial.orient[i] = flipped
        if trial.pin_dir(i, control) != direction:
            return None
        changed = True
        drain = CHANNELS[symbol][0]
        dx = trial.pin_world(i, drain)[0] - pl.pin_world(i, drain)[0]
        # Either leave the real channel in place or share the mirror offset
        # with its stack. Never detach an aligned neighbour from the channel.
        if not _shift(trial, i, (fraction - 1) * dx, step):
            return None
        if fraction:
            for j in _stack(i, index, edges) - {i}:
                if j in fixed or j in ordered or not _shift(trial, j, fraction * dx, step):
                    return None
    return trial if changed else None


def _translations(options):
    # A mirrored input escape may just clip the adjacent gate. Only after
    # exhausting the stationary trials, slide both columns up to one lane.
    for k in range(1, 6):
        distance = k * options.grid_step
        if distance > options.center_spacing + EPS:
            break
        yield distance
        yield -distance


def _slide_stacks(pl, ordered, index, edges, fixed, step, dx):
    stacks = [_stack(i, index, edges) for i in ordered]
    if not stacks[0].isdisjoint(stacks[1]):
        return False
    moving = stacks[0] | stacks[1]
    return not (fixed & moving) and all(_shift(pl, i, dx, step) for i in moving)


def _keeps_straight_channels(par, before, after, nets, index, input_junction=(), deadline=None):
    # A fork may have no unique column edge. Preserve every existing vertical
    # join without assigning the other terminals to the same branch.
    for net, terminals in nets.items():
        check_deadline(deadline, 'local_axis_channels')
        if len(terminals) < 2 or par.power_marker_sym(net):
            continue
        # Only this confirmed three-way S/E midpoint is meant to change.
        # The opposite end of its tail still has full alignment protection.
        if len(terminals) == 3 and input_junction == frozenset(terminals):
            continue
        channels, moved = [], []
        for name, pin in terminals:
            check_deadline(deadline, 'local_axis_channels')
            i = index[name]
            # An ideal tail source or an attachment can be the other half
            # of a straight vertical connection just as a transistor can.
            if (pin not in CHANNELS.get(before.comps[i]['symbol'], ())
                    and before.pin_dir(i, pin) not in ('north', 'south')):
                continue
            x, tx = before.pin_world(i, pin)[0], after.pin_world(i, pin)[0]
            channels.append((x, tx))
            if x != tx:
                moved.append((x, tx))
        # Only joins incident to a moved channel can lose alignment.
        for (x, tx), (y, ty) in product(moved, channels):
            check_deadline(deadline, 'local_axis_channels')
            if abs(x-y) <= EPS and abs(tx-ty) > EPS:
                return False
    return True


def _guard(par, before, trial, nets, index, edges, hpwl, options, stop, pin_locked_pair=(),
           *, input_junction=()):
    if (not preserves_columns(before, trial, index, pin_locked_pair=pin_locked_pair) or
            (hasattr(trial, 'blocks_contiguous') and not trial.blocks_contiguous())):
        return 'column_guard'
    old = measure(before, index, edges)['relations']
    new = measure(trial, index, edges)['relations']
    if any(b['horizontal_error'] > a['horizontal_error'] + EPS for a, b in zip(old, new)):
        return 'aligned_join'
    if not _keeps_straight_channels(par, before, trial, nets, index, input_junction, stop):
        return 'direct_join'
    if _hpwl(par, trial, nets, index) > hpwl * HPWL_RATIO + EPS:
        return 'length_guard'
    faults = _static_faults(par, trial, nets, index, options, stop)
    if faults['hard'] or faults['count']:
        return 'static_geometry'
    # Fixed strokes may have legal spacing yet block a neighbouring multi-pin
    # net's first turn. This is the router's vertex predicate, not a search.
    scene = build_scene(par, nets, trial, index, options=options, deadline=stop)
    check_deadline(stop, 'local_axis_escapes')
    occupied = scene.prepare_occupied(scene.fixed_segments)
    check_deadline(stop, 'local_axis_escapes')
    occupied.prepare_search(scene)
    for net, pins in scene.pins.items():
        check_deadline(stop, 'local_axis_escapes')
        if len(pins) < 2:
            continue
        for pin in pins:
            check_deadline(stop, 'local_axis_escapes')
            if not scene.vertex_check(net, pin.escape, occupied)[0]:
                return 'blocked_escape'
    return None


def _center_tail(pl, pair, ordered, index, fixed, step):
    """Move only the terminal of the dedicated tail towards the actual S/E midpoint."""
    if pair.tail not in index:
        return None, 'not_in_frame'
    t = index[pair.tail]
    if t in fixed:
        return None, 'fixed_tail'
    symbol = pl.comps[ordered[0]]['symbol']
    source = CHANNELS[symbol][1]
    down = symbol in ('nmos', 'npn')
    toward, back = ('south', 'north') if down else ('north', 'south')
    if (any(pl.pin_dir(i, source) != toward for i in ordered)
            or pl.pin_dir(t, pair.terminal) != back):
        return None, 'ports_not_facing'
    x, y = pl.pin_world(t, pair.terminal)
    ends = [pl.pin_world(i, source) for i in ordered]
    if any((y-sy if down else sy-y) <= EPS for _, sy in ends):
        return None, 'tail_order'
    midpoint = sum(px for px, _ in ends) / 2
    trial = deepcopy(pl)
    if not hasattr(trial, 'offset_x'):
        trial.offset_x = [0.] * len(pl.comps)
    dx = _grid_offset(trial, t, trial.offset_x[t]+midpoint-x, step)
    if dx is None:
        return None, 'bounds'
    trial.offset_x[t] = dx
    after = trial.pin_world(t, pair.terminal)[0]
    if abs(midpoint-after) >= abs(midpoint-x)-EPS:
        return None, 'no_gain'
    return trial, dict(kind='tail_center', target=midpoint, from_x=x, to_x=after)


def refine(par, pl, nets, index, pairs, alignment, options, stop, limit):
    """Spend the remaining local quota. Publish only completed trial copies."""
    start = perf_counter()
    edges = alignment.get('relations', ())
    fixed = _fixed_ids(pl, pl.comps)
    hpwl = _hpwl(par, pl, nets, index)
    current = pl
    centered = _axis_mode() == 'centered'
    report = dict(version=4, centered=centered, trials=0, pairs=[], stop_reason='finished')
    alignment['local_axis'] = report
    try:
        for pair in pairs:
            record = dict(members=list(pair.members), tail=pair.tail, rejected=[], actions=[])
            report['pairs'].append(record)
            if not set(pair.members) <= index.keys():
                record['skip'] = 'missing_members'
                continue
            ordered = sorted((index[n] for n in pair.members), key=current.pos_of)
            a, b = ordered
            if current.cell_of[a][0] != current.cell_of[b][0]:
                record['skip'] = 'different_rows'
                continue
            symbol = pl.comps[a]['symbol']
            pin = CONTROLS[symbol]
            source = CHANNELS[symbol][1]
            junction = frozenset([(name, source) for name in pair.members] + [(pair.tail, pair.terminal)])
            record['before'] = [current.pin_dir(i, pin) for i in ordered]
            proposals = []
            if record['before'] != ['west', 'east']:
                proposals = [(0., 0.), (.5, 0.), (1., 0.)]
                proposals.extend((0., dx) for dx in _translations(options))
            for fraction, slide in proposals:
                if slide and 'static_geometry' not in record['rejected']:
                    break
                if perf_counter() >= stop or report['trials'] >= limit:
                    report['stop_reason'] = 'local_budget'
                    break
                report['trials'] += 1
                trial = _outward(current, ordered, index, edges, fixed, options.grid_step, fraction)
                if trial is not None and slide and not _slide_stacks(
                        trial, ordered, index, edges, fixed, options.grid_step, slide):
                    trial = None
                reason = 'fixed_or_bounds' if trial is None else _guard(
                    par, current, trial, nets, index, edges, hpwl, options, stop,
                    pin_locked_pair=pair.members if fraction == 0 else ())
                if perf_counter() >= stop:
                    report['stop_reason'] = 'local_budget'
                    break
                if reason:
                    record['rejected'].append(reason)
                    continue
                record['actions'].append(dict(kind='outward', stack_fraction=fraction, translation=slide,
                    origin_span_before=current.pos_of(b)[0]-current.pos_of(a)[0],
                    origin_span_after=trial.pos_of(b)[0]-trial.pos_of(a)[0],
                    moved=[n for n, i in index.items() if trial.pos_of(i) != current.pos_of(i)]))
                current = trial
                break
            if not centered:
                continue
            if report['trials'] >= limit or perf_counter() >= stop:
                report['stop_reason'] = 'local_budget'
                break
            report['trials'] += 1
            trial, action = _center_tail(current, pair, ordered, index, fixed, options.grid_step)
            if trial is None:
                record['tail_skip'] = action
                continue
            reason = _guard(par, current, trial, nets, index, edges, hpwl, options, stop,
                            input_junction=junction)
            if perf_counter() >= stop:
                report['stop_reason'] = 'local_budget'
                break
            if reason:
                record['tail_skip'] = reason
                continue
            record['actions'].append(action)
            current = trial
    except RoutingFailure as exc:
        if exc.diagnostics.get('reason') != 'quality_time_budget':
            raise
        report['stop_reason'] = 'local_budget'
    report['elapsed_seconds'] = round(perf_counter() - start, 6)
    alignment['trials'] += report['trials']
    alignment['current'] = measure(current, index, edges)
    return current

"""Keep a real conduction fork near the branch interval it supplies.

This is a layout relation, not a new functional label or electrical edge.
Leaves keep their existing owners and columns. A shared supply/control net
alone cannot create a fork, and intersecting relations never form a rigid union.
"""
from collections import defaultdict
from time import perf_counter

from ...common.retained_strategies import strategy_mode

FLAG = 'NETLIST2SCHEMATIC_RSI_FORK_DOMAINS'
VERSION = 'conduction-fork-domains-v1'
PINS = {'nmos': ('D', 'S'), 'pmos': ('D', 'S'),
        'npn': ('C', 'E'), 'pnp': ('C', 'E')}


def build(par, pl, comps, index, plan):
    if strategy_mode(FLAG) != 'port-intervals':
        return []
    terminals = defaultdict(list)
    lane_of = {n: lane for lane in plan['lanes'] for n in lane['members']}
    for comp in comps:
        for role, pin in enumerate(PINS.get(comp['symbol'], ())):
            net = comp['nodes'][pin]
            if not par.power_marker_sym(net):
                terminals[net].append((comp['id'], pin, role))
    result = []
    for net, pins in sorted(terminals.items()):
        if len({n for n, _, _ in pins}) != len(pins):
            continue  # D/S-tied devices and cycles are not forks.
        for stem_role in (0, 1):
            stems = [p for p in pins if p[2] == stem_role]
            branches = [p for p in pins if p[2] != stem_role]
            if len(stems) != 1 or len(branches) < 2:
                continue
            stem, pin, _ = stems[0]
            names = [n for n, _, _ in branches]
            if any(n not in lane_of for n in [stem, *names]):
                continue
            if len({comps[index[n]]['symbol'] for n in names}) != 1:
                continue
            rows = {pl.cell_of[index[n]][0] for n in names}
            if len(rows) != 1 or pl.cell_of[index[stem]][0] in rows:
                continue
            lanes = [lane_of[n] for n in [stem, *names]]
            if len({lane['id'] for lane in lanes}) != len(lanes):
                continue
            result.append(dict(id='fork:' + net, net=net, stem=stem, pin=pin,
                branches=[dict(device=n, pin=p) for n, p, _ in sorted(branches)],
                stem_members=list(lane_of[stem]['members']),
                motion_members=sorted({n for lane in lanes for n in lane['members']}),
                evidence='unique_opposite_conduction_terminal_and_same_polarity_branches',
                version=VERSION))
    return result


def measure(pl, index, forks):
    outside = intrusions = 0
    center_error = outside_distance = 0.
    for fork in forks:
        branch_ids = {index[p['device']] for p in fork['branches']}
        xs = [pl.pin_world(index[p['device']], p['pin'])[0] for p in fork['branches']]
        x = pl.pin_world(index[fork['stem']], fork['pin'])[0]
        lo, hi = min(xs), max(xs)
        center_error += abs(x - (lo + hi) / 2)
        distance = max(0., lo - x, x - hi)
        outside += distance > 1e-8
        outside_distance += distance
        row = pl.cell_of[next(iter(branch_ids))][0]
        cols = [pl.cell_of[i][1] for i in branch_ids]
        intrusions += sum(pl.comps[i]['symbol'] in PINS and r == row
                          and min(cols) < c < max(cols) and i not in branch_ids
                          for i, (r, c) in enumerate(pl.cell_of))
    return dict(relations=len(forks), stem_outside_intervals=outside,
                outside_distance=outside_distance, stem_center_error=center_error,
                branch_intrusions=intrusions)


def rank(metrics):
    return (metrics['branch_intrusions'], metrics['stem_outside_intervals'],
            metrics['outside_distance'], metrics['stem_center_error'])


def score(pl, index, forks):
    # Same distance units and 2.5 continuation weight as the existing estimate.
    metrics = measure(pl, index, forks)
    return (2.5 * metrics['stem_center_error'] / 100.
            + 1.25 * metrics['branch_intrusions']), metrics


def project(pl, index, forks, fixed, *, deadline=None):
    """Try existing columns in a legal initial seed; no axes or rows change."""
    actions = []
    for _ in range(3):
        changed = False
        for fork in sorted(forks, key=lambda f: (-len(f['branches']), f['id'])):
            if deadline is not None and perf_counter() >= deadline:
                return actions
            ids = {index[n] for n in fork['stem_members']}
            if ids & fixed:
                continue
            before = list(pl.cell_of)
            old_col = before[index[fork['stem']]][1]
            best = rank(measure(pl, index, forks)), before
            for col in range(pl.cols):
                if deadline is not None and perf_counter() >= deadline:
                    break
                if col == old_col:
                    continue
                trial = list(before)
                for i in ids:
                    trial[i] = (trial[i][0], trial[i][1] + col - old_col)
                if (len(set(trial)) != len(trial)
                        or any(not 0 <= c < pl.cols for _, c in trial)):
                    continue
                pl.set_state(trial, pl.orient)
                if pl.blocks_contiguous():
                    key = rank(measure(pl, index, forks))
                    if key < best[0]:
                        best = key, trial
                pl.set_state(before, pl.orient)
            pl.set_state(best[1], pl.orient)
            if best[1] != before:
                changed = True
                actions.append(dict(fork=fork['id'], members=fork['stem_members'],
                                    from_column=old_col,
                                    to_column=pl.cell_of[index[fork['stem']]][1]))
        if not changed:
            break
    return actions

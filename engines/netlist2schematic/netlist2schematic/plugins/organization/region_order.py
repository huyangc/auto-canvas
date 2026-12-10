"""Bounded global ordering of existing regions, before geometric seed checks.

The graph contains the existing channel/control affinities, not new electrical
edges. No region membership, row, lane, orientation or final score is changed.
The cut objective integrates edge span over finite-width region intervals;
it proposes orders only. Original geometry and wire guards choose a seed.
"""
from collections import Counter
from time import perf_counter

FLAG = 'NETLIST2SCHEMATIC_RSI_REGION_ORDER'
VERSION = 'finite-width-region-cut-order-v1'


def propose(plan, cells, *, deadline=None, beam_width=64):
    regions = plan['regions']
    identities = [r['id'] for r in sorted(regions, key=lambda r: (
        sum(cells[n][1] for n in r['members']) / len(r['members']), r['id']))]
    report = dict(version=VERSION, expanded=0, completed=False, orders=[],
                  membership_unchanged=True, electrical_edges_added=[])
    size = len(identities)
    if size < 3 or beam_width <= 0:
        report['stop_reason'] = 'insufficient_regions_or_budget'
        return [], report
    index = {n: i for i, n in enumerate(identities)}
    widths = {r['id']: max(Counter(cells[n][0] for n in r['members']).values())
              for r in regions}
    weights = [[0.] * size for _ in identities]
    for edge in plan['region_edges']:
        a, b = index[edge['a']], index[edge['b']]
        if a != b:
            weights[a][b] += edge['weight']; weights[b][a] += edge['weight']
    if sum(w > 0 for i, row in enumerate(weights) for w in row[i+1:]) < 2:
        report['stop_reason'] = 'insufficient_port_affinities'
        return [], report
    degree = [sum(row) for row in weights]
    # One optimal prefix per subset suffices: future costs depend on the subset
    # and its cut, not the order within it. The beam bounds larger instances.
    beam = [(0., 0, (), 0.)]
    for depth in range(size):
        pending = {}
        for cost, mask, order, cut in beam:
            for i in range(size):
                if deadline is not None and perf_counter() >= deadline:
                    report['stop_reason'] = 'deadline_before_complete_order'
                    return [], report
                if mask & (1 << i):
                    continue
                next_cut = max(0., cut + degree[i] - 2*sum(weights[i][j] for j in order))
                value = cost + (cut+next_cut)*widths[identities[i]]/2 + next_cut
                key = mask | (1 << i)
                proposal = (value, key, order+(i,), next_cut)
                report['expanded'] += 1
                old = pending.get(key)
                if old is None or (value, proposal[2]) < (old[0], old[2]):
                    pending[key] = proposal
        beam = sorted(pending.values(), key=lambda p: (p[0], p[3], p[2]))[:beam_width]
    choices = [tuple(identities[i] for i in beam[0][2])]
    report.update(completed=True, stop_reason='bounded_search_complete',
                  orders=[list(c) for c in choices], cost=beam[0][0])
    return choices, report

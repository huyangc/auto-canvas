"""Extra whole-region orders for remote branches with one-sided connections."""
from collections import defaultdict
from time import perf_counter


FLAG = 'NETLIST2SCHEMATIC_RSI_PORT_SPAN'
MODE = 'nearby'


def _cost(order, edges):
    """Span in region intervals and maximum simultaneous cut demand."""
    pos = {r: i for i, r in enumerate(order)}
    diff = [0] * len(order)
    length = 0
    for edge in edges:
        first, last = min(map(pos.get, edge)), max(map(pos.get, edge))
        diff[first] += 1
        diff[last] -= 1
        length += last - first
    active = peak = 0
    for delta in diff:
        active += delta
        peak = max(peak, active)
    return length, peak


def near_neighbors(plan, orders, deadline):
    """Look beyond adjacent swaps without splitting any lane or child region.

    Two independent physical nets must both leave the region in the same
    direction. Do not count synthetic placement affinities or decide ownership
    from a shared clock. Every net contributes one interval, even at high fanout.
    """
    real = plan.get('terminal_contract', {})
    edges = []
    hosts = defaultdict(list)
    channels = set()
    seen = set()
    for row in plan.get('interfaces', ()):
        if deadline is not None and perf_counter() >= deadline:
            return
        net = row['net']
        if net in seen or not row['terminals']:
            continue
        if any(real.get(k, {}).get('nodes', {}).get(p) != net for k, p in row['terminals']):
            continue
        seen.add(net)
        edge = tuple(row['regions'])
        if len(edge) < 2:
            continue
        edges.append(edge)
        for region in edge:
            hosts[region].append(edge)
            if row['ordering_evidence']:
                channels.add(region)
    if not channels:
        return
    for order in dict.fromkeys(map(tuple, orders)):
        positions = {r: i for i, r in enumerate(order)}
        # A partial order has no meaningful cut capacity for these edges.
        if len(positions) != len(order) or not hosts.keys() <= positions.keys():
            continue
        before = _cost(order, edges)
        best = None
        for i, key in enumerate(order):
            if deadline is not None and perf_counter() >= deadline:
                return
            if key not in channels or len(hosts[key]) < 2:
                continue
            neighbors = {positions[r] for e in hosts[key] for r in e if r != key}
            if not neighbors:
                continue
            first, last = min(neighbors), max(neighbors)
            if first - 1 <= i <= last + 1:
                continue
            other = list(order)
            other.pop(i)
            # In the shortened list, a move to the right shifts the
            # target left one place. The moved block remains on its side.
            other.insert(first - 1 if i < first else last + 1, key)
            cost = _cost(other, edges)
            if cost[0] < before[0] and cost[1] <= before[1] and (best is None or cost < best[0]):
                best = cost, other
        if best:
            yield tuple(best[1])

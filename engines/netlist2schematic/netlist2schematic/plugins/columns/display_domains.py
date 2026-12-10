"""Coordinate display tiers by proven port equivalence and conduction order.

Rows are preferences for drawing, not voltage values. An explicit supply pin
does not require its device to occupy the first drawing row. This pass never
changes electrical levels, topology, recognition or physical symbol geometry.
"""
from collections import defaultdict, deque
from time import perf_counter

VERSION = 'port-equivalent-display-domains-v2'
FLAG = 'NETLIST2SCHEMATIC_RSI_DISPLAY_DOMAINS'
KINDS = frozenset(('current_mirror', 'differential_pair', 'bjt_differential_pair',
                   'cross_coupled', 'corresponding_stack'))


def coordinate(rows, active, relations, orders, preserved=(), *, fixed=(), deadline=None):
    started = perf_counter()
    report = dict(version=VERSION, applied=False, actions=[], groups=[],
                  rows_before=dict(rows), rows_after=dict(rows),
                  electrical_levels_unchanged=True, row_expansion=False)

    def finish(reason, trial=None):
        trial = trial if trial is not None else rows
        report.update(stop_reason=reason, rows_after=dict(trial), applied=trial != rows,
                      elapsed_seconds=perf_counter()-started)
        report['actions'] = [dict(device=n, before=rows[n], after=trial[n])
                             for n in sorted(rows) if rows[n] != trial[n]]
        return dict(trial), report

    if deadline is not None and perf_counter() >= deadline:
        return finish('deadline')
    names = set(active)
    if not names:
        return finish('no_active_devices')
    if any(o['upper'] not in names or o['lower'] not in names
           or rows[o['upper']] >= rows[o['lower']] for o in orders):
        return finish('original_conduction_order_inconsistent')
    parent = {n: n for n in names}

    def root(n):
        while parent[n] != n:
            parent[n] = parent[parent[n]]
            n = parent[n]
        return n

    def join(a, b):
        if a in names and b in names:
            a, b = root(a), root(b)
            if a != b:
                parent[max(a, b)] = min(a, b)

    mirrors = defaultdict(list)
    for relation in relations:
        if set(relation.get('kinds', (relation['kind'],))) == {'current_mirror'}:
            mirrors[relation['a']].append(relation['b'])
    ambiguous = {ref for ref, outputs in mirrors.items()
                 if len({rows[n] for n in outputs}) > 1}
    report['skipped'] = [dict(reference=ref, outputs=sorted(mirrors[ref]),
                             reason='mirror_outputs_have_distinct_conduction_contexts')
                         for ref in sorted(ambiguous)]
    for relation in relations:
        if (relation['a'] in ambiguous
                and set(relation.get('kinds', (relation['kind'],))) == {'current_mirror'}):
            continue
        if set(relation.get('kinds', (relation['kind'],))) & KINDS:
            join(relation['a'], relation['b'])
    for a, b in preserved:
        join(a, b)
    groups = defaultdict(list)
    for n in sorted(names):
        groups[root(n)].append(n)
    report['groups'] = [dict(members=members, evidence='confirmed_corresponding_terminal_roles')
                        for members in groups.values() if len(members) > 1]
    successors = {k: set() for k in groups}
    indegree = {k: 0 for k in groups}
    for order in orders:
        a, b = root(order['upper']), root(order['lower'])
        if a == b:
            return finish('correspondence_conflicts_with_conduction')
        if b not in successors[a]:
            successors[a].add(b); indegree[b] += 1
    levels = {k: max(rows[n] for n in members) for k, members in groups.items()}
    queue = deque(sorted(k for k, count in indegree.items() if count == 0))
    visited = 0
    while queue:
        if deadline is not None and perf_counter() >= deadline:
            return finish('deadline')
        a = queue.popleft(); visited += 1
        for b in sorted(successors[a]):
            levels[b] = max(levels[b], levels[a] + 1)
            indegree[b] -= 1
            if not indegree[b]:
                queue.append(b)
    if visited != len(groups):
        return finish('ambiguous_quotient_cycle')
    trial = dict(rows)
    trial.update({n: levels[root(n)] for n in names})
    if any(trial[n] != rows[n] for n in fixed if n in rows):
        return finish('fixed_or_cyclic_member')
    if max(trial[n] for n in names) > max(rows[n] for n in names):
        return finish('requires_additional_active_tiers')
    return finish('coordinated' if trial != rows else 'already_coordinated', trial)

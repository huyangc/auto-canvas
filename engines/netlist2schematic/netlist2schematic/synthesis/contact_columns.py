"""Build short vertical traces from facing device ports, even without a rail DAG.

Supply terminals remain markers in the real scene. They never act as handoffs
between otherwise unrelated stacks in this display-only graph.
"""
from itertools import product
from time import perf_counter

import networkx as nx

from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import estimate, shape
from netlist2schematic.plugins.composition.stacks import order_stacks
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import _audit_power_connections, check_deadline

from . import branch_frames
from .search import FAILURES, VERIFY_MARGIN, sketch, static_pose


def contacts(m):
    """Rank devices, not nets. A cyclic part has no internal precedence."""
    graph = nx.DiGraph()
    graph.add_nodes_from(m.vertical)
    for node in m.taps:
        if node not in m.rails:
            graph.add_edges_from(product(m.above.get(node, ()), m.below.get(node, ())))
    # The condensation is used only for bounds on acyclic handoffs.
    # Within a feedback cycle keep private, unbranched handoffs. A
    # remaining closed series ring has no distinguished cut: abstain.
    for group in list(nx.strongly_connected_components(graph)):
        if len(group) > 1:
            branch_edges = [(i, j) for i, j in graph.edges(group)
                            if j in group and len(m.taps[m.vertical[i][1]]) > 2]
            graph.remove_edges_from(branch_edges)
    dag = nx.condensation(graph)
    group = dag.graph["mapping"]
    order = list(nx.topological_sort(dag))
    start, end = {}, {}
    for v in order:
        start[v] = max((start[k] + 1 for k in dag.predecessors(v)), default=0)
    for v in reversed(order):
        end[v] = max((end[k] + 1 for k in dag.successors(v)), default=0)
    height = max(start.values(), default=0)
    windows = {i: (start[g], height - end[g]) for i, g in group.items()}
    return windows, [(i, j) for i, j in graph.edges if group[i] != group[j]]


def paths(m, joins):
    """Keep a straight two-sided active path ahead of adjacent shunt parts."""
    def priority(edge):
        i, j = edge
        net = m.vertical[i][1]
        return (i in m.gates and j in m.gates, len(m.taps[net]) == 2,
                m.types[i] == m.types[j], m.keys[i], m.keys[j])

    successor, taken = {}, set()
    forks = {frozenset((i, j)) for i, j, kind in m.peers if kind == "fork"}
    for i, j in sorted(joins, key=priority, reverse=True):
        net = m.vertical[i][1]
        if (frozenset(m.above[net]) in forks or frozenset(m.below[net]) in forks):
            continue
        if i not in successor and j not in taken:
            successor[i] = j
            taken.add(j)
    chains = []
    for i in sorted(m.vertical.keys() - taken, key=m.keys.__getitem__):
        line = [i]
        while line[-1] in successor:
            line.append(successor[line[-1]])
        chains.append(line)
    return chains


def _shunts(par, m, slots, xs, ys, dx):
    # A component in parallel with a transistor belongs at its open
    # flank, not across a control lead or on its through channel.
    for i in m.links:
        if m.types[i] not in {"resistor", "capacitor", "inductor"}:
            continue
        nets = set(m.nodes[i].values())
        hosts = [j for j in m.gates if j in xs and set(m.vertical[j]) == nets]
        if len(hosts) != 1:
            continue
        host, = hosts
        upper = next(p for p, node in m.nodes[i].items() if node == m.vertical[host][0])
        x = xs[host] + dx * (1 - 2 * slots[host][2])
        if geometry.legal_slot(x, ys[host], slots, m, m.types[i]):
            slots[i] = x, ys[host], geometry.direction(par, m.types[i], upper, "north")


def _plans(c, m, windows, chains, deadline):
    owner = {i: k for k, line in enumerate(chains) for i in line}
    orders = order_stacks(m, chains, owner, {}, min(deadline, perf_counter() + .03))
    for dx, dy in ((102, 94), (128, 124), (150, 148)):
        for order in orders[:4]:
            xs = {i: 120 + dx * x for x, k in enumerate(order) for i in chains[k]}
            for fraction in (.5, 0., 1.):
                ys = {i: 100 + geometry.snap((a + (b - a) * fraction) * dy)
                      for i, (a, b) in windows.items()}
                for reverse in (False, True):
                    check_deadline(deadline, "contact_columns")
                    slots = geometry.core(c.par, m, xs, ys, reverse)
                    # Internal loads and shunts face out of the stack into
                    # the adjoining channel, leaving its through run straight.
                    _shunts(c.par, m, slots, xs, ys, dx)
                    slots = geometry.complete(c.par, m, slots, reverse)
                    if slots and len({p[:2] for p in slots.values()}) == len(c.comps):
                        yield geometry.placement(c.par, c.comps, slots)


def _clear_markers(scene, deadline):
    """A long rail entry can intersect a different marker even on the same net."""
    collisions = []
    _audit_power_connections(scene, lambda kind, *args, **kw: collisions.append(kind), deadline)
    return not collisions


def retains_groups(base, trial):
    # A shorter folded stack must not sacrifice an aligned tail or a
    # matching pair of branches to a one-sided attachment.
    old = base.detail.get("roles", {})
    new = trial.detail.get("roles", {})
    return all(new.get(key, 0) <= old.get(key, 0) + 1e-6
               for key in ("axis", "tier", "inner", "reverse", "flip", "swap"))


def _propose(frontier, deadline):
    c = frontier.circuit
    if any(part.get("fixed") for part in c.comps):
        return
    m = c.incidence or port_roles(c.par, c.comps)
    if not m or not m.gates or not m.vertical:
        return
    # With no supply reference, tied drain/source switches do not
    # establish a top-to-bottom direction for the surrounding loop.
    if not m.rails and any(i in m.gates for i in m.links):
        return
    windows, joins = contacts(m)
    chains = paths(m, joins)
    if not any(len(line) > 1 for line in chains):
        return
    leader = frontier.shortlist[0] if frontier.shortlist else None
    if leader and c.incidence:
        pl = leader.pose.placement

        def spine(i):
            if i not in m.gates:
                return pl.pos_of(i)[0]
            return pl.pin_world(i, "D" if "D" in m.nodes[i] else "C")[0]

        if all(spine(i) == spine(j) and pl.pos_of(i)[1] < pl.pos_of(j)[1]
               for line in chains for i, j in zip(line, line[1:])):
            return
    seen, poses = set(), []
    cutoff = min(deadline, perf_counter() + .18)
    for pl in _plans(c, m, windows, chains, deadline):
        if perf_counter() > cutoff:
            break
        key = shape(pl)
        if leader and not branch_frames.preserves_axes(m, leader.pose.placement, pl):
            continue
        if key in frontier.seen or key in seen:
            continue
        seen.add(key)
        try:
            pose = static_pose(c, "contacts", pl, {}, deadline)
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            continue
        if pose and _clear_markers(pose.scene, deadline):
            poses.append((estimate(m, pl, c.index, c.nets), pose))
    for _, pose in sorted(poses, key=lambda item: item[0])[:5]:
        check_deadline(deadline, "contact_traces")
        try:
            draft = sketch(c, pose, deadline, frontier.counts)
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            continue
        if not draft:
            continue
        if leader:
            a, b = leader.metrics, draft.metrics
            if (not retains_groups(leader, draft) or draft.score + 45 >= leader.score
                    or b["crossings"] > a["crossings"] + min(1, a["crossings"])
                    or b["wirelength"] > a["wirelength"] * 1.08
                    or b["bends"] > a["bends"] + 1
                    or b["wirelength"] + 44 * b["bends"] >= a["wirelength"] + 44 * a["bends"]):
                continue
        yield draft


def propose(frontier, deadline):
    """Keep every original plan available if a new projection fails."""
    started = perf_counter()
    cutoff = started + .52
    # A first sketch may use the full deadline. If another trial could run
    # into verification time, hand that first result to confirm immediately.
    first_only = not frontier.shortlist and cutoff + VERIFY_MARGIN > deadline
    deadline = min(deadline, cutoff)
    if deadline <= started + .05:
        return
    best = None
    try:
        for draft in _propose(frontier, deadline):
            if best is None or best.score > draft.score:
                best = draft
            if first_only:
                break
    except FAILURES as exc:
        if exc.diagnostics.get("reason") == "power_connections":
            raise
    if best:
        frontier.shortlist.insert(0, best)
        frontier.stats["contact_projection"] = dict(
            score=best.score, seconds=round(perf_counter() - started, 5))

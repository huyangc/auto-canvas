"""Root a shared signal at a spanning pair before joining short taps.

A sparse sketch normally connects the nearest remaining terminal first. On
a long net this can lock in a stepped tree. Rebuild only that signal, with
the other nets as immutable obstacles. The ordinary validation and fallback
in Search.confirm still apply to every proposal.
"""
from itertools import combinations
from time import perf_counter

from netlist2schematic.plugins.composition.tracks import Tracks, distance
from netlist2schematic.routing.routing_rules import canonical_topology, check_deadline
from netlist2schematic.routing.sa_routing import measure_routes

from .search import FAILURES, assessment


def _span(a, b):
    return abs(a[0] - b[0]) + abs(a[1] - b[1])


def _starts(pins):
    """Prefer an aligned backbone, then the diameter, trying either end."""
    pairs = list(combinations(sorted(pins, key=lambda p: (p.point, p.escape)), 2))
    aligned = [(p, q) for p, q in pairs if any(p.escape[k] == q.escape[k] for k in (0, 1))]
    seen = set()
    for options in (aligned, pairs):
        if not options:
            continue
        a, b = max(options, key=lambda pair: _span(pair[0].escape, pair[1].escape))
        if (a.point, b.point) not in seen:
            seen.add((a.point, b.point))
            yield a, b
            yield b, a


def _tree(board, pins, masks, start, end, deadline):
    tree = [start.stub]
    remaining = [p for p in pins if p is not start and p is not end]
    pin = end
    while True:
        check_deadline(deadline, 'spanning_tree')
        edges = board.join(pin, tree, masks, deadline)
        if edges is None:
            return None
        tree.extend(edges)
        tree.append(pin.stub)
        if not remaining:
            break
        pin = min(remaining, key=lambda p: (
            min(distance(p.escape, a, b) for a, b in tree), p.point, p.escape))
        remaining.remove(pin)
    topo = canonical_topology(tree, [p.point for p in pins], deadline=deadline)
    adj = topo['adjacency']
    if len(topo['segments']) != len(adj) - 1:
        return None
    if any(len(v) == 1 and p not in topo['pin_points'] for p, v in adj.items()):
        return None
    return topo


def _priority(topo, pins):
    bends = sum(len(v) == 2 for v in topo['adjacency'].values())
    length = sum(_span(a, b) for a, b in topo['runs'])
    reach = sum(max(p.point[k] for p in pins) - min(p.point[k] for p in pins)
                for k in (0, 1))
    return length - reach + 50 * bends


def _prefer(base, candidate):
    a, b = base.metrics, candidate.metrics
    extension = b['wirelength'] - a['wirelength']
    joints = a['bends'] - b['bends']
    crossings = a['crossings'] - b['crossings']
    if (crossings < 0 or joints < -min(1, crossings // 2)
            or extension > min(.05 * a['wirelength'], 40 * joints + 70 * crossings)):
        return False
    if (candidate.detail.get('blocked_rails', 0) > base.detail.get('blocked_rails', 0)
            or candidate.detail.get('over', 0) > base.detail.get('over', 0)):
        return False
    return (candidate.score < base.score and
            (crossings > 0 or joints > 0 or extension <= -40))


def reroot(c, draft, deadline, log):
    """Spend one bounded pass on shared signals. Preserve all module guides."""
    scene = draft.pose.scene
    if (scene.options.grid_step != 2 or scene.options.center_spacing < 6
            or perf_counter() >= deadline or draft.metrics['bends'] < 2):
        return draft
    best = draft
    stamp = dict(tries=0, accepted=0)
    started = perf_counter()
    try:
        locked = set()
        if getattr(draft.pose.placement, 'passive_module_guides', None):
            from netlist2schematic.plugins.passive_skeleton.module_connections import complete_routes
            locked.update(complete_routes(c.par, draft.pose.placement, c.nets, c.index,
                                          scene, deadline=deadline))
        topologies = {}
        choices = []
        for net, runs in draft.paths:
            check_deadline(deadline, 'spanning_inputs')
            t = canonical_topology(runs, scene.all_pins[net], deadline=deadline)
            topologies[net] = t
            pins = scene.pins.get(net, ())
            if net not in scene.power_nets and net not in locked and 3 <= len(pins) <= 16:
                cost = _priority(t, pins)
                if cost >= 80:
                    choices.append((-cost, sorted(p.point for p in pins), net))
        if not choices:
            return draft
        board = Tracks(scene)
        if board.n > scene.options.max_nodes:
            return draft
        for _, _, net in sorted(choices)[:6]:
            check_deadline(deadline, 'spanning_masks')
            pins = scene.pins[net]
            masks = board.masks(net, {k: t for k, t in topologies.items() if k != net})
            seen = {tuple(topologies[net]['segments'])}
            for a, b in _starts(pins):
                stamp['tries'] += 1
                trial = _tree(board, pins, masks, a, b, deadline)
                if not trial or tuple(trial['segments']) in seen:
                    continue
                seen.add(tuple(trial['segments']))
                paths = [(k, trial['segments'] if k == net else lines) for k, lines in best.paths]
                metrics = measure_routes(c.par, paths, draft.pose.placement, scene, deadline)
                candidate = assessment(c, draft.pose, paths, metrics, deadline)
                if _prefer(best, candidate) and (best is draft or _prefer(draft, candidate)):
                    best = candidate
                    topologies[net] = trial
                    stamp['accepted'] += 1
    except FAILURES as exc:
        if exc.diagnostics.get('reason') == 'power_connections':
            raise
        stamp['stop'] = exc.diagnostics.get('reason', 'unavailable')
    finally:
        stamp['seconds'] = round(perf_counter() - started, 6)
        log['span_tree'] = stamp
    return best

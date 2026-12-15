"""Bounded search across column orders, shapes and legal routed alternatives."""
from time import perf_counter

from netlist2schematic.routing.routing_rules import build_scene, static_shape_conflicts
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import RoutingValidationError

from .geometry import arrangements
from .reading import trace_cost, measure
from .tracks import solve


def estimate(m, pl, index, nets):
    total = 0
    for n, taps in nets.items():
        if n in m.rails:
            continue
        xx, yy = [], []
        for k, p in taps:
            i = index[k]
            x, y = pl.pin_world(i, p)
            u, v = pl.pin_dir(i, p), 18
            xx += [x, x+v*((u=="east")-(u=="west"))]
            yy += [y, y+v*((u=="south")-(u=="north"))]
        a, b = max(xx)-min(xx), max(yy)-min(yy)
        total += a+b+.2*max(a,b)+30*(min(a,b)>0)
    return total


def shape(pl):
    return tuple((*pl.pos_of(i), o) for i, o in enumerate(pl.orient))


def search(par, m, nets, index, options, deadline, report, *, trials=8):
    choices = []
    report.update(tried=0, completed=0, shapes=0, feasible=0)
    seen = set()
    cutoff = min(deadline, perf_counter()+.38)
    for pl in arrangements(par, m, cutoff):
        if perf_counter() >= deadline:
            return
        key = shape(pl)
        if key in seen or len(pl.comp_at) != len(m.comps):
            continue
        seen.add(key)
        report["shapes"] += 1
        try:
            scene = build_scene(par, nets, pl, index, options, deadline=deadline)
            if static_shape_conflicts(scene, deadline=deadline):
                continue
        except (RoutingFailure, RoutingValidationError):
            continue
        assessed = measure(m, pl)
        val = estimate(m, pl, index, nets) + assessed["penalty"]
        choices.append((val, pl, scene, assessed))
    report["feasible"] = len(choices)
    for _, pl, scene, assessed in sorted(choices, key=lambda c:c[0])[:trials]:
        if perf_counter() >= deadline:
            return
        report["tried"] += 1
        try:
            result = solve(par, nets, pl, index, scene, deadline)
        except (RoutingFailure, RoutingValidationError):
            continue
        if result is not None:
            report["completed"] += 1
            score = trace_cost(result[1])+assessed["penalty"]
            yield score, pl, result, assessed


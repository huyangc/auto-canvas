"""Version 3 comparisons. V1 and V2 measurements remain separately recoverable."""

import itertools

from .corridors import chains
from .criterion import describe, prefer
from .search import branch_asymmetry

VERSION = "stage-access-3"


def describe_stage(m, pl, metrics):
    r = describe(m, pl, metrics)

    def axis(i):
        if i in m.gates:
            return pl.pin_world(i, "D" if "D" in m.nodes[i] else "C")[0]
        return pl.pos_of(i)[0]

    checks = []
    # For each two-sided gain stage, locate the second stage by its control
    # port. A paired load and a floating compensation chain can then be
    # assessed together. Terminal names here are typed pins, not net names.
    for l, h, relation in m.peers:
        if relation != "fork" or l not in m.vertical or h not in m.vertical:
            continue
        for drive in (l, h):
            n = m.nodes[drive].get("D", m.nodes[drive].get("C"))
            consumers = [
                i
                for i in m.gates
                if m.gates[i] == n and i not in (l, h) and i in m.vertical and n not in m.vertical[i]
            ]
            if len(consumers) != 1 or n in m.rails:
                continue
            output = consumers[0]
            q = m.nodes[output].get("D", m.nodes[output].get("C"))
            if q in m.rails:
                continue
            shunts = [
                i
                for i, p in m.taps[q]
                if m.types[i] == "capacitor" and m.rails.keys() & set(m.nodes[i].values())
            ]
            for path, end in chains(m):
                if {n, q} != {path[0][1], end}:
                    continue
                ordered = path if end == q else path[::-1]
                coords = [max(axis(l), axis(h)), *(axis(i) for i, _ in ordered), axis(output)]
                stages = all(x < y for x, y in itertools.pairwise(coords))
                inline = len({pl.pos_of(k)[1] for k, p in path}) == 1 and all(
                    pl.pin_dir(k, next(iter(m.nodes[k]))) in ("west", "east") for k, p in path
                )
                checks.append(
                    {
                        "driver": m.names[drive],
                        "receiver": m.names[output],
                        "staged": stages,
                        "inline": inline,
                        "shunt_on_output_side": all(axis(k) > axis(output) for k in shunts),
                    }
                )
    symmetry = branch_asymmetry(m, pl)
    err = sum(1 for row in checks for k in ("staged", "inline", "shunt_on_output_side") if not row[k])
    r.update(
        stage_access=checks,
        stage_errors=err,
        reflected_arm_residual=symmetry,
        stage_cost=round(r["cost"] + 145 * err + min(360, symmetry * 0.45), 3),
    )
    return r


def decide(old, new):
    primary = prefer(old, new)
    a, b = old["metrics"], new["metrics"]
    if not a["crossings"] and b["crossings"] and b["wirelength"] >= a["wirelength"]:
        return "keep_clear_drawing"
    if new["stage_cost"] >= old["stage_cost"]:
        return "no_stage_gain"
    if primary == "better":
        return "better"
    # An explicit tier of the drawing has become legible. The geometric
    # price must still be bounded even for a large improvement in staging.
    organized = (old["stage_errors"] > new["stage_errors"] and not new["stage_errors"]) or (
        old["reflected_arm_residual"] >= 160 and new["reflected_arm_residual"] <= 12
    )
    if (
        organized
        and old["organization"] >= new["organization"]
        and new["stage_cost"] + 50 < old["stage_cost"]
        and b["crossings"] <= a["crossings"]
        and b["wirelength"] <= a["wirelength"] * 1.28
        and b["bends"] <= a["bends"] + max(3, b["wirelength"] // 300)
    ):
        return "better"
    return primary

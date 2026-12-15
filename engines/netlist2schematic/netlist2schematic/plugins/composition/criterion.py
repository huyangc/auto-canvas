"""Reader v2. Do not overwrite the frozen v1 breakdown on a remeasurement."""

from collections import Counter

from .domains import global_cost
from .reading import measure, trace_cost
from .topology import CONTROL

VERSION = "signal-sections-2"


def sections(m, pl):
    """Port relationships not visible to a Manhattan length estimator."""
    errors = Counter()
    seen = Counter()

    def item(k, v):
        seen[k] += 1
        errors[k] += v

    for i, gate in m.gates.items():
        if gate in m.rails:
            continue
        port = pl.pin_world(i, "G" if "G" in m.nodes[i] else "B")
        pin_targets = [(k, p) for k, p in m.taps[gate] if k != i and p not in CONTROL]
        # Is a tap on a divider or between the stages level with its consumer?
        if len(pin_targets) == 2:
            upper, lower = sorted([pl.pin_world(k, p) for k, p in pin_targets], key=lambda p: p[1])
            if upper[0] == lower[0] and upper[0] != port[0]:
                item("tap_outside", int(not upper[1] < port[1] < lower[1]))
        if len(m.taps[gate]) == 1:
            continue
        for k, p in pin_targets:
            if k not in m.gates and not (set(m.nodes[k].values()) & m.rails.keys()):
                _x, y = pl.pin_world(k, p)
                item("side_entry", int(y != port[1] or pl.pin_dir(k, p) not in ("east", "west")))
    for i in m.links:
        if i in m.gates:
            continue
        a, b = m.nodes[i].values()
        if (m.above[a] and m.below[a]) or (m.above[b] and m.below[b]):
            item("bridge_turn", int(pl.pin_dir(i, next(iter(m.nodes[i]))) not in ("east", "west")))
    for net, taps in m.taps.items():
        # A driver or divider must stay accessible from its output side.
        if net in m.rails:
            continue
        sinks = [(k, p) for k, p in taps if p in CONTROL]
        if len(sinks) >= 2:
            for i, p in taps:
                if i not in m.gates and m.types[i] == "current-source":
                    xs = [pl.pin_world(k, q)[0] for k, q in sinks]
                    item("enclosed_reference", int(min(xs) < pl.pin_world(i, p)[0] < max(xs)))
    return {"support": dict(seen), "raw": dict(errors)}


def describe(m, pl, metrics):
    before = measure(m, pl)
    extra = sections(m, pl)
    weights = {"tap_outside": 74, "side_entry": 74, "bridge_turn": 85, "enclosed_reference": 85}
    local = sum(weights[k] * val for k, val in extra["raw"].items())
    flow = global_cost(m, pl)
    detail = before["penalty"] + flow + local
    score = 1.55 * detail + metrics["wirelength"] + 24 * metrics["bends"] + 98 * metrics["crossings"]
    return {
        "version": VERSION,
        "v1": before,
        "v1_cost": round(before["penalty"] + trace_cost(metrics), 3),
        "sections": extra,
        "flow": round(flow, 3),
        "organization": round(detail, 3),
        "cost": round(score, 3),
        "metrics": dict(metrics),
    }


def prefer(a, b):
    """Conservative pairwise guard. Lower costs alone are not a release test."""
    old, new = a["metrics"], b["metrics"]
    dx = new["crossings"] - old["crossings"]
    db = new["bends"] - old["bends"]
    dl = new["wirelength"] - old["wirelength"]
    gain = a["organization"] - b["organization"]
    if dx > 2 or (dx > 0 and old["crossings"] == 0 and gain < 140):
        return "crossing_regression"
    centered = (
        a["v1"]["raw"].get("tail", 0) - b["v1"]["raw"].get("tail", 0) >= 0.8
        and dx < 0
        and dl < 0.06 * old["wirelength"]
        and db <= 7
    )
    if not centered and db > max(4, 0.35 * old["bends"]) and gain < 300:
        return "bend_regression"
    if dl > max(88, 0.28 * old["wirelength"]):
        return "length_regression"
    if gain < -75:
        return "weaker_organization"
    if b["cost"] + max(18, 0.015 * a["cost"]) >= a["cost"]:
        return "no_decisive_gain"
    return "better"

"""Mechanisms that go beyond replacing coefficients of a weighted sum."""
from __future__ import annotations

from .evidence import check
from .measure import EXTENSION, mean, summarise
from .norms import mix


def _blend(dimensions, name, loss, weights):
    if loss is None:
        return
    value = 100*(1-loss)
    prior = dimensions[name]
    w = weights[name]
    dimensions[name] = value if prior is None else (1-w)*prior+w*value


def augment(dimensions, rec, cfg):
    if "extension" not in cfg:
        return
    check(rec.get("addition") == EXTENSION, "missing observation extension")
    data = rec["extension"]
    weights = cfg["extension"]
    arms = data["continuations"]
    if arms:
        _blend(dimensions, "order", mix(summarise([v["reversal"] for v in arms])), weights)
        def loss(x):
            y = max(0., x-.1)
            return y/(.8+y)
        error = [.75*mean([loss(x) for x in v["dx"]])+.25*loss(v["dy"]) for v in arms]
        _blend(dimensions, "axis", mix(summarise(error)), weights)
    if data["regions"]:
        _blend(dimensions, "organization", mix(summarise(data["regions"])), weights)
    if dimensions["label"] is not None:
        _blend(dimensions, "label", mix(data["label_gap"]), weights)


def tracing_evidence(a, b, limits):
    """Recognize a large simplification in actual effort, not any saving of one corner.

    Both the visible trace and the worst task must be no harder. A weighted
    tie alone is not enough, and a conflict with a strong relation still vetoes.
    """
    if not limits or a["task_load"] is None or b["task_load"] is None:
        return False
    for key in ("block", "axis", "order"):
        x, y = a["axes"][key], b["axes"][key]
        if x is not None and (y is None or x-y > limits["max_structural_loss"]):
            return False
    for key in ("wire.crowded", "route.peak"):
        old, new = a["facts"].get(key), b["facts"].get(key)
        if old and (not new or new[2] > old[2]+1e-7):
            return False
    x, y = a["raw"], b["raw"]
    return (x["bends"]-y["bends"] >= max(limits["min_bends"], x["bends"]*limits["fraction"])
            and y["crossings"] <= x["crossings"]
            and y["length"] <= limits["max_length_ratio"]*x["length"]
            and b["task_load"] <= (1-limits["min_load_change"])*a["task_load"])

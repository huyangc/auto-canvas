"""A second trace scale to keep local reversals visible when old terms saturate."""
from __future__ import annotations

import math
import statistics
from collections import defaultdict

from .norms import band, quantile


def task_load(r):
    """Path-following events per required terminal link, not wall-clock seconds."""
    c, raw = r["scope"], r["raw"]
    if not c["connections"] or any(raw.get(k) is None for k in ("length", "bends", "crossings")):
        return None
    near = r["facts"].get("wire.crowded", (0, 0, 0))[1]
    jumps = c.get("jumps", 0)
    return (raw["bends"] + 1.5*raw["crossings"] + 1.5*near +
            raw["length"]/5. + 3*jumps) / c["connections"]


def fit_load(data):
    scale = defaultdict(lambda: defaultdict(list))
    for t in data:
        if (t["split"], t["state"]) != ("fit", "full"):
            continue
        r = t["record"]
        v = task_load(r)
        if v is not None:
            scale[band(r["scope"]["devices"])][r["family"]].append(v)
    return {b: round(quantile([statistics.median(z) for z in groups.values()], .90), 7)
            for b, groups in sorted(scale.items())}


def trace_score(r, cfg):
    v = task_load(r)
    original = r["axes"]["trace"]
    f = cfg.get("load_share")
    if v is None or original is None or not f:
        return original
    scale = cfg["load_q90"][band(r["scope"]["devices"])]
    return original*(1-f) + f*100*math.exp(-math.log(2)*v/scale)

"""Family-balanced, scale-specific GT anchors. No fit to pairwise winners."""
from __future__ import annotations

import argparse
import json
import math
import statistics
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from .evidence import check, digest
from .measure import REVISION

VERSION = "local-links-1"
FILE = Path(__file__).with_name("neighborhood.json")
FEATURES = ("reach", "neighbors", "lateral", "gap", "supply")
# A very small interquartile range must not turn a 1px edit into a veto.
MIN_SCALE = dict(zip(FEATURES, (1.0, .55, .45, 1., .40)))
BANDS = ("1-5", "6-10", "11-15", "16-20", "21+")


def band(n):
    check(isinstance(n, int) and n > 0, "invalid device count")
    return BANDS[min((n-1)//5, 4)]


def mix(values):
    if not values:
        return None
    n, total, worst = values
    check(n > 0 and total >= 0 and worst >= 0, "invalid opportunity count")
    return .75*total/n+.25*worst


def quantile(values, q):
    if not values:
        return None
    z = sorted(values)
    t = (len(z)-1)*q
    k = int(t)
    return z[k]+(z[min(k+1, len(z)-1)]-z[k])*(t-k)


def estimate(data):
    samples = defaultdict(lambda: defaultdict(list))
    families = set()
    used = 0
    for t in data:
        if t["split"] != "fit" or t["state"] != "full":
            continue
        a = t["record"]
        check(a["measurement"] == REVISION, "measurement drift")
        used += 1
        families.add(a["family"])
        b = band(a["scope"]["devices"])
        for f in FEATURES:
            x = mix(a["neighborhood"].get(f))
            if x is not None:
                samples[b, f][a["family"]].append(x)
    table = {}
    for b in BANDS:
        table[b] = {}
        for f in FEATURES:
            v = [statistics.median(g) for g in samples[b, f].values()]
            check(len(v) >= 25, "too few GT families: "+f)
            q25, q50, q90 = (round(quantile(v, p), 7) for p in (.25, .5, .90))
            table[b][f] = dict(families=len(v), q25=q25, median=q50, q90=q90,
                               scale=round(max(MIN_SCALE[f], q90-q25), 7))
    return dict(version=VERSION, measurement=REVISION, drawings=used, families=len(families),
                partition="R2.1/fit/full", table=table)


@lru_cache(maxsize=1)
def anchors():
    obj = json.loads(FILE.read_bytes())
    check(obj["version"] == VERSION and obj["measurement"] == REVISION, "incorrect GT norms")
    return obj


def frame_axis(observation, weights):
    b = band(observation["scope"]["devices"])
    settings = anchors()["table"][b]
    rows = []
    for f in FEATURES:
        values = observation["neighborhood"].get(f)
        x = mix(values)
        if x is None:
            continue
        cfg = settings[f]
        extra = max(0., x-cfg["q25"])
        rows.append(dict(metric=f, raw=x, n=values[0], loss=extra/(extra+cfg["scale"]),
                         weight=weights[f], tolerance=cfg["q25"], scale=cfg["scale"]))
    total = math.fsum(row["weight"] for row in rows)
    score = 100*(1-math.fsum(row["weight"]*row["loss"] for row in rows)/total) if total else None
    return score, rows


if __name__ == "__main__":
    from .material import gallery
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--new", type=Path, help="write new reference to an unused path")
    args = p.parse_args()
    fit = estimate(gallery(args.root))
    if args.new:
        with args.new.open("x", encoding="utf-8", newline="\n") as out:
            json.dump(fit, out, indent=2)
            out.write("\n")
    else:
        check(anchors() == fit, "release reference mismatch")
    print(fit["drawings"], "GT drawings", fit["families"], "families",
          digest((args.new or FILE).read_bytes().replace(b"\r\n", b"\n")))

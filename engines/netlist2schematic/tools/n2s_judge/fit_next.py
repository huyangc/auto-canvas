"""Transparent calibration of relative weights from *earlier* same-style model votes.

No human ballot, GT preference or new transfer item is used by the update rule.
The optimization is a bounded paired logistic surrogate, not a black-box scorer.
Use the two coverage and tie reports alongside this criterion.
"""
from __future__ import annotations

from collections import Counter
import json
import math
from statistics import mean

from .ballot import panel
from .evidence import check, packed
from .material import lock
from .measure import AXES
from .observed import enhanced
from .protocol import uniform
from .rebind import history
from .revision import evaluate, rules


def development(root):
    for r in history(root):
        if r["group"] in ("archive-development","Q") and r["truth"] in ("A","B"):
            yield "previous", r["family"], r["truth"], (r["left"], r["right"])
    data = lock(root)
    for name, readers in (("development","A"),("validation","A"),("test","AB")):
        for row in panel(root, name, readers)[0]:
            if row["target"] not in ("A","B"):
                continue
            k = row["id"]
            items = enhanced(root,k)["candidates"]
            options = [items[row[i]] for i in ("a","b")]
            for stage in ("sketch","finished"):
                yield stage, data[k]["family"], row["target"], tuple(a[stage] for a in options)


def prepare(choices, cfg):
    out = []
    for name, family, pref, records in choices:
        a,b = [evaluate(row,cfg) for row in records]
        if a["risks"] or b["risks"] or a["coverage_axes"] != b["coverage_axes"]:
            continue
        valid = [float(a["axes"][k] is not None) for k in AXES]
        sign = 1 if pref=="B" else -1
        def difference(k):
            return sign*(b["axes"][k]-a["axes"][k]) if a["axes"][k] is not None else 0.
        out.append((name,family,int(uniform(family,"R31/panel/folds")*5),valid,
                    [difference(k) for k in AXES]))
    return out


def sigmoid(x):
    return 1 / (1+math.exp(-x))


def paired(rows, weights, gradient=None):
    """Per-family averaged loss. Clipping prevents isolated easy wins dominating."""
    check(rows,"empty fit")
    families = Counter(x[1] for x in rows)
    hits = Counter()
    loss = 0.
    for kind,family,_,available,d in rows:
        obs_weight = 1./(len(families)*families[family])
        mass = sum(x*y for x,y in zip(weights,available))
        gap = sum(x*y for x,y in zip(weights,d))/mass
        hits[kind+"/n"] += 1
        hits[kind+"/agreement"] += gap>1e-7
        z = gap/2.5
        loss += obs_weight * math.log1p(math.exp(-z))
        if gradient is not None:
            mult = -obs_weight*sigmoid(-z)/(mass*2.5)
            for i,(x,t) in enumerate(zip(available,d)):
                gradient[i] += (t-gap*x)*mult
    return dict(loss=loss, families=len(families), stats=dict(hits))


def solve(rows, origin, strength=.0035, steps=32):
    current = origin[:]
    for _ in range(steps):
        gradient = [0.]*len(origin)
        paired(rows,current,gradient)
        step = [x-280*(g+strength*2*(x-o)/max(3,.25*o)**2)
                for x,o,g in zip(current,origin,gradient)]
        # Project into a narrow simplex. No criterion can be removed to win a benchmark.
        def projection(price):
            return [min(o*1.44,max(o*.56,x-price)) for o,x in zip(origin,step)]
        lo,hi = -100.,100.
        for _ in range(30):
            price = (lo+hi)/2
            if sum(projection(price))>100:
                lo = price
            else:
                hi = price
        current = projection(price)
    result = [round(x) for x in current]
    while sum(result)!=100:
        step = 1 if sum(result)<100 else -1
        idx = max(range(len(origin)),key=lambda j:step*(current[j]-result[j]))
        result[idx] += step
    return result


def test(root):
    choices = list(development(root))
    report = {}
    for key in ("r30","p4","p5"):
        config = rules(key)
        base = [config["weights"][k] for k in AXES]
        rows = prepare(choices,config)
        folds = []
        for j in range(5):
            dev = [x for x in rows if x[2]!=j]
            validate = [x for x in rows if x[2]==j]
            fit = solve(dev,base)
            folds.append(dict(fold=j, weights=fit, prior=paired(validate,base),
                             adjusted=paired(validate,fit)))
        train = solve(rows,base)
        summary = {}
        for run in ("prior","adjusted"):
            counts = Counter()
            for fold in folds:
                counts.update(fold[run]["stats"])
            summary[run] = dict(loss=mean(f[run]["loss"] for f in folds), stats=dict(counts))
        report[key] = dict(folds=folds, suggested=dict(zip(AXES,train)), summary=summary,
                           support=paired(rows,base)["families"])
    return report


if __name__ == "__main__":
    from pathlib import Path
    from argparse import ArgumentParser
    p = ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    p.add_argument("--record",type=Path)
    args = p.parse_args()
    study = test(args.root)
    for name, row in study.items():
        print(name,row["suggested"],row["support"],row["summary"])
    if args.record:
        if args.record.is_file():
            check(args.record.read_bytes()==packed(study),"different calibration")
        else:
            with args.record.open("xb") as f:
                f.write(packed(study))

"""Test an interpretable, bounded weight refit without learning from test families.

Use only decisive historical model choices from archive-development and Q,
then score the same drawings as the hand-set policy. No human targets are
duplicated and no orientation includes a method label. This is a stress test
of the relative weights, not a probability-of-human-preference model.
"""
from __future__ import annotations

import math
import statistics
from collections import Counter
from itertools import product

from .history import cached
from .judge import card, policy
from .material import lock
from .measure import AXES
from .protocol import uniform


def sample(root, cfg):
    exclude = {v["family"] for v in lock(root).values() if v["split"] == "test"}
    for row in cached(root):
        if (row["truth"] not in ("A", "B") or row["family"] in exclude or
                row["group"] not in ("archive-development","Q")):
            continue
        a, b = card(row["left"], cfg), card(row["right"], cfg)
        if a["risks"] or b["risks"] or a["coverage_axes"] != b["coverage_axes"]:
            continue
        sign = 1 if row["truth"]=="B" else -1
        gaps = [None if a["axes"][k] is None else sign*(b["axes"][k]-a["axes"][k])
                for k in AXES]
        fold = int(uniform(row["family"], "R3/folds/v1")*5)
        yield dict(gaps=gaps, fold=fold, family=row["family"], panel=row["group"])


def candidates(anchor):
    """A small grid of plausible shifts from prior, summing to 100."""
    base = tuple(anchor[k] for k in AXES)
    yield base
    for db, da, dc, df, dg in product((-4,0,4),(-4,0,4),(-3,0,3),(-2,0,2),(-2,0,2)):
        delta = (db,da,0,dc,-sum((db,da,dc,df,dg)),df,dg)
        row = tuple(a+b for a,b in zip(base,delta))
        if row != base and 27 <= row[4] <= 43:
            yield row


def evaluate(rows, w, base):
    """Logistic paired surrogate with prior shrinkage. Each family has equal weight."""
    penalty = .007*sum(((x-y)/max(y*.25,3))**2 for x,y in zip(w,base))
    groups = Counter(t["family"] for t in rows)
    losses = []
    total = 0
    for row in rows:
        denom = sum(v for v,g in zip(w,row["gaps"]) if g is not None)
        gap = sum(v*g for v,g in zip(w,row["gaps"]) if g is not None)/denom
        total += gap > 1.e-7
        losses.append(math.log1p(math.exp(-gap/2.5))/groups[row["family"]])
    objective = math.fsum(losses)/len(groups)
    return dict(weights=dict(zip(AXES,w)), objective=objective, loss=objective+penalty,
                n=len(rows), families=len(groups), agreements=total)


def fit(root):
    cfg = policy("p3")
    train = list(sample(root,cfg))
    presets = list(candidates(cfg["weights"]))
    base = presets[0]
    report = []
    for k in range(5):
        dev = [r for r in train if r["fold"]!=k]
        val = [r for r in train if r["fold"]==k]
        best = min(presets, key=lambda w:evaluate(dev,w,base)["loss"])
        report.append(dict(fold=k, prior=evaluate(val,base,base),
                           refit=evaluate(val,best,base)))
    best = min(presets, key=lambda w:evaluate(train,w,base)["loss"])
    return dict(protocol="R3-probe-1", grid=len(presets),
                examples=dict(Counter(t["panel"] for t in train)),
                prior=evaluate(train,base,base), refit=evaluate(train,best,base), folds=report,
                oof={tag:dict(agreements=sum(x[tag]["agreements"] for x in report),
                              loss=statistics.mean(x[tag]["objective"] for x in report))
                     for tag in ("prior","refit")})


if __name__=="__main__":
    from pathlib import Path
    from argparse import ArgumentParser
    from .evidence import packed
    p=ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    a=p.parse_args()
    data=fit(a.root)
    for k,v in data.items():
        if k!="folds":
            print(k,v)
    dest = a.root/"refit-check.json"
    if dest.exists():
        from .evidence import check
        check(dest.read_bytes()==packed(data),"refit changed")
    else:
        dest.write_bytes(packed(data))

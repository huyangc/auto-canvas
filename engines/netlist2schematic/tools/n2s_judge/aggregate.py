"""Generator-side summaries. Pair indicators, abstentions and family weighting stay separate."""
from __future__ import annotations

from collections import Counter, defaultdict
import math
import random
from statistics import fmean

from .delivery import DIRECT
from .evidence import check
from .experiments import card, paired
from .lab_book import verify
from .material import compressed
from .measure import AXES
from .norms import quantile
from .release import champion
from .replay import ratio, sign

SCHEMA = "n2s-experiment-1"
METRICS = ("wirelength","crossings","bends")


def reduced(q, metrics, svg, stage):
    return dict(index=q["index"], axes=q["axes"], risks=q["risks"], svg=svg, stage=stage,
                coverage=q["coverage"],metrics={k:metrics[k] for k in METRICS})


def row(k, a, b, verdict, metrics, svgs, routes):
    check(a["policy"] == b["policy"] == champion()["id"], "non-frozen evaluator")
    check(a["verified_final"] and b["verified_final"] and verdict["audited"], "no audit")
    check(a["topology"] == b["topology"], "different circuits")
    if svgs[0] == svgs[1]:
        check(verdict["decision"] not in DIRECT,"identical picture got a direction")
    return dict(id=k, status="paired", family=a["family"], n=a["scope"]["devices"],
                comparison=verdict, same=svgs[0]==svgs[1],
                **{side:reduced(q, m, sha, stage)
                   for side, q, m, sha, stage in zip("AB",(a,b),metrics,svgs,routes,strict=True)})


def family_interval(values):
    """Fixed-pseudorandom family bootstrap. No empirical precision for tiny samples."""
    if len(values)<10:
        return None
    rng = random.Random(281)
    vals = sorted(fmean(rng.choices(values, k=len(values))) for _ in range(2000))
    return [quantile(vals,.025),quantile(vals,.975)]


def signed(x):
    return 1 if x == "B" else -1 if x == "A" else 0


def contrast(data, field):
    calls = Counter(t["comparison"][field] or "defer" for t in data)
    groups = defaultdict(list)
    for t in data:
        groups[t["family"]].append(signed(t["comparison"][field]))
    values = [fmean(g) for g in groups.values()]
    b,a = calls["B"],calls["A"]
    return dict(counts=dict(calls), count=len(data), families=len(groups),
                called=b+a, coverage=ratio(b+a,len(data)), net=b-a, net_per_pair=ratio(b-a,len(data)),
                family_net=fmean(values) if values else None,
                family_interval=family_interval(values),
                family_sign_p=sign(sum(x>0 for x in values),sum(x<0 for x in values)))


def delta(rows, item, key):
    data = [(r["A"][item][key],r["B"][item][key]) for r in rows]
    pairs = [(x,y) for x,y in data if x is not None and y is not None]
    if not pairs:
        return dict(n=0)
    vals = [b-a for a,b in pairs]
    a,b = [math.fsum(g) for g in zip(*pairs)]
    return dict(n=len(vals), a=a, b=b, mean=fmean(vals), median=quantile(vals,.5),
                change=ratio(b-a,a), up=sum(d>1e-7 for d in vals), down=sum(d< -1e-7 for d in vals))


def group(evaluations):
    """Never pool scores on dissimilar opportunity sets. No raw mean across unsupported cases."""
    data = [r for r in evaluations if r["status"]=="paired"]
    covered = [r for r in data if r["comparison"]["delta"] is not None]
    reasons = Counter(s for t in data for s in t["comparison"]["reasons"])
    outcomes = Counter(t["status"] for t in evaluations)
    directions = {k:contrast(data,k) for k in ("decision","strong")}
    by_axis = {k:delta(covered,"axes",k) for k in AXES}
    metrics = {k:delta(data,"metrics",k) for k in METRICS}
    values = [r["comparison"]["delta"] for r in covered]
    return dict(
        population=len(evaluations), results=dict(outcomes), same_picture=sum(t["same"] for t in data),
        metadata_only=sum(t.get("metadata_only",False) for t in data),
        native=metrics,axes=by_axis, comparable=len(covered),unavailable=len(data)-len(covered),
        mean_delta=fmean(values) if values else None, median_delta=quantile(values,.5),
        flags=dict(reasons), **directions,
    )


def summary(rows):
    check(len(rows)>0 and len(rows) == len({v["id"] for v in rows}), "duplicate or empty lot")
    all_pairs = group(rows)
    all_pairs["by_size"] = {}
    for low,high in ((1,5),(6,10),(11,15),(16,20),(21,10**6)):
        subset = [t for t in rows if low<=t.get("n",0)<=high]
        if subset:
            all_pairs["by_size"][str(low)+"-"+str(high) if low<21 else "21+"] = group(subset)
    reasons = []
    if all_pairs["results"].get("paired",0) != len(rows):
        reasons.append("unmatched_rows")
    stat = all_pairs["decision"]
    if not stat["family_interval"] or stat["family_interval"][0] <= 0:
        reasons.append("insufficient_net_evidence")
    if stat["counts"].get("A",0):
        reasons.append("review_regressions")
    if all_pairs["unavailable"]:
        reasons.append("unassessed_rows")
    if any(t["decision"]["net"]<0 for t in all_pairs["by_size"].values()):
        reasons.append("negative_subgroup")
    all_pairs["review_queue"] = reasons
    return all_pairs


def replay(study, source):
    """Two actual historical experiments with held-fixed formalized outputs. Not an online run."""
    binding = verify(study)["files"]
    old = source == "historic"
    path = "historic/matched.gz" if old else "crossover/pairs.gz"
    check(source in ("historic","crossover"), "unregistered set")
    cfg = champion()
    rows = []
    for entry in compressed(study/path):
        if entry["status"] != "paired":
            rows.append({**entry, "status":"reference_unavailable"})
            continue
        a,b = [card(entry[k],cfg) for k in ("a","b")]
        d = paired(a,b,cfg)
        if old:
            check(d == entry["compare"], "prior score differs for "+entry["id"])
        svgs = [entry["left"],entry["right"]] if old else entry["images"]
        metrics = entry["native" if old else "metrics"]
        rows.append(row(entry["id"],a,b,d,metrics,svgs,entry["stages"]))
    return dict(schema=SCHEMA,mode=source,standard=cfg["id"], source=binding[path],
                A="form15 (re-rendered)" if old else "1a47f2b2", B="8372666c (fresh capture)",
                quality_only=True, release=False, results=summary(rows), cases=rows)

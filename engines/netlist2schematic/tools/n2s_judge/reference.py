"""Apply a locked judge to the GT library. Family ranks are context, never a decision rule."""
from __future__ import annotations

from argparse import ArgumentParser
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
import json
from pathlib import Path
from statistics import median

from .evidence import check, packed
from .material import compressed, dump_zipped, gallery, views
from .measure import AXES
from .norms import BANDS, quantile
from .observed import addition, extend
from .revision import rules, evaluate


def scores(root, configs):
    for i,(gt,(k,v,data)) in enumerate(zip(gallery(root),views(),strict=True)):
        check(gt["id"]==k, "mixed GT features")
        rec = extend(gt["record"],addition(v,data))
        out = dict(id=k, family=rec["family"], partition=gt["split"],
                   old_status=gt["state"], devices=rec["scope"]["devices"],
                   jumps=rec["scope"]["jumps"], results={})
        for cfg in configs:
            q = evaluate(rec,cfg)
            out["results"][cfg["id"]] = dict(score=q["index"],axes=q["axes"],
                                             risks=q["risks"],state=q["state"])
            out["group"] = q["scale_group"]
        yield out
        if i%1000==999:
            print(i+1,flush=True)


def summarize(root,cfg,*,input_file="gt.gz"):
    intervals = defaultdict(lambda:defaultdict(list))
    count = Counter()
    for row in compressed(root/input_file):
        q = row["results"][cfg["id"]]
        seg = row["partition"]
        count[f"{seg}/all"]+=1
        if q["score"] is None:
            count[f"{seg}/missing"]+=1
            continue
        count[f"{seg}/scored"]+=1
        if row["old_status"]!="full":
            count[f"{seg}/other"]+=1
            continue
        count[f"{seg}/complete"]+=1
        # Weight families equally *within* a size group, including the diagnostic control bands.
        for k,x in {"index":q["score"],**q["axes"]}.items():
            if x is None:
                continue
            for b in (row["group"],"all"):
                intervals[seg,b,k][row["family"]].append(x)
    tables = {}
    norms = {}
    for (seg,b,k),families in sorted(intervals.items()):
        values = sorted(round(median(vals),6) for vals in families.values())
        if seg=="fit" and b!="all" and k=="index":
            norms[b]=values
        tables[f"{seg}/{b}/{k}"] = dict(families=len(values),n=sum(map(len,families.values())),
                q=[round(quantile(values,p),5) for p in (.10,.25,.50,.75,.90)])
    check(all(len(norms[b])>=25 for b in BANDS), "insufficient GT evidence")
    return dict(policy=cfg["id"], version=cfg["version"],n=sum(n for k,n in count.items() if k.endswith("/all")),
                counts=dict(count),training=norms,summaries=tables)


def position(card,summary):
    check(card["policy"]==summary["policy"],"wrong reference family")
    group = card["scale_group"]
    if card["index"] is None or card["stage"] not in ("final","reference"):
        return None
    x = round(card["index"],6)
    v = summary["training"][group]
    return dict(band=group, families=len(v),median=median(v),
                percentile=round(50*(bisect_left(v,x)+bisect_right(v,x))/len(v),2),
                scope="GT-fit consecutive size group. Context only, not a vote.")


if __name__ == "__main__":
    ap = ArgumentParser()
    ap.add_argument("study",type=Path)
    a = ap.parse_args()
    cfg = rules()
    f = a.study/"gt.gz"
    if not f.is_file():
        dump_zipped(f,scores(a.study,[rules("r30"),cfg]))
    result = summarize(a.study,cfg)
    print(result["counts"])
    for split in ("fit","holdout"):
        print(split,result["summaries"][split+"/all/index"])
    table = a.study/"reference-r31.json"
    if not table.exists():
        with table.open("xb") as out:
            out.write(packed(result))
    check(packed(result)==table.read_bytes(),"changed reference distribution")

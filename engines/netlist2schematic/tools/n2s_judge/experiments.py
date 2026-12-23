"""One arrow of the double loop: frozen diagrams, different versions of the judge.

Every policy sees A then B in canonical order. Reader votes are only used
after scoring, never as numeric features or to break ties.
"""
from __future__ import annotations

from collections import Counter,defaultdict
import math
from pathlib import Path

from . import revision,challenger
from .ballot import summary
from .evidence import check,digest,packed

DIRECTIONS=("A","B")
TRIALS=("r31","guard","joint","posture","coherence")


def card(obs,cfg):
    return challenger.assess(obs,cfg) if "page" in cfg else revision.evaluate(obs,cfg)


def paired(x,y,cfg,*,equivalent=False):
    method=challenger.compare if "page" in cfg else revision.compare
    return method(x,y,cfg,equivalent=equivalent)


def decide(data,cfg):
    a,b=[card(obs,cfg) for obs in data]
    return paired(a,b,cfg)


def scorecards(rows,cfg):
    for section,v,features in rows:
        a,b=[card(o,cfg) for o in features]
        d=paired(a,b,cfg,equivalent=v.get("mode") in ("terminals","isomorphic"))
        if v.get("status")=="control" and not d["direction"] and (
                set(a["risks"]+b["risks"])=={"label_discontinuity"}):
            # Directional sensitivity on explicitly constructed broken probes
            # stays in its own column. Never treat a non-score as a valid call.
            val=math.fsum(d["contributions"].values())
            d["control_direction"]="A" if val< -1e-8 else "B" if val>1e-8 else "tie"
        yield section,{**v,**d}


def sections(rows):
    sets=defaultdict(list)
    for section,row in rows:
        key=section.split("/")
        group="candidate/"+key[1] if key[0] in ("test","development","validation") else section
        sets[group].append(row)
    return sets


def metrics(rows,key):
    score=summary(rows,key)
    score["net"]=score["hit"]-score["miss"]
    score["rates"]={
        "called_hit": score["hit"]/score["both"] if score["both"] else None,
        "coverage": score["both"]/score["clear"] if score["clear"] else None,
        "net_per_clear": score["net"]/score["clear"] if score["clear"] else None,
    }
    score["all"]=dict(Counter(str(r.get(key)) for r in rows))
    score["confusion"]={t:dict(Counter(str(r.get(key)) for r in rows if r["target"]==t))
                        for t in sorted(set(r["target"] for r in rows))}
    return score


def joint(a,b,key="decision"):
    """Paired opinion changes with abstentions in the denominator.

    The sign test is meaningful only for independent exchangeable, clear
    labelled units. Never use a row bootstrap with repeated circuits.
    """
    events=Counter()
    for x,y in zip(a,b,strict=True):
        check((x["id"],x["target"],x.get("ordinal"))==(y["id"],y["target"],y.get("ordinal")),
              "not a paired experiment")
        vote=x["target"]
        if vote not in DIRECTIONS:
            continue
        def verdict(t):
            return ("correct" if t.get(key)==vote else
                    "wrong" if t.get(key) in DIRECTIONS else "defer")
        events[verdict(x)+"_to_"+verdict(y)]+=1
    gain=events["wrong_to_correct"]
    loss=events["correct_to_wrong"]
    common=sum(n for k,n in events.items() if "defer" not in k)
    return dict(counts=dict(events),common=common,gain=gain,loss=loss,
                same=sum(events[k] for k in ("correct_to_correct","wrong_to_wrong")))


def screen(root):
    from .page_study import development,signature
    data=list(development(root))
    policy={"r31":revision.rules()}
    for variant in TRIALS[1:]:
        policy[variant]=challenger.variant(variant)
    results={}
    previous=None
    for k,cfg in policy.items():
        sets=sections(scorecards(data,cfg))
        result={}
        for n,rows in sets.items():
            result[n]={f:metrics(rows,f) for f in ("direction","decision","strong")}
            if previous is not None:
                result[n]["paired"]=joint(previous[n],rows)
        if previous is None:
            previous=sets
        results[k]=result
    return dict(signature=signature(),policies={k:d["id"] for k,d in policy.items()},
                controls=digest((root/"dev"/("pages-"+signature()[:10]+".gz")).read_bytes()),
                results=results)


if __name__=="__main__":
    import argparse
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    args=p.parse_args()
    r=screen(args.root)
    for k,s in r["results"].items():
        print(k," ".join(key+" "+" ".join(str(q["hit"])+"/"+str(q["both"])
            for q in [v["direction"],v["decision"],v["strong"]]) for key,v in s.items()),flush=True)
    with (args.root/"challenge-screen.json").open("xb") as f:
        f.write(packed(r))

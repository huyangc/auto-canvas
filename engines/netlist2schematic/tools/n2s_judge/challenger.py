"""Pre-release challenger for the second (judge) loop. Production cannot import it.

Score the same facts as R3.1. Allocate part of the existing domains to
visible sheet-wide frame evidence. Keep single cues and small differences
challengeable. No image name, order, identity or vote appears in the decision.
"""
from __future__ import annotations

from pathlib import Path

from . import revision
from .evidence import check, digest, packed
from .judge import weighted
from .norms import mix
from .page import VERSION

DOMAIN={
    "organization": ("rail","level"),
    "trace": ("corridor",),
    "axis": ("passive_tail","bilateral","orbit"),
    "access": ("mirrored_loads","island","elbow","turn","lead")
}
BASE={
    "rail":.36, "level":.045, "corridor":.11,
    "passive_tail":.20,"bilateral":.075,"orbit":.25,
    "mirrored_loads":.16,"island":.22,"elbow":.08,"turn":.065,"lead":.055,
}


def variant(prototype):
    p=revision.rules("r31")
    page=dict(BASE)
    if prototype=="posture":
        page.update(rail=.48,level=.08,corridor=.17,mirrored_loads=.19,bilateral=.11)
    elif prototype=="guard":
        page.update(rail=.27,level=.03,corridor=.07,mirrored_loads=.10,bilateral=.05)
    elif prototype=="coherence":
        page.update(rail=.40,level=.035,corridor=.14,mirrored_loads=.16,
                    bilateral=.03,turn=.0,orbit=.42)
    else:
        check(prototype=="joint","unknown prototype")
    cfg=dict(p, version="R3.2-"+prototype, parent=p["id"], page=page)
    if prototype!="guard":
        cfg["weights"]=dict(block=13,axis=19,order=8,access=8,trace=33,label=6,organization=13)
    cfg["challenge_sources"]={f:digest(Path(__file__).with_name(f).read_bytes().replace(
        b"\r\n",b"\n")) for f in ("page.py","challenger.py","orbits.py")}
    cfg.pop("id")
    revision.validate(cfg)
    for keys in DOMAIN.values():
        check(sum(page[k] for k in keys)<.80, "old evidence must remain")
    return {**cfg,"id":digest(packed(cfg))}


def assess(rec, cfg):
    card=revision.evaluate(rec,cfg)
    page=rec["page"]
    check(page["version"]==VERSION,"changed frame evidence")
    if rec["stage"]=="sketch":
        check(page["rail"] is None and page["markers"] is None,"sketch saw the final rendering")
    before=dict(card["axes"])
    terms={}
    for domain,fields in DOMAIN.items():
        value=before[domain]
        if value is None:
            continue
        for key in fields:
            if not cfg["page"][key]:
                continue
            val=mix(page[key])
            if val is None:
                continue
            check(revision.numeric(val,0.,1.000001), "invalid page evidence")
            weight=cfg["page"][key]
            value+=weight*(100*(1-min(1.,val))-before[domain])
            terms[key]=dict(axis=domain,count=page[key][0],weight=weight,loss=val)
        card["axes"][domain]=value
    card.update(page=page,page_terms=terms,before_page=before)
    if not card["risks"]:
        card["index"]=weighted(card["axes"],cfg["weights"])
    return card


def _agreement(a,b):
    """Dropping a gain from an unmeasured page is preferable to guessing."""
    return {k:v["count"] for k,v in a["page_terms"].items()}=={
        k:v["count"] for k,v in b["page_terms"].items()}


def compare(a,b,cfg,*,equivalent=False):
    d=revision.compare(a,b,cfg,equivalent=equivalent)
    if not _agreement(a,b):
        return {**d,"decision":"unknown","direction":None,"delta":None,"strong":None,
                "advisory":None,"reasons":[*d["reasons"],"frame.coverage"]}
    if d["decision"] not in ("A","B"):
        return d
    old,new=(a,b) if d["decision"]=="B" else (b,a)
    conflicts=[]
    for k,limit in (("rail",.42),("orbit",.19),("passive_tail",.45),("island",.55),
                    ("corridor",.35),("mirrored_loads",.55)):
        x,y=old["page_terms"].get(k),new["page_terms"].get(k)
        if x and y and y["loss"]-x["loss"]>limit:
            conflicts.append("frame."+k)
    # One discontinuous predicate (an intrusion or an arm permutation) need not
    # represent an important visual change. Require an independent domain too.
    signed=[abs(v) for v in d["contributions"].values()]
    if (len(signed)>1 and max(signed)>.85*sum(signed)
            and max(abs(d["contributions"].get(k,0)) for k in ("block","order"))>=max(signed)):
        conflicts.append("frame.single_relation")
    if conflicts:
        return {**d,"decision":"review","strong":None,"reasons":conflicts}
    return d


def order(entries,cfg):
    check(all(set(e)=={"rank","ink","sketch"} and e["sketch"]["stage"]=="sketch"
              and not e["sketch"]["audit"] for e in entries),"drafts only")
    ids=[e["rank"] for e in entries]
    check(ids==sorted(set(ids)),"proposal order or duplicate")
    if not ids:
        return dict(anchor=None,first=None,order=[],comparisons={},reason="no_verified_proposals")
    anchor=ids[0]
    cards={r["rank"]:assess(r["sketch"],cfg) for r in entries}
    comp={k:compare(cards[anchor],cards[k],cfg) for k in ids[1:]}
    supported=[k for k,v in comp.items() if v["decision"]=="B"]
    first=max(supported,key=lambda i:round(comp[i]["delta"],7)) if supported else anchor
    return dict(anchor=anchor,first=first,order=[first]+[i for i in ids if i!=first],
                comparisons=comp,reason="supported_gain" if supported else "keep_original_order")

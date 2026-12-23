"""Secondary field check. Hide the two real algorithm vintages when looking at final diagrams.

This is an audit of every decisive call and some non-calls. The drawings
may have been seen in earlier research. It is not the prospective transfer test.
"""
from __future__ import annotations

from argparse import ArgumentParser
import json
from pathlib import Path

from .blind import key
from .evidence import check, digest, packed
from .material import compressed
from .paired_example import pin, view
from .plates import image, plate, render
from .revision import rules
from .trace import write_once


def mapping(root):
    records = list(compressed(root/"historic/matched.gz"))
    check(len(records)==len({t["id"] for t in records})==352,"archive cohort")
    groups = []
    p = rules()["id"]
    for x in records:
        if x.get("status")!="paired":
            continue
        check(p == x["version"],"unknown policy")
        vote=x["compare"]["decision"]
        if x["left"]==x["right"]:
            check(vote not in ("A","B"),"identical images received a verdict")
            continue
        groups.append(dict(id=x["id"],a="early",b="current",votes=vote if vote not in "AB" else "call",
                           hashes=[x["left"],x["right"]]))
    original=[]
    groups.sort(key=lambda x:key(x["id"],"vintage/stratum"))
    for s,cap in (("call",352),("review",13),("tie",6)):
        original.extend(x for x in [r for r in groups if r["votes"]==s][:cap])
    original.sort(key=lambda x:key(x["id"],"vintage/mask"))
    trials=[]
    for i,x in enumerate(original):
        trials.append(dict(id=x["id"],a=x["a"],b=x["b"],ordinal=i,swap=bool(i%2),
                           stamps=x["hashes"],groups=[x["votes"]]))
    controls=sorted(trials,key=lambda x:key(x["id"],"vintage/control"))
    trials.extend({**x,"repeat":True,"swap":not x["swap"]} for x in controls[:10])
    trials.extend({**x,"identical":True,"b":x["a"],"stamps":x["stamps"][:1]*2} for x in controls[-4:])
    trials.sort(key=lambda x:key((x["ordinal"],x.get("repeat"),x.get("identical")),"vintage/reading"))
    result={}
    for i,x in enumerate(trials):
        a,b=(x["b"],x["a"]) if x["swap"] else (x["a"],x["b"])
        stamps=x.pop("stamps")
        result["T"+str(i+1).zfill(3)] = dict(**x,left=a,right=b, images=stamps[::-1] if x["swap"] else stamps)
    return result


def masked(root,old):
    expected = json.loads((root/"historic/input.json").read_bytes())
    check(expected == pin(root,old), "different inputs")
    folder=root/"reading"/"vintage"
    folder.mkdir(exist_ok=True,parents=True)
    trials=mapping(root)
    write_once(folder/"T-key.json",trials)
    print(len(trials),"questions",digest(packed(trials)),flush=True)
    def jobs():
        batch=[]
        for n,(label,t) in enumerate(trials.items(),1):
            k=t["id"]
            data=dict(early=view(root,old,expected["rows"][k],k)[1],current=image(root,k,"incumbent"))
            sides=[data[t[side]] for side in ("left","right")]
            check([digest(svg) for svg in sides]==t["images"], "render drift")
            batch.append([(label+"   "+col,svg) for col,svg in zip(("LEFT","RIGHT"),sides)])
            if len(batch)==2 or n==len(trials):
                yield plate(folder/"T"/(str((n+1)//2).zfill(3)+".png"),batch,640,386)
                batch=[]
    render(jobs())


if __name__=="__main__":
    p=ArgumentParser()
    p.add_argument("root",type=Path)
    p.add_argument("archive",type=Path)
    a=p.parse_args()
    masked(a.root.resolve(),a.archive.resolve())

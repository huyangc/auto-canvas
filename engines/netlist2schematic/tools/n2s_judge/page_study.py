"""Development comparisons are never reused as an unseen evaluation."""
from __future__ import annotations

import json
from pathlib import Path
from zipfile import ZipFile

from .ballot import panel
from .evidence import observer, digest, check
from .history import _raw, _thawed
from .material import compressed, dump_zipped, read_final, views
from .observed import enhanced
from .page import page
from .paired_example import view, actual
from .rebind import history


def signature():
    return digest(b"".join(Path(__file__).with_name(f).read_bytes().replace(b"\r\n",b"\n")
                           for f in ("page.py","orbits.py")))


def known_pairs(root):
    for name,readers in [("development","A"),("validation","A"),("test","AB")]:
        for row in panel(root,name,readers)[0]:
            yield name,row


def prototype(root, earlier):
    """Read the development set only. Bind each feature vector to a verified image."""
    groups={}
    for part,w in known_pairs(root):
        ranks=groups.setdefault(w["id"],set())
        ranks.update([w["a"],w["b"]])
    reviewed={r["id"] for r in panel(root,"vintage","T")[0]}
    refs=json.loads((root/"historic/input.json").read_bytes())["rows"]
    lookup={v["id"]:v for v in compressed(root/"historic/matched.gz")}
    api=observer()
    for i,k in enumerate(sorted(set(groups)|reviewed),1):
        records={}
        with ZipFile(root/"pools"/(k+".zip")) as z:
            snapshot=json.loads(z.read("pool.json"))
            for j in sorted(groups.get(k,[])):
                before=snapshot["candidates"][j]
                records[str(j)]=dict(image=before["svg"],finished=page(read_final(z,before,root),"final"),
                                     sketch=page(api.thaw(before["drawing"]),"sketch"))
            if k in reviewed:
                A,svg,_=view(root,earlier,refs[k],k)
                check(digest(svg)==lookup[k]["left"],"changed early snapshot")
                records["early"]=dict(image=digest(svg),finished=page(A,"final"))
                before=snapshot["incumbent"]
                check(before["svg"]==lookup[k]["right"],"changed live snapshot")
                records["live"]=dict(image=before["svg"],finished=page(read_final(z,before,root),"final"))
        yield dict(id=k,records=records,signature=signature())
        if i%50==0:
            print(i,flush=True)


def human_illustrations():
    for k,scene,data in views("natural"):
        yield ("natural",k),scene
    for group in ("engineer","axis","natural-formal"):
        for k,v in _thawed(group).items():
            yield (group,k),v


def development(root):
    features={}
    for t in compressed(root/"dev"/("pages-"+signature()[:10]+".gz")):
        check(t["signature"]==signature(),"page features stale")
        features[t["id"]]=t["records"]
    cache={}
    for name,pair in known_pairs(root):
        k=pair["id"]
        if k not in cache:
            cache[k]=enhanced(root,k)
        for stage in ("sketch","finished"):
            items=[]
            for key in ("a","b"):
                i=pair[key]
                rec=cache[k]["candidates"][i]
                feat=features[k][str(i)]
                check(rec["svg"]==feat["image"],"shortlist drift")
                items.append({**rec[stage],"page":feat[stage]})
            yield name+"/"+stage,pair,items
    vintage={v["id"]:v for v in compressed(root/"historic/matched.gz")}
    for pair in panel(root,"vintage","T")[0]:
        k=pair["id"]
        t=vintage[k]
        yield "T",pair,[{**t["a"],"page":features[k]["early"]["finished"]},
                        {**t["b"],"page":features[k]["live"]["finished"]}]
    images=dict(human_illustrations())
    for t in history(root):
        if not t["source"].startswith("human/"):
            continue
        k=t["id"]
        if t["group"]=="natural":
            ids=(("natural",k),("natural-formal",k))
        elif t["group"].startswith("axis"):
            ids=(("axis",k+"-old"),("axis",k+"-new"))
        else:
            ids=(("engineer",k+"-A"),("engineer",k+"-B"))
        items=[]
        for name,key in zip(("left","right"),ids):
            v=images[key]
            check(v.circuit.identity==t[name]["topology"],"circuit drift")
            items.append({**t[name],"page":page(v,t[name]["stage"])})
        yield t["source"],dict(id=k,target=t["truth"] if t["truth"]!="tie" else "T",
                               status=t["status"],mode=t["mode"]),items


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("study",type=Path)
    parser.add_argument("earlier",type=Path)
    a=parser.parse_args()
    dump_zipped(a.study/"dev"/("pages-"+signature()[:10]+".gz"),prototype(a.study,a.earlier))

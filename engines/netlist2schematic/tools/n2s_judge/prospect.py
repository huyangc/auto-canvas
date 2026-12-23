"""Select transfer circuits by eligibility and a fixed family lottery, before generating results."""
from __future__ import annotations

from collections import Counter,defaultdict
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from .evidence import check,digest,observer,packed
from .history import cached
from .material import archive,compressed,lock,rows
from .norms import band
from .protocol import uniform,BASE
from .source_check import external_ports

SCHEME="R31-abstract/20261221/A"
LIMIT=300


def export(choices,local):
    runtime=local/"datasets/analog-canvas-eval-100-20261208/runtime/abstract-api.mjs"
    args=[os.getenv("JUDGE_NODE","node"),str(Path(__file__).with_name("abstract.mjs")),
          str(runtime),str(local/"n2s-readability-study-20261212/gallery")]
    packets=b"\n".join(packed(dict(id=k,digest=x["digest"])) for k,x in choices.items())
    result=subprocess.run(args,input=packets,capture_output=True,timeout=360)
    check(result.returncode==0,"export error "+str(result.stderr[-270:]))
    outputs=[json.loads(b) for b in result.stdout.splitlines()]
    check([x["id"] for x in outputs]==list(choices),"export shape changed")
    return outputs


def preflight(reference,request,folder):
    api=observer()
    from readability.evidence import fingerprint
    from netlist2schematic.layout import place_and_route as par,structured_placement as sp
    from readability.native import native
    if request.get("status")!="ready":
        return ("export" if "changed connections" not in request.get("error","") else "conversion"),None
    if re.search(r'(?im)^\s*\.(?:inc(?:lude)?|lib|control|exec|load|shell|save)\b',request["source"]):
        return "external_input",None
    src=folder/"sample.cir"
    src.write_bytes(request["source"].encode())
    try:
        gt=native(reference).circuit
        obj=sp.to_document(sp.parse_netlist(src,cell=request["cell"]))
        parts=obj["components"]
        types={d["id"]:d["symbol"] for d in parts}
        ports={(d["id"],p):w for d in parts for p,w in d["nodes"].items()}
        supply=frozenset(n for n in obj["nets"] if par.power_marker_sym(n))
        formal=external_ports(src,request["cell"],parts,obj["nets"])
        source=api.model.Circuit(types,ports,supply,formal)
    except (ValueError,TypeError,RuntimeError,KeyError,IndexError,AttributeError) as exc:
        return "intake_"+type(exc).__name__,None
    result=api.equiv(gt,source)
    if result not in ("isomorphic","terminals"):
        return result,None
    check(fingerprint(gt)==fingerprint(source),"family misalignment")
    return "eligible",dict(identity=source.identity,match=result,family=fingerprint(source),
                           devices=len(types),cell=request["cell"],seed=20261029,iterations=20000,
                           source=digest(src.read_bytes()),text=request["source"],
                           gt=reference["id"],project_sha256=reference["digest"])


def create(root,local):
    observer()
    meta={row["id"]:row for row in rows(archive("data/r21-gallery.csv"))}
    excludes={t["family"] for t in lock(root).values()}|{t["family"] for t in cached(root)}
    excludes|={x["family"] for x in meta.values() if x["partition"]!="holdout"}
    eligible={k for k,v in meta.items()if v["partition"]=="holdout" and v["state"]=="full"
              and 5<=int(v["n"])<=24 and v["family"] not in excludes}
    choices={t["id"]:t for t in compressed(archive("_local/gt.jsonl.gz")) if t["id"] in eligible}
    check(choices.keys()==eligible,"incomplete database")
    exported=export(choices,local)
    stats=Counter()
    unique={}
    with tempfile.TemporaryDirectory(dir=root) as sub:
        for obj in sorted(exported,key=lambda x:uniform(x["id"],SCHEME+"/pick")):
            name=obj["id"]
            ok,entry=preflight(choices[name],obj,Path(sub))
            stats[ok]+=1
            if not entry:
                continue
            family=meta[name]["family"]
            check(entry["family"]==family and family not in excludes,"transfer overlap")
            unique.setdefault(family,entry)
    # Equal chances for different topology families within each size band.
    # Include the rarer larger circuits before filling in with smaller ones.
    pools=defaultdict(list)
    for f,row in unique.items():
        pools[band(row["devices"])].append(row)
    take=[]
    for group in pools.values():
        group.sort(key=lambda r:uniform(r["family"],SCHEME+"/size"))
    while len(take)<LIMIT and any(pools.values()):
        for k in sorted(pools):
            if len(take)<LIMIT and pools[k]:
                take.append(pools[k].pop())
    take.sort(key=lambda r:uniform(r["family"],SCHEME+"/mix"))
    return dict(scheme=SCHEME,engine=BASE,initial=len(eligible),intake=dict(stats),
                unique=len(unique),bands=dict(Counter(band(t["devices"]) for t in take)),
                rows={"X"+str(j+1).zfill(3):dict(t,split="transfer")for j,t in enumerate(take)})


def main():
    import argparse
    p=argparse.ArgumentParser()
    p.add_argument("root",type=Path)
    p.add_argument("local",type=Path)
    args=p.parse_args()
    dest=args.root/"transfer"
    dest.mkdir(exist_ok=True)
    selected=create(args.root,args.local)
    print({k:v for k,v in selected.items()if k!="rows"})
    print(len(selected["rows"]),"new families",digest(packed(selected)))
    check(len(selected["rows"])>=60,"too few samples")
    f=dest/"inputs.json"
    if not f.exists():
        with f.open("xb")as file:
            file.write(packed(selected))
    check(f.read_bytes()==packed(selected),"changed candidate registry")


if __name__=="__main__":
    main()

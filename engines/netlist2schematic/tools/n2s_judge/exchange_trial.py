"""Compare two frozen versions on *all* matched, visibly different, new test pairs."""
from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
from zipfile import ZipFile

from .ballot import panel
from .blind import key
from .challenger import variant
from .collect import FILES
from .crossover import REGISTRY, cohort
from .evidence import check, digest, from_bytes, packed
from .experiments import card, paired, metrics, joint
from .field import HERE
from .material import compressed, dump_zipped
from .observed import observe
from .page import page
from .paired_example import actual
from .plates import plate, render
from .revision import rules
from .trace import write_once

SEALED=HERE/"locks"/"r32.json"
DATA="crossover"


def precommit(root):
    live=cohort(root)
    check(REGISTRY.read_bytes().strip()==packed(live),"different registry")
    def sha(f):
        return digest((HERE/f).read_bytes().replace(b"\r\n",b"\n"))
    return dict(primary=variant("joint"), comparator=rules("r31")["id"],
                registry=sha("locks/test32.json"),
                development=digest((root/"challenge-screen.json").read_bytes()),
                sources={f:sha(f) for f in ("CROSSOVER.md","CHALLENGE.md","experiments.py",
                                             "page_study.py","exchange_trial.py")},
                actual={k:digest((root/DATA/(k+".zip")).read_bytes()) for k in live["cases"]})


def verify(root):
    check(SEALED.read_bytes().strip()==packed(precommit(root)), "challenger or evidence changed")


def ledger(root):
    verify(root)
    rows=json.loads(REGISTRY.read_bytes())["cases"]
    for k,row in rows.items():
        with ZipFile(root/DATA/(k+".zip")) as z:
            result=json.loads(z.read("state.json"))
            check(result["id"]==k and result["expected"]==row, "wrong estimator arm")
            yield k,result


def images(root,k,stamps):
    with ZipFile(root/DATA/(k+".zip")) as z:
        left=z.read(FILES[1])
    right=actual(root/"transfer",k)[1][1]
    check([digest(left),digest(right)]==stamps,"inconsistent comparison")
    return [left,right]


def trial_map(root):
    cases=[]
    for k,t in ledger(root):
        if t["status"]=="paired" and t["images"][0]!=t["images"][1]:
            cases.append((k,t["images"]))
    cases.sort(key=lambda r:key(r[0],"xv/mask"))
    check(cases,"no distinct images produced")
    items=[dict(id=k,images=img,a=0,b=1,ordinal=n,swap=bool(n%2),groups=["crossover"])
           for n,(k,img) in enumerate(cases)]
    control=sorted(items,key=lambda x:key(x["id"],"xv/repeat"))
    items.extend({**x,"repeat":True,"swap":not x["swap"]} for x in control[:10])
    items.extend({**x,"identical":True,"b":0,"images":x["images"][:1]*2} for x in control[-4:])
    items.sort(key=lambda x:key((x["ordinal"],x.get("repeat"),x.get("identical")),"xv/test"))
    index={}
    for n,item in enumerate(items,1):
        if item["swap"]:
            item["images"]=item["images"][::-1]
        i,j=(item["b"],item["a"]) if item["swap"] else (item["a"],item["b"])
        index["C"+str(n).zfill(3)]=dict(**item,left=i,right=j)
    return index


def prepare(root):
    keys=trial_map(root)
    folder=root/"reading"/DATA
    folder.mkdir(exist_ok=True,parents=True)
    write_once(folder/"C-key.json",keys)
    rows=dict(ledger(root))
    def plates():
        part=[]
        for i,(label,t) in enumerate(keys.items(),1):
            k=t["id"]
            pair=images(root,k,rows[k]["images"])
            sides=[pair[t[name]] for name in ("left","right")]
            check([digest(p) for p in sides]==t["images"],"wrong presentation")
            part.append([(label+"   "+side,svg) for side,svg in zip(("LEFT","RIGHT"),sides)])
            if i%2==0 or i==len(keys):
                yield plate(folder/"C"/(str((i+1)//2).zfill(3)+".png"),part,569,341)
                part=[]
    render(plates())
    print("Ballot rows",len(keys),flush=True)


def read_pair(root,k,t):
    if t["status"]!="paired":
        return dict(id=k,status=t["status"],error=t.get("error"))
    with ZipFile(root/DATA/(k+".zip")) as z:
        left=[z.read(n) for n in FILES]
    source,right,_=actual(root/"transfer",k)
    check(digest(source)==t["expected"]["source"], "source mismatch")
    a,b=[from_bytes(source,files,root) for files in (left,right)]
    check(a.circuit.identity==b.circuit.identity, "wrong graph")
    check(a.proof["style"]==b.proof["style"] and a.proof["dependencies"]==b.proof["dependencies"],
          "incomparable style")
    check([v.proof["svg"] for v in [a,b]]==t["images"],"SVG changed")
    obs=[{**observe(v,"final"),"page":page(v,"final")} for v in [a,b]]
    return dict(id=k,status="paired",family=t["expected"]["family"],a=obs[0],b=obs[1],
                images=t["images"],stages=t["stages"],metrics=[v.proof["metrics"] for v in [a,b]])


def consensus(x,y):
    if x==y and x in ("A","B","tie"):
        return x
    return "unknown" if "unknown" in (x,y) else "review"


def analyze(root):
    verify(root)
    for path,expected in json.loads((HERE/"locks"/"reader-c.json").read_bytes()).items():
        check(digest((root/path).read_bytes())==expected,"different answers")
    responses,receipt=panel(root,DATA,"C")
    check(json.loads((root/"reading"/DATA/"C-key.json").read_bytes())==trial_map(root),
          "trial order changed")
    by_id={t["id"]:t for t in responses}
    path=root/DATA/"pairs.gz"
    if not path.exists():
        dump_zipped(path,(read_pair(root,k,t) for k,t in ledger(root)))
    rows=list(compressed(path))
    check(len(rows)==len({t["id"] for t in rows})==120,"incomplete")
    cfgs=[rules(),variant("joint")]
    tallies=[]
    for item in rows:
        k=item["id"]
        if item["status"]!="paired" or item["images"][0]==item["images"][1]:
            continue
        case=by_id[k]
        check(case["readers"]["C"]["images"]==item["images"], "answer drift")
        ds=[paired(*[card(item[s],cfg) for s in ("a","b")],cfg) for cfg in cfgs]
        result={**case,"first":"A","second":"B"}
        for field in ("direction","decision","strong"):
            a,b=[d.get(field) for d in ds]
            result.update({"r31_"+field:a,"r32_"+field:b,"common_"+field:consensus(a,b)})
        tallies.append(result)
    check(len(tallies)==len(responses),"missing response")
    stats={k:metrics(tallies,k) for k in tallies[0] if k.startswith(("r31_","r32_","common_"))
           or k in ("first","second")}
    table=joint([{**r,"decision":r["r31_decision"]} for r in tallies],
                [{**r,"decision":r["r32_decision"]} for r in tallies])
    return dict(ballot=receipt,summary=stats,paired=table,results=dict(Counter(
        t["status"] if t["status"]!="paired" or t["images"][0]!=t["images"][1] else "same"
        for t in rows)),measurements=digest(path.read_bytes()))


if __name__=="__main__":
    from argparse import ArgumentParser
    p=ArgumentParser()
    p.add_argument("root",type=Path)
    p.add_argument("mode",choices=["seal","blind","result"])
    args=p.parse_args()
    if args.mode=="seal":
        stamp=packed(precommit(args.root))
        with SEALED.open("xb") as f:
            f.write(stamp+b"\n")
    elif args.mode=="blind":
        prepare(args.root)
    else:
        data=analyze(args.root)
        write_once(args.root/DATA/"report.json",data)
        print(data["results"],data["ballot"])
        for k,v in data["summary"].items():
            print(k,*(v[n] for n in ("hit","both","clear","forced","net")))
        print(data["paired"])

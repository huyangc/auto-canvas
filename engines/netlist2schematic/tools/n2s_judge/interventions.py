"""Neutral transformations, lost wires and negative readability checks on one fixed population."""
from __future__ import annotations

from collections import Counter, defaultdict
import json
from pathlib import Path
from zipfile import ZipFile

from .controls import detour, disconnected, labels, neutral, transform
from .evidence import check, digest, packed
from .material import lock, read_final
from .observed import observe
from .revision import compare, evaluate, rules


def alterations():
    return {
        "translation": lambda v: transform(v, delta=(257., -617.)),
        "mirror": lambda v: transform(v, flip=True),
        "rename": lambda v: transform(v, rename=True),
        "reorder": lambda v: transform(v, reorder=True),
        "subdivide": lambda v: transform(v, split=True),
        "composition": lambda v: transform(v, delta=(-124, 500), flip=True,rename=True,reorder=True,split=True),
        "detour": detour, "obscure": labels, "disconnect": disconnected}


def revisit(root, cfg):
    result = defaultdict(Counter)
    exceptions = []
    for n,k in enumerate(lock(root)):
        with ZipFile(root/"pools"/(k+".zip")) as z:
            source = json.loads(z.read("pool.json"))
            view = transform(read_final(z,source["incumbent"],root))
        a = evaluate(observe(view,"control"),cfg)
        for name, op in alterations().items():
            v = op(view)
            if v is None:
                result[name]["not_applicable"] += 1
                continue
            b = evaluate(observe(v,"control"),cfg)
            issue = None
            if name=="disconnect":
                success = (b["index"] is None and any(t in b["risks"] for t in
                           ("unconnected_pins","split_signal","label_discontinuity")))
                if not success:
                    issue = {"disconnect":b["risks"]}
                status = "blocked"
            elif name in ("obscure","detour"):
                if a["index"] is None or b["index"] is None:
                    result[name]["no_score"] += 1
                    continue
                metric = "label" if name=="obscure" else "trace"
                if a["axes"][metric]-b["axes"][metric] < 1.e-7 or a["index"]-b["index"] < 1.e-7:
                    issue = {"loss":a["index"]-b["index"]}
                status = "lower"
            else:
                issue = neutral(a,b)
                if a["index"] is not None and (b["index"] is None or abs(a["index"]-b["index"])>1.e-6):
                    issue["index"] = b["index"]
                if "orientation" in a:
                    before = a["orientation"]
                    after = b["orientation"]
                    if before is not None and name in ("mirror","composition"):
                        before = -before
                    if before!=after:
                        issue["convention"] = [before,after]
                status = "same"
            if issue:
                exceptions.append(dict(id=k,op=name,details=issue))
                status = "failed"
            result[name][status] += 1
        if n%50==49:
            print(n+1, "failures",len(exceptions),flush=True)
    return dict(policy=cfg["id"],counts=dict(result),errors=exceptions)


if __name__=="__main__":
    from argparse import ArgumentParser
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("root",type=Path)
    cli.add_argument("--output",type=Path,required=True)
    a = cli.parse_args()
    data = revisit(a.root,rules())
    print(data["counts"],data["errors"][:5])
    if a.output.exists():
        check(a.output.read_bytes()==packed(data),"different response to controls")
    else:
        with a.output.open("xb") as f:
            f.write(packed(data))

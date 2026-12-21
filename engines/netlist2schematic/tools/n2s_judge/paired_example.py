"""Loop G field example. Compare two *real* historical runs under one renderer.

The older rail renderer is incompatible with the new formal audit. Render
ALL saved older placements and routes under the current style. Never search or
reroute, never substitute another drawing on error. The current run is an
unmodified incumbent captured during R3.0; do not promote any suggestion.
"""
from __future__ import annotations

from argparse import ArgumentParser
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from .collect import FILES, free_ram
from .evidence import ENGINE, check, digest, from_bytes, observer, packed, strict_drawing
from .material import compressed, dump_zipped, lock
from .observed import observe
from .provenance import require
from .revision import evaluate, compare, rules

VERSION = "archive-1"


def pin(root, old):
    require(root)
    rows = {}
    for k,cfg in lock(root).items():
        paths = list((old/k).glob("*-placement.json"))
        check(len(paths) == 1, "need only one actual native placement per case")
        snap = paths[0].read_bytes()
        old_json = json.loads(snap)
        check(old_json["validation"]["valid"] is True, "unverified historical placement")
        check(old_json["source_sha256"] == cfg["source"], "different source")
        check(old_json["source_cell"] == cfg["cell"], "different cell")
        check(all(cfg[field] == old_json[field] for field in ("seed", "iterations")), "config mismatch")
        rows[k] = dict(layout=paths[0].name, sha=digest(snap))
    return dict(version=VERSION, policy=rules()["id"], rows=rows)


def normalized(path, expected, source, temp, **policy):
    """Bind only the resource roots; the old saved claims still undergo strict audit."""
    observer()
    from netlist2schematic.plugins.formal_output import formal_output as form
    blob = path.read_bytes()
    check(digest(blob) == expected, "old layout changed")
    src=temp/"input.cir"
    src.write_bytes(source)
    pl = temp/path.name
    meta = json.loads(blob)
    meta.update(source_netlist=str(src), analog_canvas_root=str(ENGINE/"analog-canvas-main"))
    pl.write_bytes(packed(meta))
    report = form.generate(pl, temp/"render", **policy)
    files = report["artifacts"]
    v = strict_drawing(src,pl,Path(files["svg"]),Path(files["json"]),temp=temp)
    check(v.proof["metrics"] == meta["metrics"], "unauthorized change")
    return v, Path(files["svg"]).read_bytes(), meta


def actual(root, k):
    with ZipFile(root/"pools"/(k+".zip")) as z:
        source=z.read("input.cir")
        files=[z.read("incumbent/"+f) for f in FILES]
    policy=json.loads(files[2])["policy"]
    check(policy == {"power_rails":"auto","rail_seconds":5}, "unknown formal settings")
    return source, files, policy


def view(root, old, item, k):
    source, files, policy = actual(root,k)
    with TemporaryDirectory(dir=root) as t:
        return normalized(old/k/item["layout"], item["sha"], source, Path(t), **policy)


def pair(args):
    root,old,k,item = args
    results = dict(id=k)
    try:
        source, files, policy = actual(root,k)
        B = from_bytes(source,files,root)
        with TemporaryDirectory(dir=root) as t:
            A,svg_a,meta_a = normalized(old/k/item["layout"], item["sha"], source, Path(t), **policy)
        meta_b = json.loads(files[0])
        check(B.circuit.identity == A.circuit.identity, "different pin graphs")
        check(B.proof["dependencies"] == A.proof["dependencies"],"resources differ")
        for attr in ("source_sha256","source_cell","iterations","seed"):
            check(meta_a[attr] == meta_b[attr], "changed request")
        budget = [m["time_budget"] for m in (meta_a,meta_b)]
        check(budget[0]["limit_seconds"] == budget[1]["limit_seconds"], "different outer budget")
        check(A.proof["style"] == B.proof["style"], "different presentation")
        r0,r1 = [observe(v,"final") for v in (A,B)]
        cfg = rules()
        lhs,rhs = [evaluate(r,cfg) for r in (r0,r1)]
        return dict(id=k, status="paired", family=lhs["family"], version=cfg["id"],
                    compare=compare(lhs,rhs,cfg), a=r0,b=r1,
                    left=digest(svg_a),right=digest(files[1]),source=digest(source),
                    native=[m["metrics"] for m in (meta_a,meta_b)],
                    seconds=[b["elapsed_seconds"] for b in budget],
                    stages=[m["routing_stage"] for m in (meta_a,meta_b)])
    except Exception as exc:
        return {**results, "status":"not_comparable", "issue":type(exc).__name__+" "+str(exc)[:300]}


def run(root,old):
    index = pin(root,old)
    p = root/"historic"
    p.mkdir(exist_ok=True)
    identity = p/"input.json"
    if not identity.exists():
        with identity.open("xb") as f:
            f.write(packed(index))
    check(identity.read_bytes()==packed(index),"different experiment")
    result = p/"matched.gz"
    if result.exists():
        return list(compressed(result))
    check(free_ram()>3.25,"memory reserve")
    counts = Counter()
    jobs = [(root,old,k,item) for k,item in index["rows"].items()]
    with ProcessPoolExecutor(max_workers=2) as pool:
        def records():
            for n,t in enumerate(pool.map(pair,jobs)):
                counts[t["status"]]+=1
                if counts["not_comparable"] <= 3 and t.get("issue"):
                    print(t["id"],t["issue"],flush=True)
                if (n+1)%40==0:
                    print(n+1,counts,flush=True)
                    check(free_ram()>2.5,"reading reserve")
                yield t
        dump_zipped(result, records())
    return list(compressed(result))


if __name__=="__main__":
    parser=ArgumentParser()
    parser.add_argument("study",type=Path)
    parser.add_argument("older",type=Path)
    a=parser.parse_args()
    got = run(a.study.resolve(), a.older.resolve())
    print(Counter(t["compare"]["decision"] if "compare" in t else "failed" for t in got))

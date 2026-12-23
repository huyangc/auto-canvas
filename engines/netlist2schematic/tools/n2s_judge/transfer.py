"""Out-of-family evidence. The generator sees only an exported abstract electrical input."""
from __future__ import annotations

from collections import Counter
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
import contextlib
import io
import json
from pathlib import Path
import shutil
import tempfile
from time import perf_counter
from zipfile import ZIP_DEFLATED, ZipFile

from .collect import FORMAT, _deliver, _observe, _save_final, _ink, free_ram
from .evidence import check, digest, draft_drawing, observer, packed
from .material import data_root, dump_zipped, _measure_case, case, verified_pool
from .protocol import BASE, SCHEMA
from .source_check import external_ports

LOCK = "a5c055cab7c3e2a8c7876aefca16d79c11e48597ca2512a6d0b6d2a6a4cbe7b6"


def inputs(base):
    raw = (base/"inputs.json").read_bytes()
    check(digest(raw) == LOCK, "frozen transfer lot changed")
    return json.loads(raw)["rows"]


def without_source(row):
    return {k:v for k,v in row.items() if k != "text"}


def capture(key, row, base, tmp):
    api = observer()
    from netlist2schematic.flow import run_flow
    from netlist2schematic.synthesis import delivery

    source = row["text"].encode()
    check(digest(source) == row["source"], "transfer source hash changed")
    path = tmp/"input.cir"
    path.write_bytes(source)
    args = {k:row[k] for k in ("seed","cell","iterations")}

    def execute(folder):
        with contextlib.redirect_stdout(io.StringIO()):
            run_flow.run(path,out_dir=folder,**args)

    tick = perf_counter()
    files, seen = _observe(lambda: _deliver(execute,tmp/"plain"))
    snap = json.loads(files[0].read_bytes())
    report = snap["candidate_pipeline"]["synthesis"]
    check(report["version"]=="unified-port-plan-v1","generator revision changed")
    slate, old = seen["shots"], seen["chosen"]
    order = report["search"]["ranked"]
    check(len(slate)==len(order),"frontier drift")
    record = dict(id=key, schema=SCHEMA, capture=FORMAT, generator=BASE,
                  input=without_source(row), winner=old, counts=report["search"]["counts"],
                  candidates=[], replay={})
    source_view = seen["circuit"]
    external = external_ports(path,source_view.cell,source_view.comps,source_view.nets)
    target=tmp/"capture.zip"
    with ZipFile(target,"w",compression=ZIP_DEFLATED,compresslevel=5) as z:
        z.writestr("input.cir",source)
        incumbent, c = _save_final(z,tmp,files,"incumbent")
        check(c.identity==row["identity"] and c.external==external,"electrical evidence changed")
        record["incumbent"]=incumbent
        for i,shot in enumerate(slate):
            check(shot.score == order[i]["cost"],"shortlist order")
            entry=dict(rank=i, shape=shot.pose.family, old=shot.score, ink=_ink(shot.metrics))
            record["candidates"].append(entry)
            step="draft"
            try:
                paths,_,info=delivery.verify(source_view,shot,perf_counter()+12)
                check(info.get("valid"),"draft rejected")
                view=draft_drawing(source_view,shot,paths,external)
                check(view.circuit.identity == c.identity,"pin identity")
                entry["drawing"]=api.frozen(view)
                if i==old:
                    entry.update(incumbent)
                    continue
                step="confirmation"
                with tempfile.TemporaryDirectory(dir=tmp) as alt:
                    parts=_deliver(execute,Path(alt),shot)
                    step="audit"
                    stamp,other=_save_final(z,tmp,parts,f"alt-{i}")
                    check(other.identity==c.identity,"candidate changed circuit")
                    entry.update(stamp)
            except Exception as err:
                if step=="audit":
                    raise
                entry.update(rejected=step,reason=type(err).__name__+" "+str(err)[:180])
        record["elapsed"]=round(perf_counter()-tick,4)
        z.writestr("pool.json",packed(record))
    check(path.read_bytes()==source,"netlist changed")
    dest=base/"pools"/(key+".zip")
    check(not dest.exists(),"refusing to replace evidence")
    target.rename(dest)


def worker(base,key,row):
    try:
        cfg = without_source(row)
        if not (base/"pools"/(key+".zip")).exists():
            with tempfile.TemporaryDirectory(prefix="capture-",dir=base) as name:
                capture(key,row,base,Path(name))
        verified_pool(base,key,cfg)
        file=data_root(base)/(key+".jsonl.gz")
        if not file.exists():
            dump_zipped(file,[_measure_case(base,key,cfg)])
        scene=case(base,key)
        check(all(c["finished"]["family"]==cfg["family"] for c in scene["candidates"] if "finished" in c),
              "changed family")
        return dict(status="complete",id=key)
    except Exception as err:
        return dict(status="failed",id=key,exception=type(err).__name__,reason=str(err)[:320])


def capture_all(base, *, jobs=2, only=None):
    check(1<=jobs<=3, "too much concurrency")
    pool=base/"pools"
    pool.mkdir(exist_ok=True)
    rows=inputs(base)
    if only:
        rows={key:rows[key] for key in only}
    todo=sorted(rows,key=lambda k:(rows[k]["devices"],k))
    failures=base/"failures"
    failures.mkdir(exist_ok=True)
    totals=Counter()
    tick=perf_counter()
    pending={}
    with ProcessPoolExecutor(max_workers=jobs) as queue:
        while todo or pending:
            free=free_ram()
            if todo and free>3.0 and len(pending)<jobs:
                check(shutil.disk_usage(base).free>6*2**30,"free space needed")
                check(sum(f.stat().st_size for f in pool.glob("*.zip"))<84*2**20,"transfer storage ceiling")
                k=todo.pop()
                if (failures/(k+".json")).exists():
                    totals["failed"]+=1
                    continue
                pending[queue.submit(worker,base,k,rows[k])]=k
                continue
            check(pending,"3 GiB reserve, resume when ready")
            for task in wait(pending,return_when=FIRST_COMPLETED).done:
                k=pending.pop(task)
                info=task.result()
                if info["status"]=="failed":
                    with (failures/(k+".json")).open("xb") as target:
                        target.write(packed(info))
                    print(info,flush=True)
                totals[info["status"]]+=1
                if sum(totals.values()) % 10 == 0:
                    print(dict(totals),round(perf_counter()-tick,1),"freeGiB",round(free,1),flush=True)
                check(totals["failed"]<=max(4,.10*sum(totals.values())),"systematic intake failure")
    print("END",dict(totals),round(perf_counter()-tick,1),flush=True)


if __name__=="__main__":
    from argparse import ArgumentParser
    parser=ArgumentParser()
    parser.add_argument("base",type=Path)
    parser.add_argument("--jobs",type=int,default=2)
    parser.add_argument("--only",nargs="+")
    args=parser.parse_args()
    capture_all(args.base.resolve(),jobs=args.jobs,only=args.only)

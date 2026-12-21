"""Read-only interface between the current engine shortlist and the frozen common judge."""
from __future__ import annotations

from argparse import ArgumentParser
import contextlib
from io import StringIO
import json
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter as now
from zipfile import ZipFile

from .collect import _deliver, _observe, free_ram
from .evidence import observer, check, draft_drawing, digest, packed
from .material import lock
from .observed import observe
from .revision import order, rules
from .source_check import external_ports
from .speed import sample


def advise(circuit, shortlist, *, deadline, cfg=None):
    """Do not authorize delivery. Return the complete original queue on any measurement issue.

    The draft order is advice to an offline evaluation. Submitted output still requires
    ordinary formal confirmation and separate final evaluation against the incumbent.
    """
    import math
    from netlist2schematic.synthesis.delivery import verify
    from netlist2schematic.synthesis.search import FAILURES
    start = now()
    indices = list(range(len(shortlist)))
    timing = {"verify":0., "features":0., "judge":0.}
    rejected, raw = [], []

    def finish(status, reason, result=None):
        report = result or dict(first=None, order=indices, comparisons={}, reason=reason)
        return dict(status=status, proposal=report, rejected=rejected, requires_confirmation=True,
                    timing={**timing,"total":now()-start})

    if len(indices)<2:
        return finish("unchanged","no_pair")
    if not math.isfinite(deadline) or deadline<=start:
        return finish("unchanged","budget")
    try:
        observer()
        config = cfg or rules()
        pins = external_ports(circuit.source,circuit.cell,circuit.comps,circuit.nets)
        for i,shot in enumerate(shortlist):
            tick = now()
            if tick>=deadline:
                return finish("unchanged","budget")
            try:
                lines, _, ok = verify(circuit,shot,deadline)
                check(ok.get("valid") is True, "native rejection")
            except FAILURES as e:
                rejected.append(dict(rank=i,step="verify",event=type(e).__name__))
                continue
            finally:
                timing["verify"] += now()-tick
            tick = now()
            if tick>=deadline:
                return finish("unchanged","budget")
            v = draft_drawing(circuit,shot,lines,pins)
            raw.append(dict(rank=i,ink={},sketch=observe(v,"sketch")))
            timing["features"] += now()-tick
        if now()>=deadline:
            return finish("unchanged","budget")
        if len(raw)<2:
            return finish("unchanged","insufficient_valid_drafts")
        tick = now()
        proposal = order(raw,config)
        timing["judge"] = now()-tick
    except Exception as e:
        # Instrumentation cannot make a delivery, and cannot suppress an available live result.
        rejected.append(dict(step="analysis",event=type(e).__name__,message=str(e)[:320]))
        return finish("unchanged","instrumentation_error")
    if now()>=deadline:
        return finish("unchanged","budget")
    proposed = proposal["first"]
    promote = proposed!=proposal["anchor"]
    proposal["order"] = [proposed]+[i for i in indices if i!=proposed] if promote else indices
    proposal["policy"] = config["id"]
    return finish("proposal" if promote else "keep",None,proposal)


def profile(root,key,cfg):
    from netlist2schematic.flow import run_flow
    meta = lock(root)[key]
    with ZipFile(root/"pools"/(key+".zip")) as z, TemporaryDirectory(dir=root) as name:
        src = Path(name)/"input.cir"
        data = z.read("input.cir")
        check(digest(data)==meta["source"],"unexpected input")
        src.write_bytes(data)

        def execute(folder):
            with contextlib.redirect_stdout(StringIO()):
                run_flow.run(src,out_dir=folder,**{k:meta[k] for k in ("cell","seed","iterations")})
        start = now()
        files, seen = _observe(lambda:_deliver(execute,Path(name)/"baseline"))
        elapsed = now()-start
        before = [f.read_bytes() for f in files]
        queue = seen["shots"]
        orig = [(id(s),s.score) for s in queue]
        readings = [advise(seen["circuit"],queue,deadline=now()+30,cfg=cfg) for _ in range(3)]
        limit = advise(seen["circuit"],queue,deadline=now()-1,cfg=cfg)
        check(limit["status"]=="unchanged" and limit["proposal"]["order"]==list(range(len(queue))),
              "timeout mutated plan")
        check(len({packed(x["proposal"]) for x in readings})==1,"unexpected nondeterminism")
        check(orig==[(id(s),s.score) for s in queue] and before==[f.read_bytes() for f in files],
              "mutated queue or actual deliverables")
        first = readings[0]
        check(first["proposal"]["reason"]!="instrumentation_error",str(first["rejected"]))
        timing = {k:median(x["timing"][k] for x in readings) for k in first["timing"]}
        return dict(id=key, baseline=elapsed, n=len(queue), policy=cfg["id"],status=first["status"],
                    issues=first["rejected"], cost=timing,fraction=timing["total"]/elapsed,
                    measurements=[x["timing"] for x in readings],free_gib=free_ram())


if __name__=="__main__":
    p = ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    p.add_argument("--out",type=Path,required=True)
    a = p.parse_args()
    check(not a.out.exists(),"use an unused timing path")
    t = now()
    observer()
    cfg = rules()
    cold = now()-t
    values = []
    for k in sample(a.root):
        check(free_ram()>2.7,"memory reserve")
        r = profile(a.root,k,cfg)
        values.append(r)
        print(k,r["status"],round(r["baseline"],2), round(100*r["fraction"],1),flush=True)
    with a.out.open("xb") as f:
        f.write(packed(dict(cold=cold,rows=values)))

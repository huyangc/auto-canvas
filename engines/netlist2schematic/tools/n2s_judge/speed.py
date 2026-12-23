"""Measure shadow overhead after unmodified execution. A timed sample, not a live integration."""
from __future__ import annotations

from collections import defaultdict
import contextlib
import io
import json
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter as now
from zipfile import ZipFile

from .collect import _deliver, _observe, free_ram
from .evidence import check, digest, observer, packed
from .judge import policy
from .material import lock
from .norms import band
from .protocol import uniform
from .shadow import advise


def sample(root, per_band=4):
    grouped = defaultdict(list)
    for k, v in lock(root).items():
        if v["split"] != "test":
            grouped[band(v["devices"])].append(k)
    for b in grouped:
        yield from sorted(grouped[b],key=lambda key:uniform(key,"R3/profile/cold"))[:per_band]


def observe(root, key, cfg):
    from netlist2schematic.flow import run_flow

    row = lock(root)[key]
    with ZipFile(root/"pools"/(key+".zip")) as z, TemporaryDirectory(dir=root) as sub:
        src = Path(sub)/"input.cir"
        src.write_bytes(z.read("input.cir"))
        check(digest(src.read_bytes()) == row["source"], "source mismatch")
        args = {k: row[k] for k in ("cell", "iterations", "seed")}

        def execute(folder):
            with contextlib.redirect_stdout(io.StringIO()):
                run_flow.run(src, out_dir=folder, **args)
        stamp = now()
        paths, seen = _observe(lambda: _deliver(execute, Path(sub)/"draw"))
        elapsed = now()-stamp
        first = packed(json.loads(paths[0].read_bytes()))
        circuit, shots = seen["circuit"], seen["shots"]
        original = [id(a) for a in shots]
        # Measure in a warmed process. Never truncate the timing measurement to
        # make the percentage target pass. An exhausted example is separate.
        rows = [advise(circuit, shots, deadline=now()+30., cfg=cfg) for _ in range(3)]
        probe = advise(circuit, shots, deadline=now()-1, cfg=cfg)
        check(probe["status"]=="unchanged" and probe["proposal"]["order"]==list(range(len(shots))),
              "timeout was not neutral")
        check(len({packed(r["proposal"]) for r in rows})==1, "nondeterministic comparison")
        check(original == [id(a) for a in shots] and first==packed(json.loads(paths[0].read_bytes())),
              "solver evidence changed")
        stats = {k:median(q["timing"][k] for q in rows) for k in rows[0]["timing"]}
        return dict(id=key, devices=row["devices"], n=len(shots), baseline=elapsed,
                    **stats, fraction=stats["total"]/elapsed, variant=cfg["id"],
                    free_gib=round(free_ram(),2), status=rows[0]["status"],
                    issue=rows[0]["proposal"]["reason"], timings=[x["timing"]for x in rows])


def main():
    from argparse import ArgumentParser
    p = ArgumentParser(description=__doc__)
    p.add_argument("root",type=Path)
    p.add_argument("--policy")
    p.add_argument("--ids",nargs="+")
    p.add_argument("--save",type=Path)
    args = p.parse_args()
    t = now()
    observer()
    cfg = policy(args.policy)
    load = now()-t
    selected = args.ids or list(sample(args.root))
    saved = []
    for k in selected:
        check(free_ram() > 2.7, "memory reserve")
        r = observe(args.root, k, cfg)
        saved.append(r)
        print(k,r["devices"],r["n"],r["status"],round(r["baseline"],3),
              round(r["total"],4), round(100*r["fraction"],2), flush=True)
    print("engine",sum(v["baseline"] for v in saved),"judge",sum(v["total"]for v in saved), flush=True)
    if args.save:
        with args.save.open("xb") as g:
            g.write(packed(dict(cold=load, rows=saved)))


if __name__ == "__main__":
    main()

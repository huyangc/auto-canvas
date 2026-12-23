"""Record a frozen shortlist and independently finish its alternatives, offline.

Only the process running this experiment temporarily observes Search methods.
There are no callbacks in production. The incumbent run always completes first.
The capture contains replay files, never Python pickles or an executable cache.
"""
from __future__ import annotations

import argparse
import contextlib
import copy
import ctypes
import io
import json
import os
import shutil
import sys
import tempfile
from collections import Counter
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from pathlib import Path
from time import perf_counter
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

from .evidence import check, digest, draft_drawing, observer, packed, strict_drawing
from .protocol import BASE, SCHEMA, population

FORMAT = 1
FILES = ("layout.json", "view.svg", "formal.json")


def _ink(v):
    return {k: v[k] for k in ("wirelength", "crossings", "bends")}


def _deliver(execute, dest, shot=None):
    from netlist2schematic.synthesis import engine

    if shot is None:
        execute(dest)
    else:
        confirm = engine.Search.confirm

        def isolated(s, *args, **kwargs):
            s.frontier.shortlist = [copy.deepcopy(shot)]
            return confirm(s)

        with patch.object(engine.Search, "solve", isolated):
            execute(dest)
    result = json.loads((dest / "flow-result.json").read_bytes())
    check(result["native_valid"] and result["display"]["status"] == "valid", "not delivered")
    paths = [Path(result["native_placement"]), Path(result["display"]["primary_svg"]),
             Path(result["display"]["record"])]
    check(all(p.resolve().is_relative_to(dest) for p in paths), "not in scratch")
    return paths


def _observe(original):
    from netlist2schematic.synthesis import engine

    confirm, refine, verify = engine.Search.confirm, engine.Search.refine, engine.verify
    seen = {}

    def watch_confirm(s):
        if "shots" in seen:
            return confirm(s)
        shots = tuple(s.frontier.shortlist)
        seen.update(shots=shots, circuit=s.c, chosen=None)
        by_id = {id(v): n for n, v in enumerate(shots)}

        def watch_refine(engine_, shot, deadline):
            res = refine(engine_, shot, deadline)
            by_id[id(res)] = by_id[id(shot)]
            return res

        def watch_verify(c, shot, deadline):
            seen["last"] = by_id[id(shot)]
            return verify(c, shot, deadline)

        with patch.object(engine.Search, "refine", watch_refine), \
             patch.object(engine, "verify", watch_verify):
            result = confirm(s)
        if result:
            seen["chosen"] = seen["last"]
        return result

    with patch.object(engine.Search, "confirm", watch_confirm):
        paths = original()
    return paths, seen


def _save_final(zipout, tmp, file_paths, tag):
    source = tmp / "input.cir"
    pl = json.loads(file_paths[0].read_bytes())
    form = strict_drawing(source, *file_paths, temp=tmp)
    check(form.proof.get("metrics") == pl["metrics"], "signal metrics differ")
    for name, path in zip(FILES, file_paths, strict=True):
        zipout.write(path, tag + "/" + name)
    return dict(final=tag, svg=form.proof["svg"], metrics=_ink(pl["metrics"]),
                timing=round(pl["time_budget"]["elapsed_seconds"], 5)), form.circuit


def _case(key, cfg, archive, dest, tmp, debug=False):
    api = observer()
    from netlist2schematic.flow import run_flow
    from netlist2schematic.synthesis import delivery

    with ZipFile(archive) as src:
        source = src.read(f"inputs/{key}.cir")
        check(digest(source) == cfg["source"], "source changed")
        ref = json.loads(src.read(f"output/{key}/placement.json"))
        reference = json.loads(src.read(f"receipts/{key}.json"))
    path = tmp / "input.cir"
    path.write_bytes(source)
    args = {k: cfg[k] for k in ("cell", "seed", "iterations")}

    def execute(folder):
        with contextlib.redirect_stdout(io.StringIO()):
            run_flow.run(path, out_dir=folder, **args)

    start = perf_counter()
    paths, seen = _observe(lambda: _deliver(execute, tmp / "r"))
    snap = json.loads(paths[0].read_bytes())
    report = snap["candidate_pipeline"]["synthesis"]
    check(report["version"] == "unified-port-plan-v1", "engine variant differs")
    shortlist = seen["shots"]
    chosen = seen["chosen"]
    ranking = report["search"].get("ranked", [])
    check(len(ranking) == len(shortlist), "shortlist length mismatch")
    row = dict(schema=SCHEMA, capture=FORMAT, generator=BASE, id=key, input=cfg,
               counts=report["search"]["counts"], winner=chosen,
               replay=dict(metrics=snap["metrics"] == ref["metrics"],
                           placement=all(snap[k] == ref[k] for k in ("placement", "layout_grid")),
                           routes=snap["routes"] == ref["routes"],
                           shortlist=ranking == ref["candidate_pipeline"]["synthesis"]["search"]["ranked"],
                           svg=digest(paths[1].read_bytes()) == reference["formal"]),
               candidates=[])
    target = tmp / "pack.zip"
    with ZipFile(target, "w", compression=ZIP_DEFLATED, compresslevel=6) as bundle:
        bundle.writestr("input.cir", source)
        incumbent, circuit = _save_final(bundle, tmp, paths, "incumbent")
        row["incumbent"] = incumbent
        check(len(circuit.types) == cfg["devices"], "device count differs")
        for i, s in enumerate(shortlist):
            check(s.score == ranking[i]["cost"], "shortlist changed")
            pick = dict(rank=i, shape=s.pose.family, old=s.score, ink=_ink(s.metrics))
            row["candidates"].append(pick)
            phase = "draft"
            try:
                wires, stats, info = delivery.verify(seen["circuit"], s, perf_counter()+12)
                check(info["valid"] and _ink(stats) == pick["ink"], "invalid draft")
                draft = draft_drawing(seen["circuit"], s, wires, circuit.external)
                check(draft.circuit.identity == circuit.identity, "visible terminals changed")
                pick["drawing"] = api.frozen(draft)
                if i == chosen:
                    pick.update(incumbent)
                    continue
                phase = "confirmation"
                with tempfile.TemporaryDirectory(dir=tmp) as sub:
                    outputs = _deliver(execute, Path(sub), s)
                    phase = "roundtrip"
                    info, other = _save_final(bundle, tmp, outputs, f"alt-{i}")
                    check(other.identity == circuit.identity, "changed topology")
                    pick.update(info)
            except Exception as exc:
                if debug or phase == "roundtrip":
                    raise
                pick.update(rejected=phase, reason=(type(exc).__name__ + " " + str(exc))[:240])
        row["elapsed"] = round(perf_counter()-start, 4)
        bundle.writestr("pool.json", packed(row))
    check(digest(path.read_bytes()) == cfg["source"], "source mutated")
    check(not dest.exists(), "refusing overwrite")
    target.rename(dest)
    return status(row)


def status(row):
    return dict(n=len(row["candidates"]), eligible=sum("final" in x for x in row["candidates"]),
                different=[k for k,v in row["replay"].items() if not v],
                rejected=dict(Counter(x["rejected"] for x in row["candidates"] if "rejected" in x)),
                seconds=row["elapsed"])


def _worker(key, cfg, archive, directory, debug):
    path = directory / (key + ".zip")
    if path.exists():
        with ZipFile(path) as z:
            rec = json.loads(z.read("pool.json"))
            check(rec["input"] == cfg and rec["capture"] == FORMAT and rec["generator"] == BASE,
                  "incompatible cache")
            return dict(status(rec), cached=True)
    with tempfile.TemporaryDirectory(prefix="stage-" + key + "-", dir=directory) as name:
        return _case(key, cfg, archive, path, Path(name), debug)


def _task(*args):
    # Some engine diagnostics have custom constructors and cannot be unpickled.
    try:
        return _worker(*args)
    except Exception as exc:
        raise RuntimeError(f"{type(exc).__name__}: {exc}") from exc


def free_ram():
    if os.name == "nt":
        # MEMORYSTATUSEX consists of two DWORDs followed by seven DWORDLONGs.
        buf = (ctypes.c_uint64 * 8)()
        buf[0] = ctypes.sizeof(buf)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(buf)):
            raise OSError("memory check unavailable")
        return buf[2] / 2**30
    if Path("/proc/meminfo").is_file():
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) / 2**20
    raise OSError("memory telemetry unavailable")


def collect(archive, root, rows, jobs, debug):
    pool = root / "pools"
    pool.mkdir(exist_ok=True)
    errors = 0
    todo = sorted(rows, key=lambda k: (not (pool / (k + ".zip")).exists(), -rows[k]["devices"], k))
    active = {}
    with ProcessPoolExecutor(max_workers=jobs) as workers:
        while todo or active:
            ram = free_ram()
            if ram >= 2.8 and todo and len(active) < jobs:
                check(shutil.disk_usage(root).free >= 5 * 2**30, "low disk space")
                check(sum(f.stat().st_size for f in pool.glob("*.zip")) < 175 * 2**20,
                      "capture cap reached")
                k = todo.pop(0)
                active[workers.submit(_task, k, rows[k], archive, pool, debug)] = k
                continue
            check(active, "memory reserve below 2.8 GiB, rerun to resume")
            for future in wait(active, return_when=FIRST_COMPLETED).done:
                key = active.pop(future)
                try:
                    s = future.result()
                    if not s.get("cached"):
                        print(key, json.dumps(s), "freeGiB", round(free_ram(), 2), flush=True)
                except Exception as e:
                    if debug:
                        raise
                    errors += 1
                    print(key, "FAILED", type(e).__name__, str(e)[:280], flush=True)
                    check(errors < 8, "repeated errors, check failing cases")
    return int(errors != 0)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive", type=Path)
    p.add_argument("root", type=Path)
    p.add_argument("--split", choices=["pilot", "validation", "test"])
    p.add_argument("--ids", nargs="+")
    p.add_argument("--jobs", type=int, choices=(1, 2, 3, 4), default=3)
    p.add_argument("--debug", action="store_true")
    a = p.parse_args()
    meta = population(a.archive)
    check(packed(meta) == (a.root / "inputs.json").read_bytes(), "cohort identity changed")
    rows = {k: v for k, v in meta["rows"].items() if (not a.split or v["split"] == a.split)
            and (not a.ids or k in a.ids)}
    check(rows and (not a.ids or set(a.ids) == set(rows)), "unknown key / wrong split")
    print("BEGIN", len(rows), a.jobs, "workers", flush=True)
    return collect(a.archive.resolve(), a.root.resolve(), rows, a.jobs, a.debug)


if __name__ == "__main__":
    sys.exit(main())

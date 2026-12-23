"""R3.1 feature layer. Never write back to the original R3.0 observations."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from time import perf_counter
from zipfile import ZipFile

from .composition import SCHEMA, signals
from .evidence import check, digest, observer, packed
from .material import case, compressed, dump_zipped, lock, read_final, verified_pool
from .measure import measure, r21_config, signature, summarise


def feature_key():
    folder = Path(__file__).parent
    return digest(packed([SCHEMA, signature(), *[
        digest((folder/file).read_bytes().replace(b"\r\n", b"\n"))
        for file in ("composition.py", "observed.py")]]))


def addition(v, data):
    o, u = data
    extra, corrected = signals(v, u)
    if extra["adjustments"]:
        report = observer().stable.result((o, {**u, "pairs": corrected}), cfg=r21_config())
        extra["revised"] = dict(
            axes=report["axes"],
            facts=dict(
                split=summarise([q["factor"]*q["cut"] for q in corrected]),
                reliable_split=summarise([float(q["factor"] >= .8 and q["cut"]) for q in corrected]),
                pair_span=summarise([q["span"]*q["factor"] for q in corrected]),
            ),
        )
    return extra


def observe(v, stage, *, observed=None, detail=False):
    obs = observed or observer().stable.analyze(v, detail=detail)
    rec = measure(v, stage, observed=obs, detail=detail)
    return extend(rec, addition(v, obs))


def extend(rec, extra):
    check(extra.get("schema") == SCHEMA, "missing R3.1 evidence")
    check(rec["stage"] != "sketch" or extra["name_rows"] is None, "draft text leak")
    return {**rec, "composition": extra}


def feature_store(root):
    return root / ("frame-"+feature_key()[:12])


def observe_pool(root, k, cfg):
    src = verified_pool(root, k, cfg)
    api = observer()
    first = case(root, k)
    ledger = []
    with ZipFile(root/"pools"/(k+".zip")) as f:
        def read(v, expected):
            o, u = api.stable.analyze(v)
            check(o["circuit"] == expected["topology"], "circuit changed")
            return addition(v, (o, u))
        for shot, record in zip(src["candidates"], first["candidates"], strict=True):
            side = {}
            if "sketch" in record:
                side["sketch"] = read(api.thaw(shot["drawing"]), record["sketch"])
            if "finished" in record:
                side["finished"] = read(read_final(f, shot, root), record["finished"])
            ledger.append(side)
        extra = read(read_final(f, src["incumbent"], root), first["unmatched"]) if "unmatched" in first else None
    return dict(id=k, source=first["source"], version=feature_key(), candidates=ledger, other=extra)


def enhanced(root, key):
    row = case(root, key)
    meta, = compressed(feature_store(root)/(key+".gz"))
    check(meta["version"] == feature_key() and meta["source"] == row["source"] and key == meta["id"],
          "frame observations drifted")
    for entry, desc in zip(row["candidates"], meta["candidates"], strict=True):
        for stage in ("sketch", "finished"):
            check((stage in entry) == (stage in desc), "coverage mismatch")
            if stage in entry:
                entry[stage] = extend(entry[stage], desc[stage])
    if "unmatched" in row:
        row["unmatched"] = extend(row["unmatched"], meta["other"])
    return row


def cache(root, *, transfer=False, subset=None):
    if transfer:
        from .transfer import inputs, without_source
        rows = {k:without_source(v) for k,v in inputs(root).items()}
    else:
        rows = lock(root)
    begin = perf_counter()
    n = 0
    from .collect import free_ram
    for k in subset or rows:
        check(free_ram() >= 2., "low memory, resume later")
        path = feature_store(root)/(k+".gz")
        if path.is_file():
            enhanced(root, k)
            continue
        failure = root/"failures"/(k+".json")
        if transfer and failure.exists():
            check(json.loads(failure.read_bytes())["id"] == k, "invalid failure")
            continue
        dump_zipped(path, [observe_pool(root, k, rows[k])])
        n += 1
        if n % 25 == 0:
            print("observed", n, round(perf_counter()-begin, 1), flush=True)
    print(feature_store(root).name, n, "new", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--transfer", action="store_true")
    p.add_argument("--only", nargs="+")
    a = p.parse_args()
    cache(a.root.resolve(), transfer=a.transfer, subset=a.only)

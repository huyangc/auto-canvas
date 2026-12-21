"""Prove sketch terminal features are recoverable from the inputs alone."""
from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from .evidence import check, digest, observer
from .material import archive, lock, rows, verified_pool


def external_ports(source, cell, comps, nets):
    from netlist2schematic.rendering.presentation import prepare_presentation
    view = prepare_presentation(source, cell, comps, nets)
    return frozenset(v["net"] for v in view["named_ports"] if v["source"] == "formal")


def source_audit(root):
    api = observer()
    from netlist2schematic.layout import structured_placement as sp
    from readability.features import measurements

    fit = {r["family"] for r in rows(archive("data/r21-gallery.csv"))
           if r["partition"] == "fit"}
    checkers = defaultdict(set)
    input_count = Counter()
    n = 0
    for key, cfg in lock(root).items():
        pool = verified_pool(root, key, cfg)
        with ZipFile(root/"pools"/(key+".zip")) as z, TemporaryDirectory(dir=root) as tmp:
            path = Path(tmp)/"input.cir"
            path.write_bytes(z.read("input.cir"))
            check(digest(path.read_bytes()) == cfg["source"], "source changed")
            doc = sp.to_document(sp.parse_netlist(path, cell=cfg["cell"]))
            parts = doc["components"]
            external = external_ports(path, cfg["cell"], parts, doc["nets"])
            types = {d["id"]: d["symbol"] for d in parts}
            terminals = {(d["id"], p): w for d in parts for p, w in d["nodes"].items()}
            input_count[cfg["split"]] += 1
            for item in pool["candidates"]:
                if "drawing" not in item:
                    continue
                c = api.thaw(item["drawing"]).circuit
                check(c.types == types and c.net == terminals and c.external == external,
                      "unexpected access to final data: "+key)
                n += 1
            from .material import read_final
            final = read_final(z, pool["incumbent"], root)
            c = final.circuit
            check(c.types == types and c.net == terminals and c.external == external, "inconsistent pins")
            keydata = measurements(final, details=False)
            f = keydata["family"]
            check(f == cfg["family"] or cfg["family"] == "single", "old family changed: "+key)
            checkers[f].add(cfg["split"])
    overlaps = {k for k, v in checkers.items() if len(v) > 1}
    check(not overlaps, "across-split family leak")
    check(not fit.intersection(checkers), "fit/test topology collision")
    return dict(circuits=sum(input_count.values()), splits=dict(input_count),
                unique_groups=len(checkers), tested_sketches=n,
                fit_overlap=0, across_split_overlap=0, explicit_ports_recovered_from_sources=True)


if __name__ == "__main__":
    import argparse
    import json
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    options = p.parse_args()
    result = source_audit(options.root.resolve())
    print(result)
    dest = options.root/"source-check.json"
    if dest.exists():
        check(json.loads(dest.read_bytes()) == result, "verification changed")
    else:
        dest.write_text(json.dumps(result, indent=2), encoding="utf-8")

"""Pin inputs and assign whole topology families before looking at candidate quality."""
from __future__ import annotations

import argparse
import collections
import csv
import json
from pathlib import Path
from zipfile import ZipFile

from .evidence import RELEASE, check, digest, observer, observer_home, packed

CORPUS = "f0f611bf57ea7e35af8a2e047a35e6d744e5a48bbd518ffd32abc57052e7a9cf"
BASE = "8372666ce62ae3bad37e2ca9eee38253ca8c8afe"
SCHEMA = "n2s-candidates-1"


def uniform(key, context):
    return int(digest((context + "|" + key).encode())[:12], 16) / 16**12


def population(archive):
    check(digest(archive.read_bytes()) == CORPUS, "wrong generator input archive")
    observer()
    home = observer_home() / "data"
    stamps = json.loads((home / "r21-release.json").read_bytes())
    for f in ("r21-web-pairs.csv", "r21-gallery.csv"):
        check(digest((home / f).read_bytes()) == stamps["evidence"]["data/" + f], f)
    with (home / "r21-web-pairs.csv").open(encoding="utf-8-sig") as file:
        families = {v["key"][5:]: v["family"] for v in csv.DictReader(file)
                    if v["key"].startswith("demo/")}
    fit = set()
    with (home / "r21-gallery.csv").open(encoding="utf-8-sig") as file:
        for v in csv.DictReader(file):
            if v["partition"] == "fit":
                fit.add(v["family"])
    check(not fit.intersection(families.values()), "overlap of norm and solver families")
    rows = {}
    with ZipFile(archive) as source:
        for name in sorted(n for n in source.namelist() if n.startswith("inputs/")):
            key = Path(name).stem
            rec = json.loads(source.read(f"receipts/{key}.json"))
            prev = json.loads(source.read(f"output/{key}/placement.json"))
            sha = digest(source.read(name))
            check(sha == prev["source_sha256"] == rec["cir_sha256"], "netlist hash " + key)
            check(rec["accept"] and rec["cell"] == prev["source_cell"], "reference " + key)
            family = families.get(key)
            check(family or rec["devices"] == 1, "missing split")
            group = family or "single"
            u = uniform(group, "n2s-r3-split-20261221")
            split = "pilot" if u < .15 else "validation" if u < .41 else "test"
            rows[key] = dict(family=group, split=split, devices=rec["devices"], source=sha,
                             cell=rec["cell"], iterations=prev["iterations"], seed=prev["seed"])
    check(len(rows) == 352, "unexpected number of inputs")
    return dict(schema=SCHEMA, generator=BASE, observer=RELEASE, inputs=CORPUS, rows=rows)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("archive", type=Path)
    ap.add_argument("lock", type=Path)
    args = ap.parse_args()
    data = population(args.archive)
    lock = args.lock
    raw = packed(data)
    if lock.exists():
        check(lock.read_bytes() == raw, "different protocol, use another directory")
    else:
        with lock.open("xb") as f:
            f.write(raw)
    print(digest(raw), collections.Counter(v["split"] for v in data["rows"].values()))


if __name__ == "__main__":
    main()

"""Recompute small reference facts, keyed by byte-exact native final image.

No blind confirmation pair is opened. The cache is dispensable and kept outside
source control. A missing pair cannot become positive evidence.
"""

from __future__ import annotations

from functools import lru_cache
import gzip
import os
from pathlib import Path
from zipfile import ZipFile
from n2s_judge import delivery, lab_book, rounds
from n2s_judge.evidence import digest, check, from_bytes, packed
from n2s_judge.release import read, parse
from . import conventions

RECEIPT = Path(__file__).with_name("archive-lock.json")


def measure(study):
    from .model import cohorts

    records = {}
    jobs = cohorts(study)
    for key, item in sorted(jobs.items()):
        if item.get("failure"):
            continue
        base = rounds.base_of(study, item)
        if digest((base / "pools" / (key + ".zip")).read_bytes()) != item["zip_hash"]:
            raise ValueError("altered archive")
        source, *files = delivery.read_zip(base, key, "incumbent")
        check(
            digest(source) == item["netlist"] and digest(files[1]) == item["bound"]["proof"]["svg"],
            "different source",
        )
        records[key] = {digest(files[1]): conventions.facts(from_bytes(source, files))}
    measured = 0
    for group, item, views in lab_book.samples(study):
        if group != "C" and not (group == "field/finished" and "random" in item["groups"]):
            continue
        key = item["id"]
        stamps = next(iter(item["readers"].values()))["images"]
        pool = study / "transfer" / "pools" / (key + ".zip")
        with ZipFile(pool) as z:
            source = z.read("input.cir")
            check(digest(source) == jobs[key]["netlist"], "mismatched input")
            for pos, stamp in enumerate(stamps):
                if stamp in records[key]:
                    continue
                if group == "C":
                    check(pos == 0, "missing crossover incumbent")
                    with ZipFile(study / "crossover" / (key + ".zip")) as alt:
                        files = [alt.read(f) for f in delivery.FILES]
                else:
                    folders = [
                        p.rsplit("/", 1)[0]
                        for p in z.namelist()
                        if p.endswith("/view.svg") and digest(z.read(p)) == stamp
                    ]
                    check(folders, "missing alternative")
                    files = [z.read(folders[0] + "/" + f) for f in delivery.FILES]
                check(digest(files[1]) == stamp, "wrong image")
                v = from_bytes(source, files)
                check(v.proof["topology"] == views[pos]["topology"], "terminal graph changed")
                records[key][stamp] = conventions.facts(v)
            measured += 1
    check(measured == 178, "different primary screen")
    return records


def fingerprint(records):
    return dict(
        schema=conventions.SCHEMA,
        sha256=digest(packed(records)),
        cases=len(records),
        images=sum(map(len, records.values())),
        development_pairs=178,
    )


@lru_cache(maxsize=2)
def cache(study, home):
    from .storage import atomic

    pin = read(RECEIPT)
    target = home / "reference-facts.json.gz"
    if not target.exists() and os.getenv("N2S_RSI_FACTS"):
        target = Path(os.environ["N2S_RSI_FACTS"]).resolve(strict=True)
    if target.exists():
        data = parse(gzip.decompress(target.read_bytes()))
    else:
        data = measure(study)
        check(fingerprint(data) == pin, "changed reference observations")
        atomic(target, gzip.compress(packed(data), mtime=0))
    check(fingerprint(data) == pin, "cache drift; rebuild reference-facts.json.gz")
    return data


def pair(study, home, group, item, obs):
    if group not in {"field/finished", "C"}:
        return obs
    key = item["id"]
    stamps = next(iter(item["readers"].values()))["images"]
    book = cache(study, home)[key]
    return [{**o, "conventions": book[stamp]} for o, stamp in zip(obs, stamps, strict=True)]

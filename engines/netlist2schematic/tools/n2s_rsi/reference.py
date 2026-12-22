"""Reproduce power and reading-convention priors on a locked native GT split.

python -m n2s_rsi.reference --study <study> --gallery <gt.jsonl.gz>
Scores never open reference images. Names are a diagnostic on a withheld subset.
"""

from __future__ import annotations

import argparse
from collections import defaultdict, Counter
from math import sqrt
import json
from pathlib import Path
import re
from statistics import median

from n2s_judge.evidence import check, digest
from n2s_judge.material import compressed
from n2s_judge.release import activate
from .conventions import SCHEMA, facts

GT = "3dcc1586631b77521440484f718296105e77a5a56a40cc6f534cc44b3d83243f"
SPLIT = "47852bb9c2b30f3f924da81c57c39f7898cde133c5908390884f408e6c8e99ae"
PRIOR = Path(__file__).with_name("conventions.json")


def lower(w, n):
    p = w / n
    z = 1.96
    return round(
        (p + z * z / (2 * n) - z * sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / (1 + z * z / n), 6
    )


def name_probe(nets, raw, pattern):
    return any(re.fullmatch(pattern, (raw["net"][int(k)][0] or "").casefold()) for k in nets)


def roll(sample, *, train=False):
    kinds = defaultdict(lambda: defaultdict(list))
    rail = Counter()
    ratios = []
    for key, rec, matched in sample:
        s = rec["supply"]
        if s:
            rail["measured"] += 1
            if len(s["bounds"]) == 2:
                rail["both"] += 1
            if s["raw"] > 0:
                rail["any_beyond"] += 1
            if s["extra"] > 0:
                ratios.append(s["ratio"])
                rail["excess"] += 1
        f = rec["direction"]
        if f:
            kinds[f["kind"]][key].append((f["dx_h"], matched))
    out = {}
    for k, by_family in sorted(kinds.items()):
        votes = [median(t[0] for t in v) for v in by_family.values()]
        rows = [(d, confirm) for v in by_family.values() for d, confirm in v]
        legible = sum(dx > 0 for dx in votes)
        n = len(votes)
        lb = lower(legible, n)
        t = dict(
            n=len(rows),
            positive=sum(d > 0 for d, _ in rows),
            aligned=sum(d == 0 for d, _ in rows),
            families=n,
            left_first=legible,
            lower95=lb,
        )
        if train:
            t.update(use=n >= 25 and lb >= 0.60)
        else:
            t.update(
                names_checked=sum(a is not None for _, a in rows),
                names_match=sum(bool(a) for _, a in rows),
            )
        out[k] = t
    return dict(
        n=len(sample),
        measured_io=sum(s["n"] for s in out.values()),
        by_kind=out,
        supply=dict(rail),
        median_nonzero_ratio=round(median(ratios), 6) if ratios else None,
    )


def study_counts(study, gallery):
    activate(study)
    from readability.native import native

    path = study / "gt.gz"
    check(
        digest(path.read_bytes()) == SPLIT and digest(gallery.read_bytes()) == GT,
        "wrong GT sources",
    )
    splits = {t["id"]: (t["partition"], t["family"]) for t in compressed(path)}
    cohorts = defaultdict(list)
    n = 0
    for raw in compressed(gallery):
        n += 1
        if raw["id"] not in splits:
            continue
        group, family = splits.pop(raw["id"])
        if group not in ("fit", "holdout", "project"):
            continue
        rec = facts(native(raw))
        matched = None
        if group != "fit" and (d := rec["direction"]):
            signals = [str(i) for i, item in enumerate(raw["net"]) if item[4]]
            ip = r"v?(in|i)[_+\-np0-9]*"
            op = r"v?(out|o)[_+\-np0-9]*"
            if name_probe(signals, raw, ip) and name_probe(signals, raw, op):
                matched = name_probe(d["inputs"], raw, ip) and name_probe(d["outputs"], raw, op)
        cohorts[group].append((family, rec, matched))
    check(
        not splits and not ({t[0] for t in cohorts["fit"]} & {t[0] for t in cohorts["holdout"]}),
        "incomplete or shared GT families",
    )
    fit = roll(cohorts["fit"], train=True)
    # The holdout has no effect on the prior or on any score.
    test = roll(cohorts["holdout"])
    # These drawings are disjoint from fitting. The project set has been seen
    # in earlier layout work; never call it an independent blind preference test.
    check(not ({t[0] for t in cohorts["project"]} & {t[0] for t in cohorts["fit"]}), "GT leakage")
    project = roll(cohorts["project"])
    return dict(
        schema=SCHEMA,
        source=GT,
        split=SPLIT,
        raw=n,
        fit=fit,
        holdout=test,
        project=project,
        policy=dict(trace_max=16, organization_max=18),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--study", type=Path, required=True)
    parser.add_argument("--gallery", type=Path, required=True)
    parser.add_argument("--write", action="store_true")
    a = parser.parse_args()
    counts = study_counts(a.study, a.gallery)
    if a.write:
        with PRIOR.open("x", encoding="utf-8", newline="\n") as fp:
            fp.write(json.dumps(counts, sort_keys=True, indent=2) + "\n")
    else:
        check(counts == json.loads(PRIOR.read_bytes()), "GT report differs")
    print(json.dumps(counts))


if __name__ == "__main__":
    main()

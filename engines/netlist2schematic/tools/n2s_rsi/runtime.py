"""Use the elapsed time of the exact reference drawing, never another solver invocation."""

from __future__ import annotations

import math
from n2s_judge.evidence import check

from . import storage


SEED_TIMES = "seed/historical-seconds"


def _seconds(record):
    value = record.get("seconds")
    if record.get("status") != "ok" or type(value) not in (float, int):
        return None
    return value if math.isfinite(value) and value > 0 else None


def import_seed_times(db, state, previous):
    """Backfill old imports once from the sealed predecessor. Copy no images or votes."""
    source = state.init.get("continuation")
    if previous is None:
        return {}
    check(source and SEED_TIMES not in db.objects, "no legacy continuation to complete")
    keys = sorted(k.removeprefix("seed/cases/") for k in db.objects if k.startswith("seed/cases/"))
    check(len(keys) == source["cases"], "incomplete continuation")
    times = {}
    with storage.Ledger(previous.resolve(strict=True), readonly=True) as old:
        check(old.tip == source["tip"], "wrong continuation journal")
        for key in keys:
            entry = old.read(f"{source['round']}/cases/{key}")
            frozen = db.read("seed/cases/" + key)["row"]
            check(entry["row"]["id"] == key == frozen["id"] and frozen["B"] == entry["row"]["B"],
                  "different seed result for " + key)
            times[key] = _seconds(entry["duration"]["B"])
            check(times[key] is not None, "invalid seed time for " + key)
    return {SEED_TIMES: times}


def historical(db, trial, items, rows, timings):
    """Join times by case and pinned output. Never filter missing pairs out of the mean."""
    ref = trial["before"]["algorithm"]
    basis = ref.get("native_basis", ref["basis"])
    seed = db.read(SEED_TIMES) if basis == "seed" and SEED_TIMES in db.objects else {}
    for row, current in zip(rows, timings, strict=True):
        key = row["id"]
        check(set(current) == {"B"}, "unexpected paired benchmark")
        if basis == "study":
            case = items[key]["bound"]
            svg = case["proof"]["svg"]
            clock = dict(status="ok", seconds=case["params"].get("generation_seconds"))
        else:
            case = db.read(f"{basis}/cases/{key}")
            check(case["row"]["id"] == key, "wrong timing reference")
            svg = case["row"]["B"]["svg"]
            clock = case.get("duration", {}).get("B", {})
            if seed:
                clock = dict(status="ok", seconds=seed.get(key))
        if row["status"] == "paired":
            check(row["A"]["svg"] == svg, "timing reference drawing changed")
        yield dict(A=clock, B=current["B"])


def _distribution(records):
    samples = sorted(s for t in records if (s := _seconds(t)) is not None)
    n = len(samples)
    total = math.fsum(samples)
    return dict(n=n, invalid=len(records) - n, total=total, mean=total / n if n else None,
                p95=samples[math.ceil(n * 0.95) - 1] if n else None, maximum=max(samples, default=None))


def summary(times, *, pilot=False):
    a = _distribution([t.get("A", {}) for t in times]) if not pilot else None
    b = _distribution([t["B"] for t in times])
    matched = 0 if pilot else sum(all(_seconds(t.get(k, {})) is not None for k in "AB") for t in times)
    ratio = b["mean"] / a["mean"] if matched and matched == len(times) else None
    return dict(mode="pilot" if pilot else "full_history", registered=len(times), n=matched, ratio=ratio,
                baseline=a["total"] if a else None, proposed=b["total"], history=a, current=b)

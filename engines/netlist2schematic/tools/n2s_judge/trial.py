"""Counterfactual candidate comparisons. Compute orders before reading any finishes."""
from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
from time import perf_counter

from .evidence import check, digest, packed
from .judge import card, decide, policy, r21_projection, rank
from .material import POPULATION, data_root, dump_zipped, lock, population
from .protocol import BASE

MAIN = ("current", "geometry", "r21", "r3")


def cost(x):
    return x["wirelength"]+144*x["crossings"]+52*x["bends"]


def orders(entries, cfg):
    """The only input here is a list of records without outcomes, scores of SVGs or images."""
    check(all(set(a) == {"rank", "ink", "sketch"} and a["sketch"]["stage"] == "sketch"
              for a in entries), "post-selection signal")
    rank0 = [a["rank"] for a in entries]
    check(rank0 == sorted(set(rank0)), "lost original order")
    if not entries:
        return {}, {}
    now = rank([(a["rank"], a["sketch"]) for a in entries], cfg)
    q = {v["rank"]: r21_projection(v["sketch"]) for v in entries}
    scores = [now["first"], min(entries, key=lambda t: cost(t["ink"]))["rank"],
              max(rank0, key=lambda k: q[k] if q[k] is not None else -1)]
    # Promote one draft for each method and then return to the same queue.
    order = {k: [n]+[x for x in rank0 if x != n]
             for k, n in zip(("r3", "geometry", "r21"), scores)}
    return order, now


def sketch_entries(row):
    return [{k: c[k] for k in ("rank", "ink", "sketch")}
            for c in row["candidates"] if "sketch" in c]


def result(row, cfg):
    entries = sketch_entries(row)
    tick = perf_counter()
    order, strategy = orders(entries, cfg)
    elapsed = perf_counter()-tick
    choices = row["candidates"]
    old = row["winner"]
    eligible = [c["rank"] for c in choices if "finished" in c]
    ts = dict(id=row["id"], split=row["split"], replay=row["replay"],
              n=len(choices), eligible=eligible, drawings=len(entries), incumbent=old,
              draft_orders=order, timing={**row["elapsed"], "order": elapsed},
              reason=strategy.get("reason", "no_verified_proposals"),
              proposed=strategy.get("first"), pk=cfg["id"])
    if old is None:
        ts.update(status="outside_shortlist", selected={k: None for k in MAIN})
        return ts
    check(old in eligible, "missing verified incumbent")
    ts["family"] = choices[old]["finished"]["family"]
    selected = {"current": old}
    # Fixed fallback is the actual incumbent. No second request to rescue an invalid alternative.
    for name, route in order.items():
        selected[name] = route[0] if route[0] in eligible else old
    if not entries:
        selected.update({k: old for k in MAIN})
    ts["fallback"] = [k for k, route in order.items() if route[0] not in eligible]
    ts["selected"] = selected
    ts["anchor"] = strategy.get("anchor")
    ts["status"] = "comparison" if len(eligible) >= 2 else "single"
    ts["summary"] = {}
    for k in set(selected.values()):
        t = choices[k]
        x = card(t["finished"], cfg)
        p = card(t["sketch"], cfg)
        ts["summary"][str(k)] = dict(metrics=t["metrics"], draft=t["ink"], svg=t["svg"],
                                      sketch_index=p["index"], final_index=x["index"],
                                      sketch_r21=p["r21_projection"], r21=x["r21"],
                                      audited=x["verified_final"], state=x["state"])
    ts["advice"] = strategy.get("comparisons", {})
    ts["vs"] = {}
    for k in ("geometry", "r21", "r3"):
        if selected[k] == old:
            continue
        x = choices[old]
        y = choices[selected[k]]
        ts["vs"][k] = {}
        for stage in ("sketch", "finished"):
            ts["vs"][k][stage] = decide(card(x[stage], cfg), card(y[stage], cfg), cfg)
    return ts


def stamp(root, cfg):
    home = Path(__file__).parent
    hashes = {stem: digest((home/(stem+".py")).read_bytes().replace(b"\r\n", b"\n"))
              for stem in ("evidence", "measure", "relations", "norms", "burden", "evolution",
                           "judge", "material", "trial", "protocol", "source_check", "collect",
                           "wayfinding", "balance", "blind", "controls", "plates", "ballot",
                           "shadow", "speed", "history", "calibration")}
    hashes["renderer"] = digest((home/"plates.cjs").read_bytes().replace(b"\r\n", b"\n"))
    pins = {path.name: digest(path.read_bytes()) for path in sorted((root/"pools").glob("*.zip"))}
    check(len(pins) == len(lock(root)), "incomplete capture")
    observations = {f.name:digest(f.read_bytes()) for f in sorted(data_root(root).glob("*.gz"))}
    check(len(observations)==len(pins)+2, "missing metric tables")
    return dict(policy=cfg, corpus=POPULATION, generator=BASE, sources=hashes,
                observations=data_root(root).name, alternatives=digest(packed(pins)),
                features=digest(packed(observations)),
                study=digest((home/"EXPERIMENT.md").read_bytes().replace(b"\r\n", b"\n")))


def frozen(root, cfg):
    file = root/"decision-lock.json"
    check(file.exists() and json.loads(file.read_bytes()) == stamp(root, cfg),
          "evaluation code or material does not match frozen decision protocol")


def trial(root, cfg, split):
    if split == "test":
        frozen(root, cfg)
    return [result(row, cfg) for row in population(root, [split])]


def stats(results):
    count = Counter()
    for r in results:
        count["cases"] += 1
        count[r["status"]] += 1
        if r["incumbent"] is None:
            continue
        if r["incumbent"] != r["anchor"]:
            count["anchor_diff"] += 1
        for m in MAIN[1:]:
            count[m+"_switched"] += int(r["incumbent"] != r["selected"][m])
            count[m+"_fallback"] += int(m in r["fallback"])
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("split", choices=("pilot", "validation", "test"))
    parser.add_argument("--policy")
    parser.add_argument("--save", action="store_true")
    args = parser.parse_args()
    cfg = policy(args.policy)
    records = trial(args.root, cfg, args.split)
    if args.save:
        path = args.root/"decisions"/(cfg["version"]+"-"+args.split+".jsonl.gz")
        dump_zipped(path, records)
    print(cfg["version"], dict(stats(records)))

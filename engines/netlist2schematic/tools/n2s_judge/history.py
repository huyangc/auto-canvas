"""Reconstruct archived comparisons and verify the frozen six-axis readings first."""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path

from .evidence import check, observer
from .judge import card, decide, policy
from .material import archive, compressed, data_root, dump_zipped, gallery, rows, views
from .measure import measure

SOURCE = {
    "natural": "human/whole", "axis-history": "human/direction",
    "axis-equal": "human/direction", "control-calibration": "human/controlled",
    "control-holdout": "human/controlled", "control-supplement": "human/controlled",
    "archive-development": "model/earlier_versions", "archive-reserved": "model/earlier_versions",
    "Q": "model/earlier_shortlist", "blind": "model/before_after",
    "supplement": "model/reference_pair",
}


def _raw(source):
    return compressed(archive("_local/"+source+".jsonl.gz"))


def _thawed(key):
    api = observer()
    return {k: api.thaw(row) for k, row in _raw(key)}


def panels(root):
    api = observer()
    from readability.native import native
    index = {}
    for k, scene, data in views("natural"):
        index["natural", k] = (scene, measure(scene, "reference", observed=data))
    for group in ("engineer", "axis", "q-sealed", "natural-formal"):
        for k, scene in _thawed(group).items():
            index[group, k] = (scene, None)
    for key, value in _raw("history-bound"):
        index["history", key] = (api.thaw(value["drawing"]), None)
    old = {row["round"]+"/"+row["case"]: row for row in rows(archive("data/r2-partitions.csv"))}
    all_pairs = [r for r in rows(archive("data/r21-pairs.csv")) if r["cohort"] in SOURCE]
    links = {r["key"]: r["id"] for r in rows(archive("data/same-circuit.csv"))}
    demo = {r["key"] for r in all_pairs if r["cohort"] in ("blind", "supplement")}
    for group in ("manifest", "delivered"):
        for obj in _raw(group):
            if obj["id"] in demo:
                index[group, obj["id"]] = (native(obj), None)
    wanted = {links[v] for v in demo}
    gallery_records = {x["id"]: x["record"] for x in gallery(root) if x["id"] in wanted}
    for data in _raw("gt"):
        if data["id"] in wanted:
            index["GT", data["id"]] = (native(data), gallery_records[data["id"]])

    for row in all_pairs:
        cohort, item = row["cohort"], row["key"]
        if cohort == "natural":
            ids = (("natural", item), ("natural-formal", item))
        elif cohort.startswith("control-"):
            ids = (("engineer", item+"-A"), ("engineer", item+"-B"))
        elif cohort.startswith("axis"):
            ids = (("axis", item+"-old"), ("axis", item+"-new"))
        elif cohort == "Q":
            ids = (("q-sealed", item+"-2"), ("q-sealed", item+"-3"))
        elif cohort.startswith("archive"):
            ids = (("history", old[item]["old"]), ("history", old[item]["new"]))
        elif cohort == "blind":
            ids = (("manifest", item), ("delivered", item))
        else:
            ids = (("GT", links[item]), ("delivered", item))
        a, b = [index[i] for i in ids]
        mode = api.equiv(a[0].circuit, b[0].circuit)
        check(mode in ("terminals", "isomorphic"), "not equivalent: "+item)
        both = []
        for tag, (scene, values) in zip("AB", [a, b]):
            q = values or measure(scene, "reference")
            q["stage"] = "control" if cohort.startswith("control-") else "reference"
            for key, number in q["axes"].items():
                old_number = row[tag+"_"+key]
                check((not old_number and number is None) or
                      (old_number and number is not None and abs(float(old_number)-number) < 1e-5),
                      f"reference mismatch {cohort}/{item} {tag} {key} {number} vs {old_number}")
            both.append(q)
        yield dict(source=SOURCE[cohort], group=cohort, id=item, family=row["family"], mode=mode,
                   truth=row["ref"], status=row["evidence"], left=both[0], right=both[1],
                   baseline={k: row[k] for k in ("raw", "strict", "geometry", "corners")})


def cached(root):
    return compressed(data_root(root)/"panel.gz")


def replay(items, cfg):
    for x in items:
        a, b = card(x["left"], cfg), card(x["right"], cfg)
        vote = decide(a, b, cfg, proven_isomorphic=x["mode"] in ("terminals", "isomorphic"))
        local = vote["direction"]
        if x["status"] == "control":
            # Replicate the *old* scoped control experiment separately. Never
            # clear a risk flag on an actual drawing or rank it as eligible.
            check(x["source"] == "human/controlled" and a["topology"] == b["topology"]
                  and a["risks"] == b["risks"] == ["label_discontinuity"]
                  and a["scope"]["jumps"] == b["scope"]["jumps"]
                  and a["coverage_axes"] == b["coverage_axes"], "not a paired control")
            d = sum(vote["contributions"].values())
            local = "A" if d < -1e-8 else "B" if d > 1e-8 else "tie"
        yield dict(source=x["source"], cohort=x["group"], id=x["id"], truth=x["truth"],
                   family=x["family"], evidence=x["status"], **x["baseline"],
                   index=vote["direction"], scoped=local, cautious=vote["decision"], gain=vote["delta"],
                   strong=vote.get("strong"), flags=",".join(vote["reasons"]))


def stats(rows_, column):
    counts = Counter()
    for t in rows_:
        actual, pred = t["truth"], t[column]
        clear = pred in ("A", "B")
        counts["rows"] += 1
        if actual in ("A", "B"):
            counts["eligible"] += 1
            counts["hit" if actual == pred else "wrong" if clear else "no_call"] += 1
            counts["actual_"+actual] += 1
            counts["hit_"+actual] += int(actual == pred)
        elif actual == "tie":
            counts["ties"] += 1
            counts["forced"] += int(clear)
    return counts


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--policy")
    args = p.parse_args()
    path = data_root(args.root)/"panel.gz"
    if not path.exists():
        dump_zipped(path, panels(args.root))
    records = list(replay(cached(args.root), policy(args.policy)))
    for name in SOURCE:
        subset = [v for v in records if v["cohort"] == name]
        z = stats(subset, "index")
        print(name, len(subset), z["eligible"], "directions;",
              "hits", {k: stats(subset, k)["hit"] for k in ("geometry", "corners", "raw", "scoped", "cautious")},
              "cautious wrong", stats(subset, "cautious")["wrong"])


if __name__ == "__main__":
    main()

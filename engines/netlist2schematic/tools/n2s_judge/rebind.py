"""Attach R3.1 cues to the unmodified archive. All old answers stay in the denominator."""
from __future__ import annotations

from .evidence import check, observer
from .history import _raw, _thawed, cached
from .material import archive, compressed, dump_zipped, rows, views
from .observed import addition, extend, feature_store


def _history(root):
    api = observer()
    from readability.native import native
    index = {}
    for key, scene, observed in views("natural"):
        index["natural",key] = scene, observed
    for group in ("engineer", "axis", "q-sealed", "natural-formal"):
        for key, scene in _thawed(group).items():
            index[group,key] = scene, None
    for key, item in _raw("history-bound"):
        index["history", key] = api.thaw(item["drawing"]), None
    old = {row["round"]+"/"+row["case"]:row for row in rows(archive("data/r2-partitions.csv"))}
    links = {row["key"]:row["id"] for row in rows(archive("data/same-circuit.csv"))}
    demo = {t["id"] for t in cached(root) if t["group"] in ("blind","supplement")}
    for group in ("manifest", "delivered"):
        for v in _raw(group):
            if v["id"] in demo:
                index[group,v["id"]] = native(v), None
    required = {links[k] for k in demo}
    for key, scene, observed in views():
        if key in required:
            index["GT",key] = scene, observed

    for row in cached(root):
        group, key = row["group"], row["id"]
        if group == "natural":
            ids = ("natural",key), ("natural-formal",key)
        elif group.startswith("control-"):
            ids = ("engineer",key+"-A"), ("engineer",key+"-B")
        elif group.startswith("axis"):
            ids = ("axis",key+"-old"), ("axis",key+"-new")
        elif group == "Q":
            ids = ("q-sealed",key+"-2"), ("q-sealed",key+"-3")
        elif group.startswith("archive"):
            ids = ("history",old[key]["old"]), ("history",old[key]["new"])
        elif group == "blind":
            ids = ("manifest",key), ("delivered",key)
        elif group == "supplement":
            ids = ("GT",links[key]), ("delivered",key)
        else:
            raise ValueError("unrecognized historical pair type")
        result = dict(group=group, id=key)
        for side, item in zip(("left","right"), ids):
            v, data = index[item]
            check(v.circuit.identity == row[side]["topology"], "changed archive reference")
            result[side] = addition(v, data or api.stable.analyze(v))
        yield result


def history(root):
    path = feature_store(root)/"archive.gz"
    if not path.is_file():
        dump_zipped(path, _history(root))
    for row, meta in zip(cached(root), compressed(path), strict=True):
        check(meta["id"] == row["id"] and meta["group"] == row["group"], "different pair")
        for side in ("left","right"):
            row[side] = extend(row[side],meta[side])
        yield row


if __name__ == "__main__":
    import argparse
    from pathlib import Path
    from collections import Counter
    cmd = argparse.ArgumentParser(description=__doc__)
    cmd.add_argument("root",type=Path)
    args = cmd.parse_args()
    print(Counter(v["group"] for v in history(args.root)))

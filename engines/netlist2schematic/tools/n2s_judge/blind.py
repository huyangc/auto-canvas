"""Build balanced, unlabeled same-style comparison plates and isolated answer keys."""
from __future__ import annotations

import argparse
from collections import Counter
from itertools import combinations
import json
import math
from pathlib import Path

from .evidence import check, digest, packed
from .judge import policy
from .material import case, lock
from .plates import image, plate, render
from .protocol import uniform
from .trial import trial

BLIND_SEED = "readability-r3.0-fresh-comparisons-20261221-01"


def key(item, namespace):
    return uniform(str(item), BLIND_SEED+"/"+namespace)


def validation_pairs(root):
    """Tune on real disagreements, including small differences. No future test vote."""
    candidates = {}
    for version in ("p0", "p1", "p2"):
        results = trial(root, policy(version), "validation")
        for t in results:
            current = t["incumbent"]
            if current is None:
                continue
            for method in ("r3", "r21", "geometry"):
                other = t["selected"][method]
                if other == current:
                    continue
                vals = t["summary"]
                if vals[str(other)]["svg"] == vals[str(current)]["svg"]:
                    continue
                k = t["id"], current, other
                candidates.setdefault(k, set()).add(method+"-"+version if method == "r3" else method)
    return [dict(id=k[0], a=k[1], b=k[2], groups=sorted(groups))
            for k, groups in sorted(candidates.items())]


def development_pairs(root):
    """Random same-style alternatives away from all previously presented circuits."""
    seen = {v["id"] for v in validation_pairs(root)}
    rows = []
    for group in ("pilot", "validation"):
        for t in trial(root, policy("p2"), group):
            k = t["id"]
            if k in seen or t["status"] != "comparison":
                continue
            scenes = case(root, k)["candidates"]
            unique = {}
            for i in t["eligible"]:
                unique.setdefault(scenes[i]["svg"],i)
            if len(unique) < 2:
                continue
            a,b = min(combinations(sorted(unique.values()),2),
                      key=lambda z: key((k,*z),"development-pair"))
            rows.append(dict(id=k,a=a,b=b,groups=["dev-random"]))
    return sorted(rows,key=lambda t:key(t["id"],"development-circuit"))[:64]


def test_pairs(root, cfg):
    """Primary panel sampled before considering a judge's votes; other cohorts are disjoint claims."""
    records = trial(root, cfg, "test")
    pairs, pool = {}, []
    circuits = lock(root)
    for t in records:
        if t["status"] != "comparison":
            continue
        k = t["id"]
        scene = case(root, k)
        seen = {}
        alias = {}
        for j in t["eligible"]:
            viz = scene["candidates"][j]["svg"]
            alias[j] = seen.setdefault(viz, j)
        possible = list(combinations(sorted(seen.values()), 2))
        if not possible:
            continue
        a, b = min(possible, key=lambda q: key((k, *q), "pair"))
        pool.append((k, a, b))
        for g, h in (("current", "r3"), ("r21", "r3")):
            base = alias[t["selected"][g]]
            alt = alias[t["selected"][h]]
            if base == alt:
                continue
            index = (k, min(base, alt), max(base, alt))
            pair = pairs.setdefault(index, dict(id=k, a=index[1], b=index[2], groups=[]))
            pair["groups"].append("vs-"+g)
    used = set()
    for k, a, b in sorted(pool, key=lambda t: key(t[0], "family-unit")):
        if circuits[k]["family"] in used:
            continue
        used.add(circuits[k]["family"])
        pairs.setdefault((k, a, b), dict(id=k, a=a, b=b, groups=[]))["groups"].append("random")
        if len(used) == 72:
            break
    return list(pairs.values())


def schedule(root, cases, prefix, replica):
    """Several repeated and identical images assess visual stability, never statistical support."""
    namespace = prefix+"/"+replica
    true = [dict(v, ordinal=i) for i, v in enumerate(cases)]
    # Swap A/B on the two principal reader forms and reverse repeat orientation.
    fill = sorted(true, key=lambda v: key(v["ordinal"], prefix+"/balance"))
    shift = int(replica == "B")
    for i, t in enumerate(fill):
        t["swap"] = bool((i+shift) % 2)
    repeats = sorted(true, key=lambda v: key(v["ordinal"], prefix+"/repeats"))
    n_repeat = max(2, math.ceil(.09*len(true)))
    n_same = max(2, math.ceil(.025*len(true)))
    complete = true + [dict(v, repeat=True, swap=not v["swap"]) for v in repeats[:n_repeat]]
    complete += [dict(v, identical=True, b=v["a"]) for v in repeats[-n_same:]]
    complete.sort(key=lambda v: key((v["ordinal"], bool(v.get("repeat")), bool(v.get("identical"))), namespace))
    positions = {}
    for i, t in enumerate(complete):
        if not t.get("identical"):
            positions.setdefault(t["ordinal"], []).append(i)
    # Keep repeats out of the same or adjacent plates.
    for x, y in (v for v in positions.values() if len(v)==2):
        if y-x <= 6:
            choices = [i for i in range(len(complete)) if abs(i-x) > 6
                       and len(positions.get(complete[i]["ordinal"], [])) == 1]
            if choices:
                j = choices[0]
                complete[j], complete[y] = complete[y], complete[j]
    result = {}
    for i, t in enumerate(complete):
        pair = [t["a"], t["b"]]
        if t["swap"]:
            pair.reverse()
        r = case(root, t["id"])
        result[replica+str(i+1).zfill(3)] = {**t, "left": pair[0], "right": pair[1],
                     "images": [r["candidates"][p]["svg"] for p in pair]}
    return result


def visual_jobs(root, folder, mapping, batch_size=2):
    scenes = []
    n = 0
    for label, t in mapping.items():
        choices = case(root, t["id"])["candidates"]
        raw = []
        for j, key_ in enumerate(("left", "right")):
            c = choices[t[key_]]
            svg = image(root, t["id"], c["final"], t["images"][j])
            raw.append((label+"   "+("LEFT" if j == 0 else "RIGHT"), svg))
        scenes.append(raw)
        if len(scenes) == batch_size:
            n += 1
            yield plate(folder/(str(n).zfill(3)+".png"), scenes, 762, 468)
            scenes = []
    if scenes:
        yield plate(folder/(str(n+1).zfill(3)+".png"), scenes, 762, 468)


def masked(root, pairs, name, readers):
    base = root/"reading"/name
    base.mkdir(exist_ok=True, parents=True)

    def jobs():
        for reader in readers:
            check(reader in ("A", "B", "C", "D"), "reader id")
            expected = schedule(root, pairs, name, reader)
            target = base/(reader+"-key.json")
            if target.exists():
                check(json.loads(target.read_bytes()) == expected, "keys already exist, use new id")
            else:
                target.write_bytes(packed(expected))
            print(reader, len(expected), "items", digest(target.read_bytes()), flush=True)
            yield from visual_jobs(root, base/reader, expected)
    render(jobs())


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("split", choices=("development","validation", "test"))
    p.add_argument("--policy")
    p.add_argument("--readers", default="AB")
    a = p.parse_args()
    if a.split == "validation":
        pairs = validation_pairs(a.root)
    elif a.split == "development":
        pairs = development_pairs(a.root)
    else:
        pairs = test_pairs(a.root, policy(a.policy))
    print(len(pairs), Counter(label for pair in pairs for label in pair["groups"]))
    masked(a.root, pairs, a.split, a.readers)


if __name__ == "__main__":
    main()

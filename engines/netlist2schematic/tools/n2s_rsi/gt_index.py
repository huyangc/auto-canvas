"""Small, offline retrieval index. No pixels, coordinates, names of nets or judge scores."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import gzip
from itertools import combinations
import os
from pathlib import Path

from n2s_judge.evidence import check, digest, packed
from n2s_judge.material import compressed
from n2s_judge.release import parse

from . import gallery, model, reference, storage


# Content-address the *uncompressed* index so a rebuild is independent of gzip.
INDEX = "7da8a22cf7a07562877d9f37f51ee10fde65179f27ce0d4a2932d7afbe4befcd"
SYMBOLS = {"vdd-port", "ground", "named-ground", "port", "port-filled"}
PASSIVES = {"resistor", "capacitor", "inductor", "diode"}
KINDS = {"inductor-compact": "inductor", "polarized-capacitor": "capacitor",
         "npn-he-netlisted": "npn", "pnp-he-netlisted": "pnp"}


def features(row):
    """Typed devices, supply terminations, signal-net stars and shared terminal pairs."""
    devices = [KINDS.get(d[0], d[0]) for d in row["dev"]]
    parts = Counter(d for d in devices if d not in SYMBOLS)
    stars, edges, passive = Counter(), Counter(), Counter()
    ports = defaultdict(list)
    for i, pin, net, *_ in row["pins"]:
        kind = devices[i]
        if kind in SYMBOLS or (kind in ("nmos", "pmos") and pin == "B"):
            continue
        terminal = kind if kind in ("resistor", "capacitor", "inductor") else kind + "." + pin
        supply = row["net"][net][1]
        if supply == "none":
            ports[net].append((terminal, i))
        else:
            # Sharing ground never establishes a branch between unrelated devices.
            stars[terminal + "@" + supply] += 1
    for group in ports.values():
        group.sort()
        stars["+".join(t for t, _ in group)] += 1
        if len(group) > 12:
            continue  # retain the star, avoid quadratic expansion of common rails
        for (a, i), (b, j) in combinations(group, 2):
            edge = a + ("=" if i == j else "-") + b
            edges[edge] += 1
            if devices[i] in PASSIVES or devices[j] in PASSIVES:
                passive[edge] += 1
    return [dict(c) for c in (parts, stars, edges, passive)]


def _same_signal(a, b):
    shared = a[2].keys() & b[2].keys()
    if shared or a[2]:
        return sorted(shared)
    # A standalone device has no inter-device edge. Match all exposed signal
    # roles instead of treating a common ground terminal as a useful match.
    terminals = {t for t in a[1] if "@" not in t}
    return sorted(terminals) if terminals <= b[1].keys() else []


def path():
    file = os.getenv("N2S_RSI_GALLERY_INDEX")
    check(file, "configure N2S_RSI_GALLERY_INDEX first")
    return Path(file).with_name("gt-review-v1.gz")


def build(study, source, assignment):
    split = study / "gt.gz"
    check(digest(split.read_bytes()) == reference.SPLIT and digest(source.read_bytes()) == reference.GT,
          "different GT corpus or partition")
    check(model.fingerprint(assignment) == gallery.ASSIGNMENT, "different 602-case assignment")
    known = {name: (key, sha) for key, (name, sha) in assignment.items()}
    families, eligible = {}, set()
    for rec in compressed(split):
        name = rec["id"]
        if rec["partition"] == "fit" and name not in known:
            eligible.add(name)
        if name in known or name in eligible:
            families[name] = rec["family"]
    anchors, library = {}, {}
    for row in compressed(source):
        name = row["id"]
        if name not in known and name not in eligible:
            continue
        check(row["docs"] == 1, "ambiguous GT document")
        item = dict(name=name, sha=row["digest"], family=families.get(name), features=features(row))
        if name in known:
            key, expected = known[name]
            check(item["sha"] == expected and key not in anchors, "invalid GT provenance")
            anchors[key] = item
        else:
            check(item["family"] and name not in library, "invalid fit family")
            library[name] = item
    check(set(anchors) == set(assignment) and set(library) == eligible, "incomplete GT index")
    return dict(anchors=anchors, library=library)


def load():
    file = path()
    check(file.is_file(), "build the local GT index with n2s_rsi.gt_index")
    with gzip.open(file) as f:
        raw = f.read(32 * 1024**2)
    check(digest(raw) == INDEX, "changed GT index; rebuild from the frozen source")
    return parse(raw)


def similarity(a, b, metric):
    """Weighted multiset Jaccard for retrieval only. It does not grade a drawing."""
    weights = (2, 3, 5, 5 if metric == "access" else 1)
    num = den = 0
    for x, y, w in zip(a, b, weights, strict=True):
        if not x and not y:
            continue
        common = sum(min(v, y.get(k, 0)) for k, v in x.items())
        num += w * common / (sum(x.values()) + sum(y.values()) - common)
        den += w
    return round(num / den, 6) if den else 0


def select(index, cases, metric):
    """Actual human originals first. Spend a single shared budget across all anchors."""
    check(metric in model.METRICS and 1 <= len(cases) <= 2 and len(set(cases)) == len(cases)
          and all(k in index["anchors"] for k in cases), "choose one issue and one or two known cases")
    anchors = {k: index["anchors"][k] for k in cases}
    used = {a["family"] for a in anchors.values()}
    rows = []
    for key, item in anchors.items():
        rows.append(dict(case=key, name=item["name"], sha=item["sha"], kind="original"))
    ranked = []
    for name, item in index["library"].items():
        if item["family"] in used:
            continue
        for key, anchor in anchors.items():
            a, b = anchor["features"], item["features"]
            # Shared types alone are too weak. Require a matching connection as well.
            if not (a[0].keys() & b[0].keys()):
                continue
            shared = _same_signal(a, b)
            if not shared:
                continue
            if metric == "access" and a[3] and not a[3].keys() & b[3].keys():
                continue
            ranked.append((-similarity(a, b, metric), name, key, shared[:3]))
    # With two examples, try to cover both before filling the last slot.
    ordered = sorted(ranked)
    for target in [*cases, None]:
        for score, name, key, shared in ordered:
            item = index["library"][name]
            if item["family"] in used or (target is not None and key != target):
                continue
            used.add(item["family"])
            rows.append(dict(case=key, name=name, sha=item["sha"], kind="similar",
                             similarity=-score, shared=shared))
            if target is not None or len(rows) == len(anchors) + 3:
                break
    check(3 <= len(rows) <= 5, "too few related fit families; do not borrow validation examples")
    return rows


def main():
    p = argparse.ArgumentParser(description="一次性构建裁判复查的离线拓扑索引")
    p.add_argument("--study", required=True, type=Path)
    p.add_argument("--source", required=True, type=Path)
    args = p.parse_args()
    dest = path()
    mapping = parse(gzip.decompress(Path(os.environ["N2S_RSI_GALLERY_INDEX"]).read_bytes()))
    data = build(args.study, args.source, mapping)
    raw = packed(data)
    check(digest(raw) == INDEX, "different topology index")
    storage.atomic(dest, gzip.compress(raw, mtime=0))
    print(f"{len(data['anchors'])} originals, {len(data['library'])} fit references, {dest}")


if __name__ == "__main__":
    main()

"""Metamorphic tests of measurements, using recomputed synthetic interventions.

Synthetic views are kept in memory, have no delivery proof and cannot be selected.
These demonstrate sensitivity, not human preference or DRC-clean generation.
"""
from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import replace
from itertools import combinations
from pathlib import Path
from zipfile import ZipFile

from .evidence import check, observer
from .judge import card, policy
from .material import case, compressed, data_root, dump_zipped, lock, read_final
from .measure import measure


def transform(v, *, flip=False, delta=(0., 0.), rename=False, reorder=False, split=False):
    c = v.circuit

    def mapped(keys, prefix):
        return {k: prefix+str(i).zfill(5) if rename else k
                for i, k in enumerate(sorted(keys, reverse=True))}
    names = mapped(c.types, "U")
    nets = mapped(set(c.net.values()) | c.rails | c.external | set(v.wires), "Z")

    def items(seq):
        return list(reversed(list(seq))) if reorder else seq

    def point(p):
        return (delta[0]-p[0] if flip else delta[0]+p[0], delta[1]+p[1])

    def box(b):
        (x, y), (z, t) = point(b[:2]), point(b[2:])
        return min(x, z), y, max(x, z), t

    def net(n):
        return nets.get(n, n)

    def pin(q):
        return names[q[0]], q[1]

    def paths(lines):
        for a, b in items(lines):
            m, n = point(a), point(b)
            if reorder:
                m, n = n, m
            if split:
                q = ((m[0]+n[0])/2, (m[1]+n[1])/2)
                yield m, q
                yield q, n
            else:
                yield m, n

    circuit = type(c)({names[x]: c.types[x] for x in items(c.types)},
                      {pin(p): net(c.net[p]) for p in items(c.net)},
                      frozenset(map(net, c.rails)), frozenset(map(net, c.external)))
    words = tuple(replace(t, owner=names.get(t.owner, t.owner), box=box(t.box),
                          net=net(t.net), port=pin(t.port) if t.port else None,
                          anchor=point(t.anchor) if t.anchor else None) for t in items(v.labels or ()))
    proof = {k: {net(n): [point(z) for z in x] if k == "ports" else x
                 for n, x in v.proof.get(k, {}).items()} for k in ("ports", "named", "split", "sides")}
    proof["jumps"] = list(map(net, v.proof.get("jumps", [])))
    return type(v)(circuit, {names[x]: point(v.xy[x]) for x in items(v.xy)},
                   {pin(t): point(v.at[t]) for t in items(v.at)},
                   {names[d]: box(v.boxes[d]) for d in items(v.boxes)},
                   {net(n): tuple(paths(v.wires[n])) for n in items(v.wires)},
                   words if v.labels is not None else None, box(v.frame) if v.frame else None,
                   proof, tuple((net(n), box(b)) for n, b in items(v.supplies)),
                   tuple(paths(v.power_wires)))


def detour(v):
    """Insert a four-corner rectangular excursion inside an otherwise clear strip."""
    m = observer().model
    entries = [(n, idx, a, b) for n in v.wires for idx, (a, b) in enumerate(v.wires[n])]
    blocks = [*v.boxes.values(), *(box for _, box in v.supplies), *(t.box for t in v.labels),
              *(m.region([p], 0) for p in v.at.values()), *(m.region(e, 0) for e in v.power_wires)]

    def intersects(u, r):
        return u[0] <= r[2] and u[1] <= r[3] and u[2] >= r[0] and u[3] >= r[1]

    for net, i, a, b in sorted(entries, key=lambda r: -m.l1(r[2], r[3])):
        if m.l1(a, b) < 64:
            break
        if len(v.circuit.pins.get(net, ())) < 2:
            continue
        for depth in (56, -56, 32, -32):
            p = tuple(x*.75+y*.25 for x, y in zip(a, b))
            q = tuple(x*.25+y*.75 for x, y in zip(a, b))
            dx, dy = (depth, 0) if a[0] == b[0] else (0, depth)
            f, g = (p[0]+dx, p[1]+dy), (q[0]+dx, q[1]+dy)
            r = m.region([p, g], 12)
            if any(intersects(block, r) for block in blocks):
                continue
            if any((n, j) != (net, i) and intersects(m.region([x, y], 0), r)
                   for n, j, x, y in entries):
                continue
            w = list(v.wires[net])
            w[i:i+1] = [(a, p), (p, f), (f, g), (g, q), (q, b)]
            return replace(v, wires={**v.wires, net: tuple(w)})


def labels(v):
    names = list(v.labels)
    for i, j in combinations([i for i, t in enumerate(names) if t.kind == "component" and t.owner], 2):
        a, b = names[i], names[j]
        if abs(a.box[0]-b.box[0])+abs(a.box[1]-b.box[1]) < 60:
            continue
        new_box = (b.box[0], b.box[1], b.box[0]+a.box[2]-a.box[0], b.box[1]+a.box[3]-a.box[1])
        names[i] = replace(a, box=new_box)
        return replace(v, labels=tuple(names))


def disconnected(v):
    for n in v.wires:
        if len({v.at[p] for p in v.circuit.pins[n]}) >= 2:
            return replace(v, wires={k: x for k, x in v.wires.items() if k != n})


def neutral(a, b):
    errors = {}
    for name in a["axes"]:
        x, y = a["axes"][name], b["axes"][name]
        if (x is None) != (y is None):
            errors[name] = "applicability changed"
        elif x is not None and abs(x-y) > 1.e-6:
            errors[name] = y-x
    if a["risks"] != b["risks"]:
        errors["risks"] = b["risks"]
    return errors


def tests(root, subset):
    for key, cfg in lock(root).items():
        if cfg["split"] not in subset:
            continue
        with ZipFile(root/"pools"/(key+".zip")) as f:
            import json
            entry = json.loads(f.read("pool.json"))
            d = read_final(f, entry["incumbent"], root)
        # Remove the proof before making *any* edits, also in the reference control.
        view = transform(d)
        rec = measure(view, "control")
        base = case(root, key)
        delivered = base.get("unmatched") if base["winner"] is None else base["candidates"][base["winner"]]["finished"]
        check(rec["topology"] == delivered["topology"], "pin mismatch in control scene")
        for kind, operation in (
            ("translation", lambda v: transform(v, delta=(257., -617.))),
            ("mirror", lambda v: transform(v, flip=True)),
            ("rename", lambda v: transform(v, rename=True)),
            ("reorder", lambda v: transform(v, reorder=True)),
            ("subdivide", lambda v: transform(v, split=True)),
            ("composition", lambda v: transform(v, delta=(-124, 500), flip=True,
                                               rename=True, reorder=True, split=True)),
            ("detour", detour), ("obscure", labels), ("disconnect", disconnected)
        ):
            other = operation(view)
            yield {"id": key, "split": cfg["split"], "operation": kind, "baseline": rec,
                   "changed": measure(other, "control") if other is not None else None}


def judge_checks(controls, cfg):
    for row in controls:
        name = row["operation"]
        a = card(row["baseline"], cfg)
        info = dict(id=row["id"], kind=name, split=row["split"])
        if not row["changed"]:
            yield dict(info, status="not_applicable")
            continue
        b = card(row["changed"], cfg)
        if name not in ("detour", "obscure", "disconnect"):
            errors = neutral(a, b)
            yield dict(info, status="failed" if errors else "same", details=errors)
        elif name == "disconnect":
            blocked = (b["index"] is None and any(t in b["risks"] for t in
                       ("unconnected_pins", "split_signal", "label_discontinuity")))
            yield dict(info, status="blocked" if blocked else "failed", flags=b["risks"])
        elif a["index"] is None or b["index"] is None:
            yield dict(info, status="no_score", flags=b["risks"]+a["risks"])
        else:
            metric = "label" if name == "obscure" else "trace"
            sub = b["axes"][metric]-a["axes"][metric]
            delta = b["index"]-a["index"]
            yield dict(info, status="lower" if delta < -1.e-7 and sub < -1.e-7 else "failed",
                       metric_change=sub, index_change=delta)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("split", choices=("pilot", "validation", "test"))
    parser.add_argument("--policy", required=True)
    args = parser.parse_args()
    cfg = policy(args.policy)
    if args.split == "test":
        from .trial import frozen
        frozen(args.root, cfg)
    path = data_root(args.root)/"controls"/(args.split+".jsonl.gz")
    if not path.exists():
        dump_zipped(path, tests(args.root, [args.split]))
    records = list(judge_checks(compressed(path), cfg))
    print(Counter((t["kind"], t["status"]) for t in records))
    print("failure examples", [t for t in records if t["status"] == "failed"][:2])


if __name__ == "__main__":
    main()

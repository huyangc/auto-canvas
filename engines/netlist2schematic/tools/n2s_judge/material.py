"""Portable, signed sources for the two loops. Cache measurements, never a winner."""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import tempfile
from collections import Counter
from pathlib import Path
from time import perf_counter
from zipfile import ZipFile

from .collect import FILES, FORMAT, free_ram
from .evidence import check, digest, from_bytes, observer, observer_home, packed
from .measure import measure, signature
from .protocol import BASE

POPULATION = "160b06860d127f5adba77e96e9995a72ebe1f765db956085163415ab715648b7"


def lock(root):
    data = (root / "inputs.json").read_bytes()
    check(digest(data) == POPULATION, "index changed")
    return json.loads(data)["rows"]


def archive(path):
    """Allow only authenticated research files from R2.1."""
    observer()
    root = observer_home()
    data = json.loads((root / "data/r21-release.json").read_bytes())
    expected = {**data["runtime"], **data["cache"], **data["evidence"]}[path]
    f = root / path
    check(digest(f.read_bytes()) == expected, "input changed: " + path)
    return f


def rows(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        yield from csv.DictReader(f)


def compressed(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        for s in f:
            yield json.loads(s)


def dump_zipped(path, items):
    path.parent.mkdir(exist_ok=True, parents=True)
    # A failed process cannot leave half a cache looking complete.
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        stage = Path(tmp) / "buffer"
        with stage.open("wb") as target:
            with gzip.GzipFile(filename="", mode="wb", fileobj=target,
                               compresslevel=5, mtime=0) as f:
                for item in items:
                    f.write(packed(item)+b"\n")
        check(not path.exists(), "cache already exists: " + path.name)
        stage.rename(path)


def views(prefix="gallery"):
    observer()
    from readability.native import native
    from readability.lookup import complete
    corrections = json.loads(archive("_local/observed-corrections.json").read_bytes())
    plans = dict(compressed(archive("_local/"+prefix+"-assessed.jsonl.gz")))
    raw = "gt" if prefix == "gallery" else prefix
    items = compressed(archive("_local/"+raw+".jsonl.gz"))
    obs = compressed(archive("_local/obs-"+prefix+".jsonl.gz"))
    groups = compressed(archive("_local/org-"+prefix+".jsonl.gz"))
    pairs = iter(zip(obs, groups, strict=True))
    for t in items:
        try:
            view = native(t)
        except ValueError:
            continue
        ((k, o), (j, u)) = next(pairs)
        check(k == j == t["id"], "different reference sources")
        if "plan" in plans.get(k, {}):
            o = complete(o, plans[k]["plan"], 3)
        patch = corrections.get(o["asset"], {})
        if patch:
            o["values"].update(patch.get("values", {}))
            u.update(pairs=patch.get("pairs", u["pairs"]), repairs=patch["fix"])
        yield k, view, (o, u)
    check(next(pairs, None) is None, "extra references")


def _gallery():
    reference = {t["id"]: t for t in rows(archive("data/r21-gallery.csv"))}
    count = Counter()
    for key, view, data in views():
        info = reference.pop(key)
        s = measure(view, "reference", observed=data)
        check(info["family"] == s["family"], "family mismatch")
        for k, v in {**s["axes"], "score": s["r21"]}.items():
            old = info[k]
            check((v is None and not old) or
                  (v is not None and old and abs(float(old)-v) < 1e-6), "R2.1 drift: "+key+" "+k)
        count[info["partition"], info["state"]] += 1
        yield dict(id=key, split=info["partition"], band=info["band"],
                   state=info["state"], record=s)
    check(not reference, "reference coverage changed")
    print("exact R2.1 match", sum(count.values()), count, flush=True)


def _signature():
    return digest(packed([signature(), "R21-rehydration-1", "dual-audit-1"]))


def data_root(root):
    return root / ("observed-"+_signature()[:12])


def gallery(root):
    return compressed(data_root(root) / "gallery.jsonl.gz")


def verified_pool(root, key, cfg):
    with ZipFile(root / "pools" / (key+".zip")) as f:
        row = json.loads(f.read("pool.json"))
        check(row["input"] == cfg and row["id"] == key and row["capture"] == FORMAT and
              row["generator"] == BASE, "pool identity failed: " + key)
        check(digest(f.read("input.cir")) == cfg["source"], "source identity failed: " + key)
        return row


def read_final(f, shot, root=None):
    files = [f.read(shot["final"]+"/"+name) for name in FILES]
    check(digest(files[1]) == shot["svg"], "unexpected SVG")
    return from_bytes(f.read("input.cir"), files, root)


def _measure_case(root, key, cfg):
    row = verified_pool(root, key, cfg)
    path = root / "pools" / (key+".zip")
    sha = digest(path.read_bytes())
    result = dict(schema=_signature(), source=sha, id=key, split=cfg["split"],
                  winner=row["winner"], replay=row["replay"], candidates=[])
    sketch, final, identity = [], [], set()
    api = observer()
    with ZipFile(path) as f:
        def audit(s):
            t = perf_counter()
            view = read_final(f, s, root)
            a = measure(view, "final")
            final.append(perf_counter()-t)
            check(a["audit"] and a["scope"]["devices"] == cfg["devices"], "invalid delivered")
            identity.add(a["topology"])
            return a

        # Measure the observed shortlist first. No ranking routine gets to read the final vector.
        for n, shot in enumerate(row["candidates"]):
            check(shot["rank"] == n, "rank mismatch")
            record = {k: v for k, v in shot.items() if k != "drawing"}
            if "drawing" in shot:
                view = api.thaw(shot["drawing"])
                t = perf_counter()
                a = measure(view, "sketch")
                sketch.append(perf_counter()-t)
                identity.add(a["topology"])
                record["sketch"] = a
            result["candidates"].append(record)
        for shot in result["candidates"]:
            if "final" in shot:
                shot["finished"] = audit(shot)
        if row["winner"] is None:
            result["unmatched"] = audit(row["incumbent"])
        else:
            w = result["candidates"][row["winner"]]
            check(w["final"] == "incumbent" and w["svg"] == row["incumbent"]["svg"], "wrong incumbent")
        check(len(identity) == 1, "different circuits")
        result.update(elapsed=dict(sketch=round(sum(sketch), 6), audit=round(sum(final), 6),
                                   baseline=row["incumbent"]["timing"]))
        check(sha == digest(path.read_bytes()), "pool replaced")
    return result


def case(root, key):
    x, = compressed(data_root(root) / (key+".jsonl.gz"))
    check(x["schema"] == _signature() and x["id"] == key, "measurement version")
    check(digest((root / "pools" / (key+".zip")).read_bytes()) == x["source"], "case was replaced")
    return x


def population(root, splits):
    for key, cfg in lock(root).items():
        if cfg["split"] in splits:
            c = case(root, key)
            check(c["split"] == cfg["split"], "partition changed")
            yield c


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("sets", nargs="+", choices=["gallery", "pilot", "validation", "test"])
    ap.add_argument("--available", action="store_true", help="skip still running captures")
    args = ap.parse_args()
    root = args.root.resolve()
    folder = data_root(root)
    print(folder.name, flush=True)
    if "gallery" in args.sets:
        path = folder / "gallery.jsonl.gz"
        if not path.exists():
            dump_zipped(path, _gallery())
        print("GT", digest(path.read_bytes()), flush=True)
    start = perf_counter()
    singles = 0
    count = Counter()
    for key, cfg in lock(root).items():
        if cfg["split"] not in args.sets:
            continue
        file = folder / (key+".jsonl.gz")
        if file.exists():
            case(root, key)
            count["cached"] += 1
            continue
        if args.available and not (root / "pools" / (key+".zip")).is_file():
            count["pending"] += 1
            continue
        check(free_ram() > 2, "measurement memory reserve")
        try:
            result = _measure_case(root, key, cfg)
        except Exception as exc:
            raise RuntimeError("audit failed: "+key) from exc
        dump_zipped(file, [result])
        singles += 1
        count["circuits"] += 1
        count["verified"] += sum("finished" in r for r in result["candidates"])
        if singles % 12 == 0:
            print(count, round(perf_counter()-start, 1), flush=True)
    print(count, "end", flush=True)


if __name__ == "__main__":
    main()

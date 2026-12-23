"""Build an offline, unlabelled supplement from held-out native gallery families.

This is an explicit preparation command, never executed by a trial. No rating,
metric value, GT coordinate, grade or model vote determines which drawings survive.
"""

from collections import Counter, defaultdict
from contextlib import redirect_stdout
import gzip
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from n2s_judge import collect, delivery, prospect, transfer
from n2s_judge.evidence import check, digest, packed
from n2s_judge.material import compressed
from n2s_judge.norms import band
from n2s_judge.release import activate, parse, read

from . import evidence, model, solver, storage

SCHEME = "holdout-formal-v1"
BUDGET = dict(time_seconds=36, quality_seconds=24)


def prospects(study, source, local, scratch):
    """Verify the archived GT corpus and retain only unexposed electrical topologies."""
    activate(study)
    release = read(study / "runtime/data/r21-release.json")
    check(digest(source.read_bytes()) == release["cache"]["_local/gt.jsonl.gz"], "gallery drift")
    blocked = evidence.blocked_families(study) | {
        q["family"] for q in transfer.inputs(study / "transfer").values()
    }
    meta = {
        r["id"]: r
        for r in compressed(study / "gt.gz")
        if r["partition"] == "holdout" and r["family"] not in blocked and 3 <= r["devices"] <= 32
    }
    refs = {r["id"]: r for r in compressed(source) if r["id"] in meta}
    check(refs.keys() == meta.keys(), "missing held-out reference")
    exported = prospect.export(refs, local)
    unique = {}
    counts = Counter()
    for request in sorted(exported, key=lambda x: model.fingerprint([SCHEME, x["id"]])):
        k = request["id"]
        why, row = prospect.preflight(refs[k], request, scratch)
        counts[why] += 1
        if row:
            check(row["family"] == meta[k]["family"], "exported family changed")
            unique.setdefault(row["family"], row)
    # Interleave size bands in a fixed order, independent of drawing quality.
    groups = defaultdict(list)
    for f, row in sorted(unique.items(), key=lambda x: model.fingerprint([SCHEME, x[0]])):
        groups[band(row["devices"])].append(row)
    rows = []
    check(groups, "no exportable holdout families")
    for j in range(max(len(g) for g in groups.values())):
        for group in sorted(groups):
            if j < len(groups[group]):
                rows.append(groups[group][j])
    return dict(
        schema=SCHEME, controls=BUDGET, engine=read(model.CONFIG)["baseline"],
        intake=dict(counts), rows={f"S{i:04}": row for i, row in enumerate(rows, 1)},
    )


def capture(row, folder):
    """Two different, fully verified deliveries from a single frozen engine shortlist."""
    from netlist2schematic.flow import run_flow

    path = folder / "input.cir"
    path.write_bytes(row["text"].encode())
    check(digest(path.read_bytes()) == row["source"], "invalid source")
    args = {k: row[k] for k in ("cell", "seed", "iterations")}

    def execute(out):
        with redirect_stdout(StringIO()):
            run_flow.run(path, out_dir=out, **args, **BUDGET)

    files, seen = collect._observe(lambda: collect._deliver(execute, folder / "original"))
    one = delivery.audit(path, files, scene=True)
    check(one.observation["family"] == row["family"], "topology changed")
    # One random-looking, stable shortlist order. Never choose on aesthetic scores.
    choices = sorted(
        (k for k in range(len(seen["shots"])) if k != seen["chosen"]),
        key=lambda k: model.fingerprint([SCHEME, row["family"], k]),
    )
    for k in choices[:4]:
        try:
            with TemporaryDirectory(dir=folder) as tmp:
                alt = collect._deliver(execute, Path(tmp) / "alternative", seen["shots"][k])
                other = delivery.audit(path, alt, scene=True)
                delivery.check_run(one, other, experiment=True)
                if delivery.displayed(one.image) == delivery.displayed(other.image):
                    continue
                both = [[solver.encoded(p.read_bytes()) for p in paths] for paths in (files, alt)]
                # Randomize the underlying A/B identity as well as each visual panel.
                if int(model.fingerprint([SCHEME, "side", row["family"]])[:2], 16) % 2:
                    both.reverse()
                return dict(source=row["text"], native=both)
        except (RuntimeError, ValueError, KeyError, IndexError, TypeError, TimeoutError):
            continue
    return None


def pack(path, obj):
    storage.atomic(path, gzip.compress(packed(obj), compresslevel=4, mtime=0))


def unpack(path):
    with gzip.open(path) as f:
        raw = f.read(64 * 1024**2)
        check(not f.read(1), "oversized reserve record")
    return parse(raw)


def generate(study, source, local, folder, count):
    activate(study)
    check(count > 0, "positive maximum")
    check(not folder.is_relative_to(model.ROOT), "keep reserve out of the checkout")
    check(not (folder / "seal.json").exists(), "already sealed")
    policy = read(model.CONFIG)
    check(solver.engine_id(solver.checkout_id()) == solver.engine_id(policy["baseline"]), "wrong engine")
    check(
        not solver.git("status", "--porcelain", "--", model.ENGINE_PATH + "/netlist2schematic"),
        "dirty engine",
    )
    folder.mkdir(exist_ok=True, parents=True)
    source_file = folder / "pool.gz"
    if not source_file.exists():
        with TemporaryDirectory(dir=folder) as scratch:
            data = prospects(study, source, local, Path(scratch))
        pack(source_file, data)
    data = unpack(source_file)
    check(
        data["controls"] == BUDGET and data["schema"] == SCHEME
        and data["engine"] == policy["baseline"],
        "different selection policy",
    )
    batch = folder / "progress.json"
    index = read(batch) if batch.exists() else dict(
        scheme=SCHEME, inputs=digest(source_file.read_bytes()), limit=count,
        engine=data["engine"], controls=data["controls"], eligible=len(data["rows"]), attempts={},
    )
    check(
        index["inputs"] == digest(source_file.read_bytes())
        and index["limit"] == count and index["engine"] == policy["baseline"],
        "resume with identical registration",
    )
    done = index["attempts"]
    ready = sum("hash" in v for v in done.values())
    print("Registered", len(data["rows"]), "families. Already available", ready, flush=True)
    for key, item in data["rows"].items():
        if ready >= count:
            break
        if key in done:
            continue
        risks = storage.resources(folder, policy["limits"])["risks"]
        check(not risks, "resume later: " + ",".join(risks))
        row = dict(family=item["family"], n=item["devices"], source=item["source"])
        try:
            with TemporaryDirectory(dir=folder, prefix="capture-") as name:
                picked = capture(item, Path(name))
            if picked:
                file = folder / (key + ".gz")
                pack(file, picked)
                row["hash"] = digest(file.read_bytes())
                ready += 1
            else:
                row["skip"] = "no_distinct_verified_alternative"
        except (ValueError, RuntimeError, KeyError, IndexError, TypeError, TimeoutError) as exc:
            row["skip"] = type(exc).__name__
        done[key] = row
        storage.atomic(batch, packed(index))
        if len(done) <= 4 or len(done) % 10 == 0:
            print("Checked", len(done), "available", ready, flush=True)
    check(ready > 0, "no eligible reserve pairs")
    seal = packed(index)
    storage.atomic(folder / "seal.json", seal)
    print("Sealed", ready, "of", len(done), "sha256", digest(seal), flush=True)


def main():
    from argparse import ArgumentParser

    p = ArgumentParser(description="Build a separate blind reserve locally, using no model calls.")
    p.add_argument("--study", type=Path, required=True)
    p.add_argument("--local", type=Path, required=True)
    p.add_argument("--source", type=Path, required=True)
    p.add_argument("--folder", type=Path, required=True)
    p.add_argument("--count", type=int, default=100)
    o = p.parse_args()
    folder = o.folder.resolve()
    with storage.writer(folder):
        generate(o.study.resolve(), o.source.resolve(), o.local.resolve(), folder, o.count)


def manifest(info):
    folder = Path(info["folder"])
    raw = (folder / "seal.json").read_bytes()
    check(digest(raw) == info["sha256"], "changed reserve seal")
    data = parse(raw)
    check(data["scheme"] == SCHEME and data["controls"] == BUDGET, "unexpected reserve format")
    check(data["engine"] == read(model.CONFIG)["baseline"], "different reserve generator")
    items = {k: t for k, t in data["attempts"].items() if "hash" in t}
    check(0 < len(items) <= data["limit"] and len(data["attempts"]) <= data["eligible"],
          "invalid reserve size")
    check(len({item["family"] for item in items.values()}) == len(items), "duplicate topology")
    return items


def stored(folder, key, expected):
    from n2s_judge.rounds import case_id

    f = folder / (case_id(key) + ".gz")
    check(f.resolve().parent == folder and not f.is_symlink(), "invalid reserve path")
    check(digest(f.read_bytes()) == expected["hash"], "changed independent pair")
    record = unpack(f)
    check(set(record) == {"source", "native"} and len(record["native"]) == 2, "unlabelled pairs only")
    src = record["source"].encode()
    check(digest(src) == expected["source"], "changed independent source")
    return src, record["native"]


def pair(home, folder, key, expected):
    src, files = stored(folder, key, expected)
    with TemporaryDirectory(dir=home, prefix="verify-pair-") as temp:
        path = Path(temp) / "input.cir"
        path.write_bytes(src)
        a, b = (solver.recheck(path, arm) for arm in files)
        delivery.check_run(a, b, experiment=True)
        check(
            a.observation["family"] == b.observation["family"] == expected["family"]
            and a.params["controls"]["limit"] == BUDGET["time_seconds"]
            and a.params["controls"]["normal"] == BUDGET["quality_seconds"]
            and delivery.displayed(a.image) != delivery.displayed(b.image),
            "different family, budget or identical drawing",
        )
        return solver.proof_pair(a, b)


def register(home, study, policy, folder, sha):
    """Count real eligible families, audit native files, retain just the external binding."""
    from types import SimpleNamespace

    blocked = evidence.blocked_families(study)
    proxy = SimpleNamespace(study=study, policy=policy)
    original = {t["inputs"][0]["family"] for _, t in evidence.pick_unseen(proxy, blocked)}
    blocked |= {row["family"] for row in transfer.inputs(study / "transfer").values()}
    holdout = {r["family"] for r in compressed(study / "gt.gz") if r["partition"] == "holdout"}
    info = dict(folder=str(folder), sha256=sha)
    extra = set()
    for k, item in manifest(info).items():
        f = item["family"]
        check(f in holdout and f not in blocked and f not in original and f not in extra,
              "confirmation families must be disjoint and held out")
        pair(home, folder, k, item)
        extra.add(f)
    check(extra, "empty supplement")
    return dict(
        **info, original=len(original), extra=len(extra), families=sorted(original | extra),
    )


def verify(home, state, *, deep=False):
    """Check the frozen supplements without drawing a ballot or consuming a family."""
    info = state.init.get("reserve")
    if not info:
        return None
    folder = Path(info["folder"])
    if deep:
        check(register(home, state.study, state.policy, folder, info["sha256"]) == info,
              "confirmation population changed")
    else:
        entries = manifest(info)
        check(len(entries) == info["extra"] and
              len(set(info["families"])) == info["original"] + info["extra"],
              "confirmation count changed")
        for k, item in entries.items():
            check(item["family"] in info["families"], "unknown confirmation family")
            stored(folder, k, item)
    return dict(supplement=info["extra"], original=info["original"], deep=deep)


def unseen(db, state, blocked):
    """Freeze the same sample obtained by globally sorting every eligible family."""
    info = state.init["reserve"]
    folder = Path(info["folder"])
    items = manifest(info)
    blocked = blocked | state.seen
    permitted = set(info["families"]) - blocked
    if len(permitted) < state.policy["judge"]["min_visual"]:
        return
    salt = state.policy["sample_salt"]
    selected = set(sorted(permitted, key=lambda f: model.fingerprint([salt, f]))[
        :state.policy["limits"]["review_size"]
    ])
    primary = set(info["families"]) - {q["family"] for q in items.values()}
    eligible = primary & selected
    if eligible:
        found = set()
        for k, p in evidence.pick_unseen(state, blocked | (primary - eligible)):
            family = p["inputs"][0]["family"]
            check(family in eligible, "unexpected confirmation family")
            found.add(family)
            yield k, p
        check(found == eligible, "missing registered original")
    for k, item in items.items():
        if item["family"] in selected:
            yield k, pair(db.home, folder, k, item)


if __name__ == "__main__":
    main()

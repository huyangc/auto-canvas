"""One blinded human checkpoint after each completed review cycle.

Selection uses past receipts only. Human checks form a separate development
guard; they never boost the primary count or rewrite a completed decision.
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from n2s_judge import fresh, lab_book
from n2s_judge.evidence import check, digest
from . import scoring, solver, storage
from .model import fingerprint

PAGE = "calibration.html"


def interval(state):
    return state.policy["visual"]["calibration_interval"]


def history(state):
    return [
        r
        for r in state.runs.values()
        if r["axis"] == "algorithm"
        and r["scope"] == "full"
        and r.get("outcome") not in {None, "stopped"}
    ]


def due(state):
    if state.policy["judge"].get("fixed_checkpoints") and state.due():
        return False
    return len(history(state)) >= (len(state.human) + 1) * interval(state)


def pool(db, state, rounds):
    for t in rounds:
        outcomes = {}
        if "votes" in t:
            outcomes = {row["id"]: row for row in db.read(t["id"] + "/labels")}
        for key in t["done"]:
            ref = t["id"] + "/cases/" + key
            row = db.read(ref)["row"]
            if row["status"] != "paired" or row["same"]:
                continue
            pick = row["comparison"]["decision"]
            tally = outcomes.get(key)
            visual = tally["target"] if tally else None
            r33 = row.get("conventions", {}).get("decision")
            if visual and visual in "AB" and visual != pick:
                priority = 0
            elif (tally and not tally["unanimous"]) or (r33 and r33 != pick):
                priority = 1
            elif pick not in ("A", "B"):
                priority = 2
            else:
                priority = 3
            yield dict(
                id=ref,
                family=row["family"],
                images=[row[s]["svg"] for s in "AB"],
                priority=priority,
                judge=pick,
                visual=visual,
            )


def history_pool(study):
    # Optional filler from already exposed development pairs. No confirmation
    # family or unlabelled reserve can enter this calibration.
    for name, item, obs in lab_book.samples(study):
        if name == "field/finished" and "random" in item["groups"]:
            images = next(iter(item["readers"].values()))["images"]
            yield dict(
                id="archive/" + item["id"],
                family=obs[0]["family"],
                images=images,
                priority=4,
                judge=None,
                visual=None,
            )


def pick(candidates, n, seed, avoid):
    """Use two uniformly hashed controls plus up to six informative pairs."""
    each = {}

    def order(row):
        return fingerprint([seed, row["images"]])

    for v in candidates:
        if fingerprint(sorted(v["images"])) in avoid:
            continue
        key = v["family"]
        if key not in each or (v["priority"], order(v)) < (each[key]["priority"], order(each[key])):
            each[key] = v
    values = sorted(each.values(), key=order)
    random = values[: min(n, 2)]
    return (
        random + sorted(values[len(random) :], key=lambda v: v["priority"])[: max(0, n - len(random))]
    )


def build(db, state, checkpoint):
    start = (checkpoint - 1) * interval(state)
    group = history(state)[start : start + interval(state)]
    check(len(group) == interval(state), "missing calibration rounds")
    after = group[-1]["id"]
    seed = fingerprint(["operator", checkpoint, [r["seal"] for r in group]])
    n = state.policy["visual"]["calibration_size"] - 2
    check(1 <= n <= 9, "invalid deck size")
    avoid = {h for past in list(state.human.values())[: checkpoint - 1] for h in past["pairs"]}
    candidates = list(pool(db, state, group))
    sample = pick(candidates, n, seed, avoid)
    if len(sample) < n:
        prev = {r["family"] for r in sample}
        remaining = [q for q in history_pool(state.study) if q["family"] not in prev]
        extra = pick(remaining, n - len(sample), seed, avoid)
        # Exhaustion is explicit. Old examples can still check reader consistency
        # when every historical pair has been seen. Do not count them twice.
        sample.extend(extra)
        if not sample:
            sample = pick(remaining, n, seed, set())
    check(sample, "no approved human examples")
    keys = fresh.balanced(sample, "H", seed)
    for row in keys.values():
        row["checkpoint"] = seed
    return dict(number=checkpoint, after=after, keys=keys, entries={v["id"]: v for v in sample})


def pair(db, state, t):
    if not t["id"].startswith("archive/"):
        job = db.read(t["id"])
        return solver.case_evidence(job)
    k = t["id"].split("/")[-1]
    base = state.study / "transfer"
    arms = []
    with ZipFile(base / "pools" / (k + ".zip")) as z:
        for sha in t["images"]:
            matches = [
                p.split("/")[0]
                for p in z.namelist()
                if p.endswith("/view.svg") and digest(z.read(p)) == sha
            ]
            check(matches, "missing historical drawing")
            arms.append(solver.from_pool(base, k, matches[0]))
    return solver.proof_pair(*arms)


def expose(db, state):
    check(due(state) and not state.active, "not a human checkpoint")
    pack = build(db, state, len(state.human) + 1)
    pictures = {}
    for item in pack["entries"].values():
        source = pair(db, state, item)
        check(item["images"] == source["images"], "human image drift")
        for sha, b64 in zip(item["images"], source["pictures"], strict=True):
            pictures[sha] = solver.decoded(b64)
    with TemporaryDirectory(dir=db.home) as tmp:
        path = Path(tmp) / PAGE
        fresh.masked_html(path, pack["keys"], pictures, "H")
        storage.atomic(db.home / PAGE, path.read_bytes())
    return pack


def evaluate(pack, reply):
    key = pack["keys"]
    check(
        type(reply) is dict
        and set(reply) == {"reader", "formHash", "answers"}
        and reply["reader"] == "H"
        and reply["formHash"] == fingerprint(key)
        and type(reply["answers"]) is dict
        and set(reply["answers"]) == set(key),
        "expected the complete exported human form at this checkpoint",
    )
    primary = {}
    repeats = {}
    notes = {}
    ties = []
    for k, item in key.items():
        r = reply["answers"][k]
        check(
            type(r) is dict
            and set(r) <= {"vote", "reason"}
            and r.get("vote") in ("L", "R", "T", "U")
            and isinstance(r.get("reason", ""), str)
            and len(r.get("reason", "")) <= 2000,
            "bad human answer",
        )
        v = r["vote"]
        if item.get("identical"):
            ties.append(v == "T")
            continue
        if v in ("L", "R"):
            v = "AB"[item["left" if v == "L" else "right"]]
        name = item["id"]
        if item.get("repeat"):
            repeats[name] = v
        else:
            primary[name] = v
            notes[name] = r.get("reason", "").strip()
    check(
        ties and all(ties) and repeats and all(v == primary[k] for k, v in repeats.items()),
        "inconsistent controls; review the full blind form again",
    )
    check(any(v != "U" for v in primary.values()), "no interpretable human answer")
    entries = pack["entries"]
    disagree = [
        k
        for k, v in primary.items()
        if v in ("A", "B") and entries[k]["judge"] in ("A", "B") and entries[k]["judge"] != v
    ]
    record = dict(
        after=pack["after"],
        number=pack["number"],
        form=fingerprint(key),
        pairs=sorted(fingerprint(sorted(e["images"])) for e in entries.values()),
        source_round=len(primary) - sum(k.startswith("archive/") for k in primary),
        count=len(primary),
        controls=len(ties) + len(repeats),
        counts=dict(Counter(primary.values())),
        disagree=sorted(disagree),
    )
    return record, dict(entries=entries, labels=primary, notes=notes, reply=reply)


def submit(db, state, reply):
    check(due(state) and not state.active, "no human calibration pending")
    record, body = evaluate(build(db, state, len(state.human) + 1), reply)
    name = "human/" + record["after"]
    db.record("calibrate", record, {name: body})
    state.apply(db.events[-1])
    return record


def verify(db, state):
    for i, expected in enumerate(state.human.values(), 1):
        body = db.read("human/" + expected["after"])
        check(evaluate(build(db, state, i), body["reply"]) == (expected, body), "human audit changed")


def prior_guards(db, state, trial, configs):
    # The checkpoint refers to the last algorithm round. Its answers only existed
    # AFTER the closing judge review. Replaying that review must not see them.
    for after in state.human:
        if int(state.human_at[after][1:]) >= int(trial["id"][1:]):
            continue
        body = db.read("human/" + after)
        for k, target in body["labels"].items():
            if target == "U":
                continue
            from . import geometry_archive

            entry = pair(db, state, body["entries"][k])
            obs = entry["inputs"]
            if geometry_archive.used(configs) and "/cases/" in k:
                rid, case = k.split("/cases/", 1)
                obs = geometry_archive.history(db, state, rid, case, entry)
            yield (
                "engineer-" + after,
                scoring.coded("engineer", dict(id=k, target=target), obs, configs, policy=trial["policy"]),
            )

"""Start a fresh schedule from accepted native deliveries, never from old votes or a checkout tip."""

from pathlib import Path
from tempfile import TemporaryDirectory

from n2s_judge import aggregate
from n2s_judge.evidence import check, digest, packed

from . import model, scoring, solver, storage


def initialize(db, data, previous, tip, checkup):
    previous = Path(previous).resolve(strict=True)
    check(previous != db.home.resolve(), "use a new lab for continuation")
    with storage.Ledger(previous, readonly=True) as old:
        check(old.tip == tip, "predecessor changed since audit")
        state = model.State(old)
        check(not state.active, "finish the previous experiment first")
        for k in ("measurements", "evidence", "registration"):
            check(state.env[k] == data["env"][k], "incompatible study: " + k)
        old.audit()
        ref = state.current["algorithm"]
        rid = ref["basis"]
        trial = state.runs.get(rid)
        check(
            trial
            and trial["axis"] == "algorithm"
            and trial["scope"] in ("full", "confirm")
            and ((trial["outcome"] == "promoted" and not trial["reasons"]) or rid in state.owner_decisions)
            and rid in state.stack
            and trial["candidate"] == ref
            and not trial["screen"]["errors"]
            and trial["before"]["judge"] == data["initial"]["judge"]
            and ref["source"] == solver.engine_id(ref["commit"]),
            "expected a complete promotion assessed with R3.1",
        )
        items = model.cohorts(state.study)
        check(set(items) == set(trial["done"]) == set(trial["cases"]), "incomplete promoted cohort")
        chain = list(state.init.get("continuation", {}).get("lineage", ()))
        chain += [
            state.runs[t]["candidate"]["commit"]
            for t in state.stack if state.runs[t]["axis"] == "algorithm"
        ]
        check(chain and chain[-1] == ref["commit"], "wrong algorithm lineage")
        if data["tracking"]:
            from .version_git import Git

            parents = [state.policy["baseline"], *chain[:-1]]
            Git().revisions(zip(parents, chain, strict=True))
        # Only hashes, family exclusions, exposure counts and native results cross this boundary.
        # A calibration left unanswered in the former study stays there.
        observations = trial["screen"]["conventions"]["B"]
        data["continuation"] = dict(
            tip=tip,
            round=rid,
            algorithm=ref["commit"],
            lineage=chain,
            seal=trial["seal"],
            cases=len(items),
            seen=sorted(state.seen),
            spent=sorted(state.spent),
            observations=dict(
                total=len(items),
                **{k: observations[k] for k in ("rails", "outside", "identified_io", "left_first")},
            ),
        )
        data["initial"]["algorithm"] = dict(ref, basis="seed")
        files = {"original-check": checkup, "seed/diagnosis": old.read(rid + "/diagnosis")}
        native_id = ref.get("native_basis", rid)
        data["initial"]["algorithm"].pop("native_basis", None)
        db.record("init", data, files, stream=cases(old, native_id, items, db.home, data["env"]["policy"]))


def cases(old, rid, items, home, policy):
    for i, key in enumerate(sorted(items)):
        if i % 32 == 0:
            check(not storage.resources(home, policy["limits"])["risks"], "resource limit during import")
        original = old.read(f"{rid}/cases/{key}")
        row = original["row"]
        check(
            row["status"] == "paired" and row["id"] == key and row["n"] == items[key]["n"]
            and len(original["native"]) == 3
            and digest(solver.decoded(original["native"][1])) == row["B"]["svg"],
            "missing or damaged promoted output " + key,
        )
        # No previous A, comparison, judge label, user answer, model vote or intermediate.
        entry = dict(row={k: row[k] for k in ("status", "id", "n", "B")}, native=original["native"])
        if policy["algorithm"].get("timing") == "full_history":
            clock = original["duration"]["B"]
            entry["duration"] = {"B": {k: clock[k] for k in ("status", "seconds")}}
        yield "seed/cases/" + key, entry


def verify(db, state, *, deep):
    source = state.init.get("continuation")
    if not source:
        return None
    ref = state.init["initial"]["algorithm"]
    items = model.cohorts(state.study)
    check(
        source["algorithm"] == ref["commit"] == source["lineage"][-1]
        and ref["source"] == solver.engine_id(ref["commit"])
        and set(source["spent"]) <= set(source["seen"])
        and ref["basis"] == "seed"
        and source["cases"] == len(items)
        and {"seed/cases/" + k for k in items} == {k for k in db.objects if k.startswith("seed/cases/")},
        "incomplete continuation",
    )
    checked = 0
    if deep:
        cfg = model.rule(state.init["initial"]["judge"]["spec"])
        with TemporaryDirectory(dir=db.home) as work:
            for k, item in items.items():
                path = Path(work) / (k + ".cir")
                path.write_bytes(solver.source(state.study, item))
                artifact = solver.baseline(db, state.study, ref, item, path)
                card = scoring.card(artifact.observation, cfg)
                reduced = aggregate.reduced(
                    card, artifact.proof["metrics"], artifact.proof["svg"], artifact.params["stage"]
                )
                check(
                    artifact.params["controls"] == item["bound"]["params"]["controls"]
                    and packed(reduced) == packed(db.read("seed/cases/" + k)["row"]["B"]),
                    "continuation replay changed " + k,
                )
                checked += 1
    return dict(cases=len(items), native_rechecked=checked, reference=source["algorithm"])

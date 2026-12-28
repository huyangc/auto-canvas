"""Register families, screen previous pairs, and produce a short research brief."""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path

from n2s_judge import delivery, lab_book, observed, rounds
from n2s_judge.evidence import check, digest
from . import archive, scoring, geometry_archive
from .scoring import card
from n2s_judge.material import compressed
from n2s_judge.norms import band
from n2s_judge.release import read

from . import admission, gates, runtime, solver
from .model import METRICS, cohorts, fingerprint, rule


def rules(trial):
    a = rule(trial["before"]["judge"]["spec"])
    b = rule(trial["candidate"]["spec"]) if trial["axis"] == "judge" else a
    return dict(current_judge=a, proposed=b)


def studied(state, db, trial, configs):
    previous = state.runs.values()
    for r in previous:
        if r["id"] == trial["id"]:
            break
        if not gates.fresh_feedback(state, r):
            continue
        opinions = db.read(r["id"] + "/labels")
        data = db.read(r["id"] + "/panel")
        for t in opinions:
            entry = data["questions"][t["id"]]
            views = entry["inputs"]
            if geometry_archive.used(configs):
                views = geometry_archive.history(db, state, r["id"], t["id"], entry)
            yield "seen-" + r["id"], scoring.coded(
                "seen", t, views, configs, policy=trial["policy"]
            )


def retrospective(state, db, trial):
    configs = rules(trial)
    controls = None
    if geometry_archive.used({"new": configs["proposed"]}):
        from . import judge_lab

        controls = judge_lab.controls(configs["proposed"])
    panels = defaultdict(list)
    for name, trial_question, obs in lab_book.samples(state.study):
        code = {
            "field/finished": "field",
            "field/sketch": "sketch",
            "human/whole": "human",
            "C": "C",
            "T": "T",
        }.get(name)
        if not code:
            continue
        if name.startswith("field/") and "random" not in trial_question["groups"]:
            continue
        if any("conventions" in cfg or cfg.get("schema") == scoring.rubric.SCHEMA
               for cfg in configs.values()):
            obs = archive.pair(state.study, db.home, name, trial_question, obs)
        if geometry_archive.used(configs):
            obs = geometry_archive.primary(state.study, name, trial_question, obs)
        decision = scoring.coded(name, trial_question, obs, configs, policy=trial["policy"])
        panels[code].append(decision)
    for name, t in studied(state, db, trial, configs):
        panels[name].append(t)
    from . import calibration

    for name, t in calibration.prior_guards(db, state, trial, configs):
        panels[name].append(t)
    result = gates.judge_screen(panels, trial["policy"])
    if controls:
        result["controls"] = controls
    return result, panels


def allowed_ids(state, requested, scope):
    """Use all pre-registered evidence for promotion. Only a pilot accepts a subset."""
    population = cohorts(state.study)
    check(scope == "pilot" or not requested, "no hand-picked trials for advancement")
    if requested:
        check(
            set(requested) <= population.keys() and len(set(requested)) == len(requested),
            "unknown or repeated case; reserve families excluded",
        )
        ids = sorted(requested)
    elif scope == "pilot":
        ids = balanced(population, state.policy["limits"]["pilot_size"], state.policy["sample_salt"])
    else:
        ids = balanced(population, len(population), state.policy["sample_salt"])
    if state.policy["algorithm"].get("timing") == "full_history":
        return ids, []
    timing = balanced(population, state.policy["algorithm"]["timing_sample"], "wall-clock")
    return ids, [] if scope == "pilot" else sorted(timing)


def balanced(items, n, salt):
    """Interleave cohorts and sizes, with stable hash order inside each stratum."""
    buckets = defaultdict(list)
    for k, item in items.items():
        buckets[item["pool"], band(item["n"])].append(k)

    def weight(k):
        return fingerprint([salt, k])

    stream = []
    for key, values in buckets.items():
        for j, k in enumerate(sorted(values, key=weight)):
            stream.append((j, weight(key), k))
    return [t[2] for t in sorted(stream)[:n]]


def summary(db, state, trial, *, execute=False, deep=False):
    items = cohorts(state.study)
    check(trial["done"] == trial["cases"], "partial round")
    if trial["scope"] in ("full", "confirm"):
        check(set(trial["cases"]) == set(items), "incomplete registry")
    tests, rows, timings = [], [], []
    for key in trial["done"]:
        r = db.read(solver.case_key(trial, key))
        check(key == r["row"]["id"], "wrong case")
        rows.append(r["row"])
        timings.append(r["duration"])
        if "A" in r["duration"]:
            tests.append(key)
    check(sorted(tests) == trial["meta"]["timing"], "timing set drift")
    groups = {k: items[k]["pool"] for k in trial["cases"]}
    from . import web

    policy = trial.get("policy", state.policy)
    pilot = trial["scope"] == "pilot"
    if policy["algorithm"].get("timing") == "full_history":
        check(not tests, "unexpected extra timing run")
        if not pilot:
            timings = list(runtime.historical(db, trial, items, rows, timings))
    result = gates.algorithm_screen(rows, timings, policy, groups, pilot=pilot)
    target = trial["meta"].get("target")
    if target:
        check(target == admission.target_cases(state.study, target["name"]), "changed topology scope")
    admission.screen(result, rows, trial, policy)
    sample = web.selection(rows, policy["limits"])
    if policy["algorithm"].get("web") == "diagnostic":
        # The recorded observation is immutable. Deep verification re-audits native
        # evidence, and never changes admission based on a fresh browser run.
        report = web.observe(db, state, trial, sample) if execute else trial["screen"]["web"]
        if not report["passed"]:
            result.setdefault("warnings", []).append("browser_sample_failed")
    else:
        report = web.check_batch(db, state, trial, sample) if execute else trial["screen"]["web"]
        ok = web.validate(report, sample)
        if deep:
            replayed = web.check_batch(db, state, trial, sample)
            check(
                web.validate(replayed, sample) == ok
                and [(r["id"], r["ok"], r.get("phase"), r.get("candidate")) for r in replayed["results"]]
                == [(r["id"], r["ok"], r.get("phase"), r.get("candidate")) for r in report["results"]],
                "native web verification changed",
            )
        if not ok:
            result["reasons"].append("browser_sample_failed")
    result["web"] = report
    observed = [r["conventions"] for r in rows if r.get("conventions")]
    result["conventions"] = {}
    for side in "AB":
        data = [o[side]["observations"] for o in observed if o[side]["observations"]]
        rail = [d["supply"] for d in data if d["supply"]]
        port = [
            d["direction"]
            for d in data
            if d["direction"] and d["direction"]["kind"] in scoring.proposal()["conventions"]["support"]
        ]
        result["conventions"][side] = dict(
            rails=len(rail),
            outside=sum(t["extra"] > 0 for t in rail),
            outside_length=sum(t["extra"] for t in rail),
            raw_length=sum(t["raw"] for t in rail),
            identified_io=len(port),
            left_first=sum(t["dx_h"] > 0 for t in port),
        )
    return result


def algo_questions(db, trial):
    for k in trial["cases"]:
        data = db.read(solver.case_key(trial, k))
        t = data["row"]
        if t["status"] == "paired" and not t["same"]:
            yield k, solver.case_evidence(data)


def blocked_families(study):
    paths = {"fit", "history", "project"}
    blocked = {q["family"] for q in compressed(study / "gt.gz") if q["partition"] in paths}
    for _, _, obs in lab_book.samples(study):
        blocked.add(obs[0]["family"])
    for k, item in cohorts(study).items():
        base = rounds.base_of(study, item)
        info = observed.enhanced(base, k)
        record = (
            info["unmatched"]
            if info["winner"] is None
            else info["candidates"][info["winner"]]["finished"]
        )
        blocked.add(record["family"])
    return blocked


def pick_unseen(state, blocked):
    """No observation, vote or score influences which two images of a new family are read."""
    base = state.study / "transfer"
    cfg = state.policy["sample_salt"]
    for k, item in cohorts(state.study, ("reserve49",)).items():
        if "failure" in item:
            continue
        solver.source(state.study, item)
        check(
            digest((base / "pools" / (k + ".zip")).read_bytes()) == item["zip_hash"],
            "unsealed case",
        )
        record = observed.enhanced(base, k)
        choices = {}
        for c in record["candidates"]:
            if "final" in c:
                choices.setdefault(c["svg"], c["final"])
        if len(choices) < 2:
            continue
        order = sorted(choices, key=lambda img: fingerprint([cfg, k, img]))
        a = solver.from_pool(base, k, choices[order[0]])
        if a.observation["family"] in blocked:
            continue
        for img in order[1:]:
            b = solver.from_pool(base, k, choices[img])
            if delivery.displayed(a.image) != delivery.displayed(b.image):
                delivery.check_run(a, b, experiment=True)
                yield k, solver.proof_pair(a, b)
                break


def external(path, blocked):
    """Supplement future confirmation with new, already delivered matched pairs."""
    path = Path(path).resolve(strict=True)
    document = read(path)
    check(
        set(document) == {"cases"}
        and type(document["cases"]) is list
        and 0 < len(document["cases"]) <= 5000,
        "need unlabelled cases",
    )
    ids = set()
    for row in document["cases"]:
        check(set(row) == {"id", "source", "A", "B"}, "do not attach ratings or predictions")
        k = rounds.case_id(row["id"])
        check(k.casefold() not in ids, "duplicate confirmation ID")
        ids.add(k.casefold())
        a, b = (
            solver.extend(
                delivery.audit(path.parent / row["source"], path.parent / row[c], scene=True),
                (path.parent / row["source"]).read_bytes(),
                [f.read_bytes() for f in delivery.locate(path.parent / row[c])],
            )
            for c in "AB"
        )
        delivery.check_run(a, b, experiment=True)
        check(a.observation["family"] not in blocked, "previously exposed confirmation family")
        check(delivery.displayed(a.image) != delivery.displayed(b.image), "no visible change")
        yield k, solver.proof_pair(a, b)


def questions(db, state, trial):
    if trial["axis"] == "algorithm":
        return algo_questions(db, trial)
    if trial["meta"].get("external"):
        # Registered, audited before starting. Replays consume the original bytes only.
        return db.read(trial["id"] + "/external").items()
    blocked = blocked_families(state.study) | state.seen
    if state.init.get("reserve"):
        from . import reserve

        return reserve.unseen(db, state, blocked)
    return pick_unseen(state, blocked)


def priorities(study, cohort, cfg):
    """An opportunity screen on original delivered images. Never used as preference labels."""
    readings = defaultdict(list)
    counter = Counter()
    for k, meta in cohort.items():
        if meta.get("failure"):
            continue
        data = observed.enhanced(rounds.base_of(study, meta), k)
        t = data["winner"]
        item = data["candidates"][t]["finished"] if t is not None else data["unmatched"]
        if "page" in cfg:
            item = rounds.incumbent(study, meta, scene=True).observation
        q = card(item, cfg)
        if q["index"] is None:
            counter.update(q["risks"])
            continue
        for label, value in q["axes"].items():
            if value is not None:
                readings[label].append((value, k))
    return opportunity(readings, counter, cfg, len(cohort))


def opportunity(readings, counter, cfg, n):
    result = []
    for key, entries in readings.items():
        # A rough opportunity cost, never a score for comparing unrelated circuits.
        gap = sum(max(0.0, 80 - v) for v, _ in entries) * cfg["weights"][key] / 100 / n
        result.append(
            dict(
                axis=key,
                metric=METRICS[key],
                count=len(entries),
                examples=[k for _, k in sorted(entries)[:5]],
                priority=round(gap, 3),
            )
        )
    return dict(
        ranked=sorted(result, key=lambda q: (-q["priority"], q["axis"])),
        size=n,
        missing=dict(counter),
        diagnosis_only=True,
    )


def profile_from_cards(cfg, cards):
    """Describe potential; unlike pair selection these are absolute, single-image gaps."""
    readings = defaultdict(list)
    measures = defaultdict(list)
    counter = Counter()
    valid = n = 0
    for k, item in cards:
        n += 1
        if item["index"] is None:
            counter.update(item["risks"])
            continue
        valid += 1
        for label, value in item["axes"].items():
            if value is not None:
                readings[label].append((value, k))
        for name, mass in item.get("effective", {}).items():
            measures[name].append((item["dimensions"][name], k, mass))
    result = opportunity(readings, counter, cfg, n)
    if cfg.get("schema") != scoring.rubric.SCHEMA:
        return result
    terms = []
    for d in scoring.rubric.program(cfg["source"]):
        cases = measures[d.name]
        gap = sum(max(0, 80 - score) * mass for score, _, mass in cases)
        terms.append(dict(name=d.name, group=d.group, axis=d.axis, count=len(cases),
                          priority=round(gap / (100 * n), 5) if n else 0,
                          examples=[k for v, k, _ in sorted(cases) if v < 80][:5]))
    result["usable"] = valid
    result["dimensions"] = sorted(terms, key=lambda r: (-r["priority"], r["name"]))
    for entry in result["ranked"]:
        linked = [t for t in result["dimensions"] if t["axis"] == entry["axis"]]
        entry["priority"] = round(sum(t["priority"] for t in linked), 5)
        if linked and linked[0]["examples"]:
            entry.update(focus_dimension=linked[0]["name"], examples=linked[0]["examples"])
    result["ranked"].sort(key=lambda x: (-x["priority"], x["axis"]))
    return result


def next_profile(db, state, trial):
    """Only an approved engine can replace the original opportunity map."""
    cfg = rule(trial["before"]["judge"]["spec"])
    return profile_from_cards(cfg, (
        (k, db.read(solver.case_key(trial, k))["row"]["B"]) for k in trial["cases"]
    ))

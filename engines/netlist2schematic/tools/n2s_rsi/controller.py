"""One checkpointable experiment at a time. Staged work must be explicitly selected."""

from __future__ import annotations

from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

from n2s_judge.evidence import check, digest, packed
from n2s_judge.release import read
from n2s_judge.verify import verify as original_verify

from . import admission, evidence, gates, model, reading, solver, storage


def preflight():
    policy = read(model.CONFIG)
    head = solver.checkout_id()
    dirty = solver.git("status", "--porcelain", "--untracked-files=normal", "--", model.ENGINE_PATH)
    check(
        not dirty,
        "run from the clean framework worktree; use a separate branch/worktree for prototypes",
    )
    check(
        solver.engine_id(head) == solver.engine_id(policy["baseline"]),
        "the measurement checkout contains a different generator",
    )
    return head


def begin(
    db,
    state,
    axis,
    scope,
    hypothesis,
    *,
    revision=None,
    staged=None,
    proposal=None,
    cases=None,
    pairs=None,
    parent=None,
    target=None,
    focus=None,
    gt_notes=None,
    reader_mode=None,
):
    state.check_lane(axis)
    check(not state.active, "resume or close the current round")
    check(scope in ("full", "pilot"), "use confirm for a sealed experiment")
    from . import versioning

    if staged is not None:
        check(
            axis == "algorithm" and not revision and state.init.get("tracking"),
            "use --commit-staged only for a tracked algorithm lab without --revision",
        )
        versioning.public(model.explain(hypothesis).encode())
    rid = f"R{len(state.runs) + 1:04}"
    meta = {"framework": solver.checkout_id()}
    if parent:
        meta["from_pilot"] = parent
    if focus is not None:
        check(axis == "algorithm" and focus in model.METRICS, "focus describes algorithm work only")
        meta["focus"] = focus
    if state.codex_enabled or reader_mode is not None:
        state.check_mode(dict(meta=meta, reader_mode=reader_mode or model.CODEX))
    if target:
        check(axis == "algorithm" and "visual_admission" in state.policy["algorithm"],
              "a topology target is available only for new algorithm proposals")
        meta["target"] = admission.target_cases(state.study, target)
    blobs = {}
    if axis == "judge" and state.gt_review:
        from . import gt_review

        blobs["gt-notes"] = gt_review.notes(db, state, gt_notes, parent)
    else:
        check(not gt_notes, "--gt-notes requires a registered GT judge study")
    prepared = None
    if axis == "algorithm":
        check(
            (revision or staged is not None) and not (pairs or proposal),
            "algorithm requires --revision or --commit-staged and optional pilot --cases",
        )
        ids, meta["timing"] = evidence.allowed_ids(state, cases, scope)
        meta["custom_cases"] = bool(cases)
        if staged is not None:
            prepared = versioning.Git().staged(staged, state.current["algorithm"]["commit"], rid)
            revision = prepared.commit
        spec = solver.candidate_ref(revision, scope, state.current["algorithm"], rid)
        identity = spec["source"]
    else:
        check(axis == "judge" and proposal and not (revision or cases), "judge requires --proposal")
        check(not pairs or scope == "full", "external confirmation pairs require a full trial")
        ids = []
        from . import judge_lab, rubric

        proposal = judge_lab.load(proposal)
        spec = model.judge_ref(proposal)
        rule = model.rule(proposal)
        if rule.get("schema") == rubric.SCHEMA:
            check(state.policy["judge"].get("protocol") == model.JUDGE_PROTOCOL,
                  "register the source judge protocol first")
            judge_lab.controls(rule)
        check(
            not model.same_policy(rule, model.rule(state.current["judge"]["spec"])),
            "same rule under another name",
        )
        prior = [t["candidate"] for t in state.runs.values() if t["axis"] == "judge"]
        for q in prior:
            check(
                q["version"].casefold() != spec["version"].casefold() or q["id"] == spec["id"],
                "judge version already means something else",
            )
        identity = model.fingerprint({k: v for k, v in rule.items() if k not in ("id", "version")})
        if pairs:
            check(Path(pairs).stat().st_size <= 4 * 1024 * 1024, "oversized registration")
            blocked = evidence.blocked_families(state.study) | state.seen
            # Audit every row, retain only the fixed-size independent sample.
            inputs = reading.select(
                evidence.external(pairs, blocked),
                state.policy["sample_salt"],
                state.policy["limits"]["review_size"],
            )
            meta["external"] = model.fingerprint(inputs)
            blobs["external"] = inputs
    # A pilot may be repeated to inspect noise. Full trials cannot repeatedly sample
    # new confirmation decks for the same proposed change and reference.
    meta["experiment"] = model.fingerprint([state.current, axis, identity])
    if scope == "full":
        for t in state.runs.values():
            if t["scope"] != "full" or t["meta"].get("experiment") != meta["experiment"]:
                continue
            unexposed = t.get("outcome") in {"stopped", "inconclusive"} and "review" not in t
            check(unexposed, "a full trial already tested this change against this reference")
    versioning.preflight(state, hypothesis, spec, axis)
    if prepared:
        prepared.finish(rid)
    return state.start(db, axis, scope, hypothesis, spec, ids, meta, evidence=blobs,
                       reader_mode=reader_mode)


def confirm(db, state, rid, *, reader_mode=None):
    """A fresh, counterbalanced panel on precisely the retained finished pairs."""
    from . import versioning

    state.check_lane("algorithm")
    check(not state.active and state.api_only and rid in admission.waiting(state),
          "expected a pending candidate on the same research baseline")
    parent = state.runs[rid]
    check(solver.checkout_id() == state.framework, "use pinned confirmation framework")
    check(parent["candidate"]["source"] == solver.engine_id(parent["candidate"]["commit"]),
          "changed confirmation engine")
    reading.panel_for(db, parent)
    new_id = f"R{len(state.runs) + 1:04}"
    candidate = dict(parent["candidate"], basis=new_id, native_basis=rid)
    goal = f"复核 {rid} 的原始成品，独立投票，不合并两批票数"
    versioning.preflight(state, goal, candidate, "algorithm")
    return state.start(
        db, "algorithm", "confirm", goal, candidate, parent["cases"],
        admission.confirmation_meta(parent, state.framework), reader_mode=reader_mode,
    )


def expand(db, state, rid, *, pairs=None, reader_mode=None):
    check(rid in state.runs, "unknown pilot")
    r = state.runs[rid]
    check(
        r["scope"] == "pilot" and r.get("outcome") == "pilot" and r["before"] == state.current,
        "expand a closed pilot on the current reference only",
    )
    check(gates.can_expand(r), "no positive pilot evidence for this proposal")
    c = r["candidate"]
    return begin(
        db,
        state,
        r["axis"],
        "full",
        r["goal"],
        revision=c.get("commit"),
        proposal=c.get("spec"),
        pairs=pairs,
        parent=rid,
        reader_mode=reader_mode,
        target=r["meta"].get("target", {}).get("name"),
        focus=r["meta"].get("focus"),
    )


def request_path(home, trial):
    return home / ("pause-" + trial["id"] + ".json")


def request_pause(home, state, reason):
    trial = state.active
    check(trial, "nothing running")
    if state.paused:
        return "paused"
    storage.atomic(
        request_path(home, trial), packed(dict(seal=trial["seal"], reason=model.explain(reason)))
    )
    return "pause_requested"


def suspend(db, state, reason):
    state.write(db, "pause", reason=reason)
    request_path(db.home, state.active).unlink(missing_ok=True)


def pending(db, state):
    p = request_path(db.home, state.active)
    if p.exists():
        intent = read(p)
        check(intent["seal"] == state.active["seal"], "pause from another registration")
        return intent["reason"]
    return None


def resume(db, state):
    check(state.active, "nothing to resume")
    reason = pending(db, state)
    check(state.paused or reason, "not paused; use run")
    if not state.paused:
        suspend(db, state, reason)
    request_path(db.home, state.active).unlink(missing_ok=True)
    state.write(db, "resume")


def step(db, state, stop_at=None, max_cases=None, on_change=lambda: None):
    """Drive transitions until one of pause, masked inputs needed, closed, or no work."""
    r = state.active
    if not r or state.paused:
        return
    starting = len(r["done"])

    def should_pause():
        msg = pending(db, state)
        if not msg:
            flags = storage.resources(db.home, state.policy["limits"])["risks"]
            if flags:
                msg = "resource: " + ",".join(flags)
            elif stop_at is not None and monotonic() >= stop_at:
                msg = "time_slice"
            elif (
                max_cases
                and len(r["done"]) - starting >= max_cases
                and len(r["done"]) < len(r["cases"])
            ):
                msg = "case_slice"
        if msg:
            suspend(db, state, msg)
        return bool(msg)

    if should_pause():
        return
    if r["phase"] == "work":
        artifacts = {}
        if r["axis"] == "judge":
            summary, panels = evidence.retrospective(state, db, r)
            artifacts["panels"] = panels
        elif r["scope"] == "confirm":
            summary = evidence.summary(db, state, r, execute=True)
        else:
            items = model.cohorts(state.study)
            custom = r["cases"] if r["meta"]["custom_cases"] else None
            order, timing = evidence.allowed_ids(state, custom, r["scope"])
            check(order == r["cases"] and r["meta"]["timing"] == timing, "trial populations changed")
            with ExitStack() as resources:
                sha = r["candidate"]["commit"]
                check(r["candidate"]["source"] == solver.engine_id(sha), "proposed engine drift")
                candidate = resources.enter_context(solver.checkout(sha, db.home))
                previous = None
                for k in r["cases"][len(r["done"]) :]:
                    if should_pause():
                        return
                    if k in timing and previous is None:
                        prev = r["before"]["algorithm"]["commit"]
                        previous = resources.enter_context(solver.checkout(prev, db.home))
                    job = solver.generate(
                        db, state, items[k], candidate, previous if k in timing else None
                    )
                    state.write(db, "case", key=k, evidence={"cases/" + k: job})
                    on_change()
            if should_pause():
                return
            summary = evidence.summary(db, state, r, execute=True)
        state.write(db, "screen", summary=summary, evidence=artifacts)
        on_change()
    if r["phase"] == "screened":
        if should_pause():
            return
        eligible = r["scope"] in {"full", "confirm"} and not r["screen"]["reasons"]
        if eligible or r["axis"] == "algorithm" and r["scope"] == "pilot":
            reading.prepare(db, state)
    if r["phase"] == "reading":
        if len(r["raters"]) < 3:
            if not state.api_only:
                reading.expose(db, r)
            return
        if should_pause():
            return
        outcome, labels = reading.resolve(db, r, state.policy)
        state.write(db, "votes", summary=outcome, evidence={"labels": labels})
        on_change()
    check(r["phase"] in ("decision", "screened"), "unexpected phase")
    verdict, reasons = gates.final_decision(r)
    if verdict == "promoted":
        # No bypass flag. Verify the admitted candidate again, including its native files.
        verify_all(db, state, deep=True, only=r["id"])
        state.compatible()
        if should_pause():
            return
    blobs = {}
    if verdict == "promoted" and r["axis"] == "algorithm":
        blobs["diagnosis"] = evidence.next_profile(db, state, r)
    if (verdict == "promoted" and r["axis"] == "judge"
            and r["policy"]["judge"].get("protocol") == model.JUDGE_PROTOCOL):
        from . import judge_lab

        blobs["diagnosis"] = judge_lab.reassess(db, state, r["candidate"])
    state.write(db, "close", outcome=verdict, reasons=reasons, evidence=blobs)


def verify_native(db, state, r):
    items = model.cohorts(state.study)
    cfg = model.rule(r["before"]["judge"]["spec"])
    count = 0
    for key in r["done"]:
        stored = db.read(solver.case_key(r, key))
        if stored["row"]["status"] != "paired":
            continue
        with TemporaryDirectory(dir=db.home) as folder:
            path = Path(folder) / (key + ".cir")
            path.write_bytes(solver.source(state.study, items[key]))
            a = solver.baseline(db, state.study, r["before"]["algorithm"], items[key], path)
            b = solver.recheck(path, stored["native"])
            check(
                packed(stored["row"]) == packed(solver.pair(key, a, b, cfg, policy=r["policy"])),
                "native replay differs on " + key,
            )
            if not stored["row"]["same"]:
                check(
                    packed(solver.case_evidence(stored)) == packed(solver.proof_pair(
                        a, b, legacy="protocol" not in r["policy"]["judge"])),
                    "review differs from actual output on " + key,
                )
            count += 1
    return count


def verify_all(db, state, *, deep=False, only=None):
    """Read-only replay of screens, predictions, labels and promotion conditions."""
    proof = db.audit()
    from . import calibration
    from . import continuation

    calibration.verify(db, state)
    seed = continuation.verify(db, state, deep=deep and not only)
    from . import reserve

    supplement = reserve.verify(db.home, state, deep=bool(deep and not only))
    check(original_verify(state.study)["verified"], "original study changed")
    if state.gt_review:
        from . import gt_review

        gt_review.audit(db, state)
    verified = 0
    replays = 0
    check(
        state.init["framework"] == solver.revision(state.init["framework"]),
        "missing framework revision",
    )
    for r in state.runs.values():
        if only and only != r["id"]:
            continue
        if r["axis"] == "algorithm":
            check(
                solver.engine_id(r["candidate"]["commit"]) == r["candidate"]["source"],
                "candidate changed",
            )
            if deep and (only or r["scope"] != "confirm"):
                verified += verify_native(db, state, r)
        else:
            check(model.judge_ref(r["candidate"]["spec"]) == r["candidate"], "judge changed")
            if r["meta"].get("external"):
                check(
                    r["meta"]["external"] == model.fingerprint(db.read(r["id"] + "/external")),
                    "independent inputs changed",
                )
        if "screen" in r:
            if r["axis"] == "judge":
                screen, panels = evidence.retrospective(state, db, r)
                check(
                    packed(panels) == packed(db.read(r["id"] + "/panels")),
                    "retrospective records changed",
                )
            else:
                screen = evidence.summary(db, state, r, deep=deep)
            check(packed(screen) == packed(r["screen"]), "screen changed: " + r["id"])
            replays += 1
        if "review" in r:
            from . import readers

            deck = reading.panel_for(db, r)
            if r["scope"] == "confirm":
                first = reading.panel_for(db, state.runs[r["meta"]["confirm"]])
                check(packed(deck["questions"]) == packed(first["questions"]),
                      "confirmation did not replay the same questions")
            readers.verify(db, r, deck, api_only=state.api_only)
            check(sorted(q["inputs"][0]["family"] for q in deck["questions"].values())
                  == r["families"], "blind panel family registration changed")
            for k, q in deck["questions"].items():
                if r["axis"] == "algorithm":
                    item = solver.case_evidence(db.read(solver.case_key(r, k)))
                    check(all(item[t] == q[t] for t in item), "wrong review case: " + k)
                check(
                    reading.predict(k, q, evidence.rules(r), policy=r["policy"]) == q["prediction"],
                    "ballot prediction changed",
                )
                check(
                    [digest(solver.decoded(t)) for t in q["pictures"]] == q["images"],
                    "changed picture",
                )
        if "votes" in r:
            verdict, labels = reading.resolve(db, r, r["policy"])
            check(
                packed(verdict) == packed(r["votes"])
                and packed(labels) == packed(db.read(r["id"] + "/labels")),
                "votes changed",
            )
    for rid in state.owner_decisions:
        check(packed(db.read(rid + "/diagnosis")) == packed(evidence.next_profile(db, state, state.runs[rid])),
              "owner-selected baseline diagnosis changed")
    return dict(**proof, verified=True, screens_replayed=replays, native_rechecked=verified,
                seed=seed, reserve=supplement)

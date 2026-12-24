"""A user-authorized release can become the research baseline without rewriting a verdict."""

from n2s_judge.evidence import check

from . import calibration, controller, evidence, model, protocol, solver, versioning
from .version_git import Git, valid


def validate(state, data, tip):
    """Replay the selection as a separate decision. A failed safety gate is never eligible."""
    check(state.api_only and not state.active and not state.paused
          and not state.due() and not calibration.due(state), "finish pending work first")
    check(data["from_tip"] == tip and data["contract"] == model.fingerprint(state.env)
          and data["framework_before"] == state.framework and valid(data["framework"])
          and valid(data["release"]) and valid(data["algorithm"])
          and state.policy["version"] == "dual-3.1"
          and ((data["framework"], data["tool"]) == protocol.DUAL31_OWNER
               or data["tool"] == model.source_id()), "decision contract changed")
    rid, review = data["round"], data["review"]
    check(rid in state.runs and review in state.runs and rid not in state.owner_decisions
          and review == next(reversed(state.runs)), "expected the latest unused confirmation")
    source, repeat = state.runs[rid], state.runs[review]
    check(source["scope"] == "full" and repeat["scope"] == "confirm"
          and repeat["meta"]["confirm"] == rid and repeat["meta"]["parent_seal"] == source["seal"]
          and repeat["candidate"] == dict(source["candidate"], basis=review, native_basis=rid)
          and source["candidate"]["commit"] == data["algorithm"]
          and source["candidate"]["basis"] == rid
          and source["cases"] == repeat["cases"], "different algorithm, cases or review")
    limits = state.policy["algorithm"]
    for t in (source, repeat):
        screen = t["screen"]
        check(t["axis"] == "algorithm" and t["phase"] == "closed"
              and t["before"] == state.current == t["after"]
              and t["outcome"] in ("inconclusive", "candidate") and t["reader_kind"] == "AI"
              and t["done"] == t["cases"] and screen["paired"] == len(t["cases"])
              and not screen["reasons"] and not screen["errors"] and not screen.get("warnings")
              and t["reasons"] and set(t["reasons"]) <= {"reversal_control." + x for x in "ABC"}
              and t["votes"]["reasons"] == t["reasons"], "only isolated flip-control issues qualify")
        vote = t["votes"]
        check(vote["clear"] >= limits["min_decided_visual"] and vote["interval"][0] > .5
              and vote["counts"].get("A", 0) <= limits["max_visual_loss_fraction"] * vote["clear"],
              "both panels must independently support the same algorithm")
    return source


def check_release(state, data):
    """Verify every changed algorithm file against the exact product commit on origin/main."""
    git = Git()
    key = (state.current["algorithm"]["commit"], data["algorithm"])
    paths = [p.decode("utf8") for p, _, _ in git.revisions([key])[key]]
    check(paths and solver.revision(data["release"]) == data["release"], "missing release")
    solver.git("merge-base", "--is-ancestor", data["release"], "refs/remotes/origin/main")
    solver.git("diff", "--exit-code", "--quiet", data["algorithm"], data["release"], "--", *paths)
    changed = solver.git("diff", "--name-only", data["release"] + "^", data["release"]).decode().splitlines()
    check(set(paths) <= set(changed), "release does not contain the reviewed changes")


def transition(db, state, framework, options):
    check(options.owner_approved, "owner decision required")
    data = dict(
        round=options.round, review=options.review, algorithm=options.algorithm, release=options.release,
        from_tip=options.from_tip, contract=model.fingerprint(state.env), framework_before=state.framework,
        framework=framework, tool=model.source_id(),
    )
    trial = validate(state, data, db.tip)
    check((state.framework, state.env["tool"]) in (protocol.DUAL31, (framework, data["tool"]))
          and model.environment(state.study) == {**state.env, "tool": data["tool"]}
          and state.current["judge"] == model.judge_ref(state.current["judge"]["spec"]),
          "framework, study or judge drift")
    tracking = state.init.get("tracking")
    status = versioning.status(db, state)
    check(tracking and str(db.home.resolve()) == state.init["api_home"] == tracking["home"]
          and not status["pending"] and not status["error"], "use the synced original lab")
    Git().revisions([(state.framework, framework)], framework=True)
    check_release(state, data)
    check(set(model.cohorts(state.study)) == set(trial["cases"]), "incomplete cohort")
    path = options.backup.resolve()
    check(not path.exists() and not path.is_relative_to(db.home) and not path.is_relative_to(model.ROOT),
          "use a new backup outside the lab and code")
    controller.verify_all(db, state)
    check(controller.verify_native(db, state, trial) == len(trial["cases"]), "native replay incomplete")
    notes = evidence.next_profile(db, state, trial)
    receipt = db.backup(path)
    check(receipt["tip"] == data["from_tip"], "journal changed before adoption")
    db.record("adopt", data, {trial["id"] + "/diagnosis": notes})
    state.apply(db.events[-1])
    return receipt

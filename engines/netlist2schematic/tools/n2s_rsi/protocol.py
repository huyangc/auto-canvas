"""One journalled protocol change. Preserve all prior ballots, clocks and research pointers."""

from __future__ import annotations

from n2s_judge.evidence import check
from n2s_judge.release import read

from . import model, versioning
from .version_git import Git, valid


# Only the audited dual-3.0 implementation can cross this boundary. The
# original environment must still be complete, including observer and Python.
PREVIOUS_TOOL = "5f3d7ac013fa359b76ecf431745ac8970e34cdbba177eb4ea2345069eecc7749"
PREVIOUS_POLICY = "59b222bb6d96eb098eacbd499a06f240072ebc0552c9b47de028f2a942a4a656"


# Historical protocol events must still match the controller that registered them.
DUAL31 = (
    "b26232aec3d876e032707af7e5fb7198a19ddc66",
    "11eb173dafb9003e5c594dfe7f5675a25e3930b35f1c59a8729d2de2f930f399",
)


def check_transition(state, data, previous):
    check(not state.active and not state.paused and not state.due()
          and state.completed % state.policy["visual"]["calibration_interval"] == 0,
          "wait for a closed review cycle")
    check(
        data["from_tip"] == previous and data["contract"] == model.fingerprint(state.env)
        and state.env["tool"] == PREVIOUS_TOOL and model.fingerprint(state.policy) == PREVIOUS_POLICY,
        "different predecessor or prior contract",
    )
    new = data["policy"]
    check("visual_admission" in new["algorithm"], "missing admission policy")
    old = {**new, "version": "dual-3.0", "algorithm": dict(new["algorithm"])}
    old["algorithm"].pop("visual_admission")
    check(
        new == read(model.CONFIG) and new["version"] == "dual-3.1" and old == state.policy
        and valid(data["framework"]) and data["framework"] != state.framework
        and ((data["framework"], data["tool"]) == DUAL31 or data["tool"] == model.source_id()),
        "not a pinned admission-only change",
    )


def transition(db, state, framework, tip, backup):
    """Reproduce the previous verdicts before appending anything. No API or new experiments."""
    from . import controller

    check(db.tip == tip, "journal changed since the requested transition")
    data = dict(
        from_tip=tip, contract=model.fingerprint(state.env), framework=framework,
        tool=model.source_id(), policy=read(model.CONFIG),
    )
    check_transition(state, data, db.tip)
    check(model.environment(state.study) == {**state.env, "policy": data["policy"], "tool": data["tool"]},
          "study, registration, runtime or observer drift")
    check(state.current["judge"] == model.judge_ref(state.current["judge"]["spec"]), "judge drift")
    if state.api_only:
        check(str(db.home.resolve()) == state.init["api_home"], "cannot migrate a copied API lab")
    if state.init.get("tracking"):
        status = versioning.status(db, state)
        check(not status["pending"] and not status["error"], "sync the previous history first")
        check(str(db.home.resolve()) == state.init["tracking"]["home"], "use the original lab")
    Git().revisions([(state.framework, framework)], framework=True)
    controller.verify_all(db, state)
    path = backup.resolve()
    check(not path.is_relative_to(db.home) and not path.is_relative_to(model.ROOT),
          "backup must be outside the lab and code")
    receipt = db.backup(path)
    check(receipt["tip"] == tip, "backup is from a different journal")
    db.record("protocol", data)
    state.apply(db.events[-1])
    return receipt

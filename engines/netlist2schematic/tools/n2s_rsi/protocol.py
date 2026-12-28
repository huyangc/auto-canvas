"""Journalled admission changes. Preserve all prior ballots, clocks and research pointers."""

from __future__ import annotations

from n2s_judge.evidence import check
from n2s_judge.release import read

from . import model, versioning, vision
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


DUAL31_OWNER = (
    "e048c4f31ef81c9998474b43875f53d191f1109d",
    "28c66f3921688078651ea5d951fa7347d11d167770d4e9616875955e6bfeb1e9",
)
POLICY31 = "9d505fd0a5364bb7c94d20f69559fe99df25da5fde9453e80487e1697395fa6f"


DUAL32 = (
    "310cf7d0eba003d3dcfcb5f9f4438dc6b41b9b88",
    "693ec2c865e179a3650329bfa1b84baa651212b415604278cd0b1c470d342a32",
)
POLICY32 = "90d6af1ade3a2bc0867c90254e6ff5a4260a137d8c4754a9c7b05309543ea7a3"

XHIGH = (
    "562e325f8f7a089e45bbae681faca617b39766fe",
    "8173d603a0a562f2f66c962a8058e615ee69e1037ef82ff1496f3fbecb3263a1",
)
POLICY_XHIGH = "17f5026665f799b75a3f89269e51f149c5716da76aa20b441682fc2a4d4470ce"
RETRY = (
    "f72fd668609aa7ab6065041689ac05fef7fabbe7",
    "96a67ea93140b1aae2651c4e8f082d51487d227844336b500526261dd5ebb566",
)
GT = (
    "b29de20ee6e453026438025cee2ddffe323724ea",
    "8821f3eedfd58d29929c245212907ccfaa0d47a3844ea9c9c74380aa2d58d3f0",
)
CODEX = (
    "7ac1e9054a8dff6a8e813b2fc3c8c028d9a3d36c",
    "d14f3db4856b8f596f874c78ee458d02cae54209989f776f6e0d9e74f9abd19c",
)


def check_transition(state, data, previous):
    new = data["policy"]
    check(
        data["from_tip"] == previous and data["contract"] == model.fingerprint(state.env)
        and valid(data["framework"]) and data["framework"] != state.framework,
        "different predecessor or prior contract",
    )
    prior = (state.framework, state.env["tool"])
    if "judge_protocol" in data:
        from . import calibration

        check(prior == CODEX and state.gt_review == model.GT_REVIEW and state.codex_enabled
              and not state.active and not state.paused and not state.gt_plan and not state.due()
              and not calibration.due(state) and "transport" not in data and "gt_review" not in data
              and model.fingerprint(state.policy) == POLICY_XHIGH
              and data["judge_protocol"] == model.JUDGE_PROTOCOL
              and new == model.source_policy() and data["tool"] == model.source_id(),
              "invalid paired judge registration")
        return
    if data.get("transport") == model.CODEX_TRANSPORT:
        from . import calibration

        # Reader transport only. Never alter the six-round or judge clocks, or an open study.
        check(prior == GT and state.gt_review == model.GT_REVIEW and state.api_only
              and state.retry_enabled and not state.codex_enabled
              and not state.active and not state.paused and not state.due() and not state.gt_plan
              and not calibration.due(state) and "gt_review" not in data
              and model.fingerprint(new) == POLICY_XHIGH and new == state.policy == read(model.CONFIG)
              and ((data["framework"], data["tool"]) == CODEX or data["tool"] == model.source_id()),
              "invalid Codex reader transition")
        return
    if "transport" in data:
        # Only dispatch changes here. A suspended panel retains its original policy,
        # registration, order, image digests and every prior receipt.
        trial = state.active
        check(prior == XHIGH and state.api_only and not state.retry_enabled
              and data["transport"] == model.RETRY_TRANSPORT
              and model.fingerprint(new) == POLICY_XHIGH and new == state.policy == read(model.CONFIG)
              and "gt_review" not in data
              and ((data["framework"], data["tool"]) == RETRY or data["tool"] == model.source_id()),
              "invalid transport registration")
        check(not trial or (state.paused and trial["phase"] == "reading"
                            and trial["policy"] == new), "pause the blind panel first")
        return
    check(not state.active and not state.paused and not state.due()
          and state.completed % state.policy["visual"]["calibration_interval"] == 0,
          "wait for a closed review cycle")
    if "gt_review" in data:
        from . import calibration

        check(prior == RETRY and state.retry_enabled and not state.gt_review
              and data["gt_review"] == model.GT_REVIEW and not calibration.due(state)
              and model.fingerprint(new) == POLICY_XHIGH and new == state.policy == read(model.CONFIG)
              and ((data["framework"], data["tool"]) == GT or data["tool"] == model.source_id()),
              "invalid GT review registration")
        return
    if new["version"] == "dual-3.1":
        # Only replay the already sealed transition. Never upgrade to a legacy tool.
        check(state.env["tool"] == PREVIOUS_TOOL and model.fingerprint(state.policy) == PREVIOUS_POLICY
              and model.fingerprint(new) == POLICY31 and (data["framework"], data["tool"]) == DUAL31,
              "not the original dual-3.1 change")
        return
    from . import calibration

    check(not calibration.due(state), "incomplete calibration")
    if model.fingerprint(state.policy) == POLICY31:
        check(prior in (DUAL31, DUAL31_OWNER) and model.fingerprint(new) == POLICY32
              and (data["framework"], data["tool"]) == DUAL32, "not the original dual-3.2 change")
        return

    check(prior == DUAL32 and model.fingerprint(state.policy) == POLICY32, "different predecessor")
    visual = dict(state.policy["visual"], reasoning_effort="xhigh")
    check(new == dict(state.policy, visual=visual) and model.fingerprint(new) == POLICY_XHIGH
          and vision.profile(new) == vision.profile() and (data["framework"], data["tool"]) == XHIGH,
          "only the registered XHigh reader change is allowed")


def transition(db, state, framework, tip, backup, seed_history=None, *,
               retry_api=False, gt_review=False, codex=False, judge_source=False):
    """Reproduce the previous verdicts before appending anything. No API or new experiments."""
    from . import controller, runtime

    check(db.tip == tip, "journal changed since the requested transition")
    data = dict(
        from_tip=tip, contract=model.fingerprint(state.env), framework=framework,
        tool=model.source_id(), policy=read(model.CONFIG),
    )
    if judge_source:
        check(not (retry_api or gt_review or codex) and seed_history is None,
              "judge registration cannot import evidence or change readers")
        data.update(judge_protocol=model.JUDGE_PROTOCOL, policy=model.source_policy())
    if retry_api:
        check(seed_history is None, "transport registration cannot import evidence")
        data["transport"] = model.RETRY_TRANSPORT
    if gt_review:
        check(not retry_api and seed_history is None, "GT review cannot change transport or evidence")
        data["gt_review"] = model.GT_REVIEW
    if codex:
        check(not retry_api and not gt_review and seed_history is None,
              "Codex registration cannot import evidence or change other policies")
        data["transport"] = model.CODEX_TRANSPORT
    check_transition(state, data, db.tip)
    if gt_review:
        from . import gt_index

        gt_index.load()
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
    timings = runtime.import_seed_times(db, state, seed_history)
    path = backup.resolve()
    check(not path.is_relative_to(db.home) and not path.is_relative_to(model.ROOT),
          "backup must be outside the lab and code")
    receipt = db.backup(path)
    check(receipt["tip"] == tip, "backup is from a different journal")
    db.record("protocol", data, files=timings)
    state.apply(db.events[-1])
    return receipt

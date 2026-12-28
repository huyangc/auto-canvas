"""The only writable pointers are in the lab. Every round freezes both of them."""

from __future__ import annotations

from collections import Counter
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from n2s_judge import lab_book, rounds
from .vision import READERS, profile as reader_profile
from n2s_judge.evidence import check, digest, packed
from n2s_judge.release import activate, challenger, champion, checkup, hashes, read
from n2s_judge.verify import PACKAGE, verify

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parents[1]
ROOT = ENGINE.parents[1]
ENGINE_PATH = "engines/netlist2schematic"
CONFIG = HERE / "policy.json"
RETRY_TRANSPORT = "retry-v1"
GT_REVIEW = "gt-v1"
CODEX_TRANSPORT = "codex-v1"
JUDGE_PROTOCOL = "paired-4.0"
CODEX = "codex-subagent"
PRIMARY = ("pin352", "pin250")
METRICS = {
    "block": "结构完整性",
    "axis": "支路对齐",
    "order": "支路顺序",
    "access": "附件组织",
    "trace": "导线追踪",
    "label": "标注清晰度",
    "organization": "整体组织",
}


def fingerprint(obj):
    return digest(packed(obj))


def source_id():
    """Freeze implementations as well as the visible policy constants."""
    paths = []
    for sub in (HERE, HERE.parent / "n2s_judge"):
        for p in sorted(sub.rglob("*")):
            if p.suffix not in {".py", ".json", ".html", ".cjs", ".txt"}:
                continue
            if any(x in ("tests", "skill", "__pycache__") for x in p.relative_to(sub).parts):
                continue
            paths.append([p.relative_to(HERE.parent).as_posix(), digest(p.read_bytes())])
    return fingerprint(paths)


def rule(spec):
    if spec == "r33":
        from .scoring import proposal

        return proposal()
    if spec == "r31":
        return champion()
    if isinstance(spec, str):
        check(spec in ("r30", "r32"), "use a versioned JSON proposal")
        return challenger(spec)
    check(type(spec) is dict and 0 < len(packed(spec)) < 32768, "invalid rule proposal")
    if spec.get("base") == "readability-source-v1":
        from .rubric import resolve

        return resolve(spec)
    if spec.get("base") == "r33":
        from .scoring import proposal

        return proposal(spec)
    check(
        not str(spec.get("version", "")).casefold().startswith(("ports-", "r3.3", "r4.")),
        "reserved power/ports version",
    )
    with TemporaryDirectory(prefix="n2s-rsi-rule-") as t:
        p = Path(t) / "rule.json"
        p.write_bytes(packed(spec))
        return challenger(p)


def judge_ref(spec):
    cfg = rule(spec)
    return dict(version=cfg["version"], id=cfg["id"], spec=spec)


def same_policy(a, b):
    skip = {"version", "id"}
    return {k: v for k, v in a.items() if k not in skip} == {
        k: v for k, v in b.items() if k not in skip
    }


def explain(text):
    text = " ".join(text.split())
    check(4 <= len(text) <= 640, "give a single, testable reason or hypothesis (4–640 characters)")
    return text


def cohorts(study, groups=PRIMARY):
    files = read(PACKAGE)["files"]
    hashes(study, {f"lab/{k}.json": files[f"lab/{k}.json"] for k in groups})
    tasks = {}
    for k in groups:
        _, pin = rounds.opening(study / "lab" / (k + ".json"))
        check(not tasks.keys() & pin["cases"].keys(), "overlapping registrations")
        tasks.update(pin["cases"])
    return tasks


def source_policy():
    """Version the judge protocol independently of the dual-3.2 algorithm rules."""
    config = read(CONFIG)
    j = config["judge"]
    j.pop("min_decision_agreement")
    j.update(protocol=JUDGE_PROTOCOL, min_paired_gain=2, common_lower_bound=0.5)
    return config


def environment(study):
    activate(study)
    fixed = checkup(study)
    config = source_policy()
    check(
        fixed["id"] == config["observer"] and fixed["reference_solver"] == config["baseline"],
        "changed evaluator or baseline",
    )
    return dict(
        policy=config,
        tool=source_id(),
        python=list(sys.version_info[:3]),
        evidence=lab_book.verify(study)["files"]["lab/matched.jsonl.gz"],
        registration=fingerprint(cohorts(study)),
        measurements=fixed,
    )


def initialize(
    db, study, framework, *, tracking=None, api_only=False, previous=None, tip=None,
    reserve_folder=None, reserve_sha=None, gt_review=False, codex=False,
):
    from .evidence import priorities

    check(not db.events, "lab exists")
    check(not (api_only and codex), "choose a single default reader")
    study = study.resolve(strict=True)
    env = environment(study)
    checkup_result = verify(study)
    check(checkup_result["verified"], "R3.1 study did not pass verification")
    initial = dict(
        algorithm=dict(commit=env["policy"]["baseline"], basis="study"), judge=judge_ref("r31")
    )
    data = dict(
        study=str(study),
        env=env,
        initial=initial,
        framework=framework,
        tracking=tracking,
        api_home=str(db.home.resolve()) if api_only or codex else None,
    )
    if api_only:
        data["transport"] = RETRY_TRANSPORT
    if codex:
        data["transport"] = CODEX_TRANSPORT
    if gt_review:
        from . import gt_index

        gt_index.load()
        data["gt_review"] = GT_REVIEW
    check(bool(previous) == bool(tip), "use --from-lab and --from-tip together")
    check(bool(reserve_folder) == bool(reserve_sha), "use --reserve and --reserve-sha together")
    if reserve_folder:
        from . import reserve

        data["reserve"] = reserve.register(
            db.home, study, env["policy"], reserve_folder.resolve(strict=True), reserve_sha
        )
    if previous:
        from . import continuation

        continuation.initialize(db, data, previous, tip, checkup_result)
        return
    notes = priorities(study, cohorts(study), rule("r31"))
    db.record(
        "init",
        data,
        {"original-check": checkup_result, "diagnosis": notes},
    )


class State:
    """Rebuild all state from the ordered journal; no editable progress file is trusted."""

    def __init__(self, db):
        check(db.events and db.events[0]["op"] == "init", "initialize first")
        init = db.events[0]["data"]
        self.init = init
        self.framework = init.get("framework")
        # api_home/api_only are legacy ledger names for an enrolled, non-manual panel.
        self.api_only = bool(init.get("api_home"))
        self.codex_enabled = init.get("transport") == CODEX_TRANSPORT
        check(not self.codex_enabled or self.api_only, "unregistered Codex lab")
        self.retry_enabled = self.api_only and init.get("transport") in (RETRY_TRANSPORT, CODEX_TRANSPORT)
        self.codex_threads = {}
        self.codex_tickets = set()
        self.gt_review = init.get("gt_review")
        self.gt_plan = None
        self.api_ids = set()
        self.study = Path(init["study"])
        self.env = init["env"]
        self.policy = self.env["policy"]
        self.current = init["initial"]
        self.runs = {}
        self.stack = []
        self.owner_decisions = {}
        origin = init.get("continuation", {})
        self.seen = set(origin.get("seen", ()))
        self.spent = set(origin.get("spent", ()))
        self.human = {}
        self.human_at = {}
        self.rounds_since = 0
        self.errors_since = 0
        self.completed = 0
        self.reviewed_at = 0
        self.active = None
        self.paused = False
        self.tip = db.tip
        for e in db.events[1:]:
            self.apply(e)

    def compatible(self):
        check(
            self.env == environment(self.study),
            "measurement, runtime or policy changed; use the pinned checkout",
        )
        check(self.current["judge"] == judge_ref(self.current["judge"]["spec"]), "judge drift")
        if self.framework != self.init.get("framework"):
            from . import solver

            check(self.framework == solver.checkout_id(), "use the registered protocol checkout")

    def apply(self, e):
        d = e["data"]
        op = e["op"]
        from . import calibration

        if op == "gt_reference":
            from . import gt_review

            gt_review.check_plan(self, d, e["prev"])
            self.gt_plan = d
            return
        if op == "adopt":
            from . import adoption

            trial = adoption.validate(self, d, e["prev"])
            self.env = {**self.env, "tool": d["tool"]}
            self.framework = d["framework"]
            self.current = {**self.current, "algorithm": trial["candidate"]}
            self.owner_decisions[trial["id"]] = {"review": d["review"], "release": d["release"]}
            self.stack.append(trial["id"])
            return

        if op == "protocol":
            from . import protocol

            protocol.check_transition(self, d, e["prev"])
            if d.get("transport") == RETRY_TRANSPORT:
                self.retry_enabled = True
            if d.get("transport") == CODEX_TRANSPORT:
                self.codex_enabled = True
            if "gt_review" in d:
                self.gt_review = d["gt_review"]
            self.env = {**self.env, "tool": d["tool"], "policy": d["policy"]}
            self.policy = self.env["policy"]
            self.framework = d["framework"]
            return

        if op == "calibrate":
            check(
                not self.active
                and calibration.due(self)
                and d["number"] == len(self.human) + 1
                and d["after"] == calibration.history(self)[-1]["id"],
                "unexpected human answer",
            )
            self.human[d["after"]] = d
            self.human_at[d["after"]] = next(reversed(self.runs))
            self.errors_since += len(d["disagree"])
            return
        if op == "rollback":
            check(not self.active and self.stack and self.stack[-1] == d["round"], "rollback order")
            self.current = self.runs[self.stack.pop()]["before"]
            self.gt_plan = None
            return
        if op == "start":
            self.check_lane(d["axis"])
            self.check_mode(d)
            check(
                d["seal"] == fingerprint({k: v for k, v in d.items() if k != "seal"})
                and d["contract"] == fingerprint(self.env),
                "invalid registration",
            )
            check(
                not self.active and d["before"] == self.current and d["id"] not in self.runs,
                "overlapping experiments",
            )
            check(d["axis"] in ("algorithm", "judge"), "unknown lane")
            from . import admission

            admission.check_registration(self, d)
            # Bind the side study via the journal, outside the registration seal.
            # The seal seeds the three blind permutations and must not depend on GT.
            reference = None
            note = e.get("artifacts", {}).get(d["id"] + "/gt-notes")
            check("gt_review" not in d["meta"], "reserved GT evidence field")
            if self.gt_review and d["axis"] == "judge":
                from . import gt_review

                check(self.gt_plan and note, "missing judge GT evidence")
                reference = gt_review.receipt(self.gt_plan, note)
            else:
                check(note is None, "unexpected GT evidence")
                self.gt_plan = None
            complete = list(d["cases"]) if d["scope"] == "confirm" else []
            self.active = dict(
                **d, started=e["at"], done=complete, phase="work", raters=[], notes=[],
                protocol=self.policy["version"], policy=self.policy,
                admission=self.policy["algorithm"].get("visual_admission"),
            )
            if reference:
                self.active["gt_review"] = reference
            self.runs[d["id"]] = self.active
            return
        r = self.active
        check(r and d["round"] == r["id"], "event attached to the wrong round")
        check(not self.paused or op in ("resume", "close"), "resume the round before continuing")
        if op == "pause":
            check(not self.paused, "already paused")
            self.paused = True
            r["last_pause"] = d["reason"]
        elif op == "resume":
            check(self.paused, "not paused")
            self.paused = False
        elif op == "case":
            check(
                not self.paused and r["phase"] == "work" and r["axis"] == "algorithm",
                "unexpected case",
            )
            check(d["key"] == r["cases"][len(r["done"])], "case order drift")
            r["done"].append(d["key"])
        elif op == "screen":
            check(r["phase"] == "work", "duplicate screening")
            check(r["done"] == r["cases"], "screen before all cases have receipts")
            r.update(phase="screened", screen=d["summary"])
        elif op == "review":
            check(r["phase"] == "screened", "unregistered ballot")
            from . import admission

            if admission.formal(r):
                check(not r["screen"]["reasons"], "ineligible algorithm")
                if r["scope"] == "confirm":
                    parent = self.runs[r["meta"]["confirm"]]
                    check(sorted(d["families"]) == parent["families"], "replaced review families")
            check(
                r["axis"] != "judge" or (r["scope"] == "full" and not r["screen"]["reasons"]),
                "do not spend confirmation evidence on an ineligible judge",
            )
            r.update(phase="reading", review=d["receipt"], families=sorted(d["families"]))
            if r["axis"] == "judge":
                if self.init.get("reserve") and not r["meta"].get("external"):
                    check(set(d["families"]) <= set(self.init["reserve"]["families"]),
                          "unregistered confirmation family")
                check(
                    not self.seen.intersection(d["families"])
                    and len(set(d["families"])) == len(d["families"]),
                    "reused confirmation family",
                )
                self.spent.update(d["families"])
            self.seen.update(d["families"])
        elif op in ("codex_issue", "codex_received", "codex_retire"):
            from . import codex_readers

            check(self.codex_enabled, "unregistered Codex event")
            codex_readers.apply(self, r, op, d)
        elif op in ("api_start", "api_received", "api_declined"):
            check(r.get("reader_mode", "api") == "api" and not r.get("codex"), "not an API panel")
            check(r["phase"] == "reading" and (r.get("api") or not r["raters"]), "invalid read stage")
            key = d["number"]
            check(key[0] in READERS and key[1:].isdigit(), "bad form number")
            jobs = r.setdefault("api", {})
            if op == "api_start":
                check(
                    key not in jobs
                    or jobs[key]["state"] == "declined"
                    or (jobs[key]["state"] == "pending" and d.get("retry")),
                    "check unconfirmed requests before retry",
                )
                if key in jobs:
                    check(
                        all(d.get(f) == jobs[key][f] for f in ("pixels", "prompt", *reader_profile())),
                        "retry changed the blind request",
                    )
                check(
                    all(d.get(k) == v for k, v in reader_profile(r["policy"]).items()),
                    "reader profile differs from round policy",
                )
                jobs[key] = dict(
                    state="pending",
                    attempt=jobs.get(key, {}).get("attempt", 0) + 1,
                    declined=jobs.get(key, {}).get("declined", 0),
                    pixels=d["pixels"],
                    **{f: d[f] for f in reader_profile()},
                    prompt=d["prompt"],
                )
            else:
                check(key in jobs and jobs[key]["state"] == "pending", "no pending request")
                if op == "api_declined":
                    jobs[key].update(state="declined", error=d["error"])
                    jobs[key]["declined"] += 1
                    return
                response = d["meta"]["response"]
                check(response not in self.api_ids, "duplicate API receipt")
                self.api_ids.add(response)
                jobs[key].update(state="received", meta=d["meta"])
        elif op == "reader":
            check(r["phase"] == "reading" and d["form"] not in r["raters"], "invalid ballot")
            if self.api_only:
                total = r["review"]["size"] + r["review"]["controls"]
                channel = r.get("reader_mode", "api")
                if channel == CODEX:
                    from . import codex_readers

                    check(not r.get("codex_wave") and not codex_readers.pending(r),
                          "complete all Codex assignments before sealing")
                jobs = r.get("codex" if channel == CODEX else "api", {})
                check(
                    d["kind"] == "AI"
                    and d.get("channel") == channel
                    and total > 0
                    and all(
                        jobs.get(f"{d['form']}{i:03}", {}).get("state") == "received"
                        for i in range(1, total + 1)
                    ),
                    "only complete API ballots or registered Codex ballots are allowed in this lab",
                )
            check(
                d["form"] in tuple(READERS)
                and d["kind"] in ("AI", "human", "fixture")
                and d["kind"] == r.get("reader_kind", d["kind"]),
                "inconsistent reader provenance",
            )
            r["raters"].append(d["form"])
            r["reader_kind"] = d["kind"]
        elif op == "votes":
            check(
                r["phase"] == "reading" and set(r["raters"]) == set(READERS),
                "missing independent reading",
            )
            r.update(phase="decision", votes=d["summary"])
        elif op == "close":
            check(
                d["outcome"] in {"promoted", "rejected", "inconclusive", "candidate", "pilot", "stopped"},
                "invalid result",
            )
            if d["outcome"] != "stopped":
                from .gates import final_decision

                check(
                    not self.paused
                    and r["phase"] in {"screened", "decision"}
                    and (d["outcome"], d["reasons"]) == final_decision(r),
                    "incorrect research decision",
                )
            if d["outcome"] == "promoted":
                check(
                    r["phase"] == "decision"
                    and r["scope"] in {"full", "confirm"}
                    and r["reader_kind"] != "fixture"
                    and not d["reasons"],
                    "inadmissible promotion",
                )
                self.current = {**self.current, r["axis"]: r["candidate"]}
                self.stack.append(r["id"])
            if r["scope"] == "full" and d["outcome"] != "stopped":
                if r["axis"] == "judge":
                    self.reviewed_at = self.completed
                    self.errors_since = self.rounds_since = 0
                    self.gt_plan = None
                else:
                    self.completed += 1
                    self.rounds_since += 1
            if r["scope"] in ("full", "confirm") and d["outcome"] != "stopped" and r["axis"] == "algorithm":
                from .gates import fresh_feedback

                if fresh_feedback(self, r):
                    self.errors_since += r["votes"]["miss"]
            self.paused = False
            r.update(
                phase="closed",
                finished=e["at"],
                outcome=d["outcome"],
                reasons=d["reasons"],
                after=self.current,
            )
            self.active = None
        else:
            raise ValueError("unknown journal operation " + op)

    def review_clock(self):
        """Count completed algorithm trials separately from errors since the last review."""
        p = self.policy["judge"]
        step = p["due_after_rounds"]
        anchor = self.reviewed_at
        if p.get("fixed_checkpoints"):
            anchor -= anchor % step
        return dict(
            last_review=self.reviewed_at,
            next_round=anchor + step,
            periodic=self.completed >= anchor + step,
            mistakes=self.errors_since,
            error_trigger=self.errors_since >= p["due_after_errors"],
        )

    def due(self):
        clock = self.review_clock()
        return clock["periodic"] or clock["error_trigger"]

    def check_lane(self, axis):
        from . import calibration

        check(not calibration.due(self), "finish human calibration first")
        if self.policy["judge"].get("fixed_checkpoints") and self.due():
            check(axis == "judge", "finish the scheduled judge review first")

    def check_mode(self, spec):
        if not self.codex_enabled:
            check("reader_mode" not in spec, "reader switch needs a registered Codex lab")
            return
        mode = spec.get("reader_mode")
        check(mode in (CODEX, "api"), "unregistered reader mode")
        parent = spec["meta"].get("from_pilot") or spec["meta"].get("confirm")
        if parent:
            check(parent in self.runs and self.runs[parent].get("reader_mode", "api") == mode,
                  "keep one reader mode across this proposal; API requires explicit --reader-mode api")

    def start(self, db, axis, scope, goal, candidate, cases, meta=None, *, evidence=None, reader_mode=None):
        self.check_lane(axis)
        check(not self.active, "finish or explicitly stop the active round")
        check(axis in {"algorithm", "judge"} and scope in {"pilot", "full", "confirm"}, "invalid trial")
        check(candidate != self.current[axis], "unchanged version")
        check(len(cases) == len(set(cases)), "duplicate cases")
        rid = f"R{len(self.runs) + 1:04}"
        spec = dict(
            id=rid,
            axis=axis,
            scope=scope,
            goal=explain(goal),
            candidate=candidate,
            before=self.current,
            cases=cases,
            meta=meta or {},
            contract=fingerprint(self.env),
        )
        if self.codex_enabled or reader_mode is not None:
            spec["reader_mode"] = reader_mode if reader_mode is not None else CODEX
        self.check_mode(spec)
        check("gt_review" not in spec["meta"], "reserved GT evidence field")
        if self.gt_review and axis == "judge":
            from . import gt_review

            note = (evidence or {}).get("gt-notes")
            gt_review.validate(self.gt_plan, note)
        else:
            check("gt-notes" not in (evidence or {}), "GT notes are for judge research only")
        spec["seal"] = fingerprint(spec)
        from . import admission

        admission.check_registration(self, spec)
        db.record("start", spec, {rid + "/" + k: v for k, v in (evidence or {}).items()})
        self.apply(db.events[-1])
        return rid

    def write(self, db, action, *, evidence=None, **values):
        check(self.active is not None, "no active round")
        key = self.active["id"]
        if action == "codex_received":
            name = "codex/" + values["number"]
            check(evidence and set(evidence) == {name} and fingerprint(evidence[name]) == values["answer"],
                  "missing or changed Codex receipt")
        # Reject illegal transitions before any durable write, including on retries.
        from copy import copy, deepcopy

        test = copy(self)
        test.active = deepcopy(self.active)
        test.seen = self.seen.copy()
        test.api_ids = self.api_ids.copy()
        if action == "codex_received":
            test.codex_threads = self.codex_threads.copy()
        if action == "codex_issue":
            test.codex_tickets = self.codex_tickets.copy()
        test.spent = self.spent.copy()
        test.stack = self.stack.copy()
        test.apply(dict(op=action, at="preview", data=dict(round=key, **values)))
        files = {key + "/" + k: v for k, v in (evidence or {}).items()}
        db.record(action, dict(round=key, **values), files)
        self.apply(db.events[-1])

    def rollback(self, db, reason):
        check(not self.active and self.stack, "no reversible promotion or round still open")
        db.record("rollback", dict(round=self.stack[-1], reason=explain(reason)))
        self.apply(db.events[-1])

    def digest(self):
        from . import calibration, readers

        pool = self.init.get("reserve")
        return dict(
            reserve=dict(
                original=pool["original"],
                supplement=pool["extra"],
                available=len(set(pool["families"]) - self.seen),
                minimum=self.policy["judge"]["min_visual"],
                sealed=pool["sha256"],
            ) if pool else None,
            predecessor={
                k: self.init["continuation"][k] for k in ("tip", "round", "cases", "algorithm")
            } if self.init.get("continuation") else None,
            visual_readers=readers.status(self),
            calibration=dict(
                algorithm_rounds=len(calibration.history(self)),
                interval=calibration.interval(self),
                completed=len(self.human),
                due=calibration.due(self),
                next_round=(len(self.human) + 1) * calibration.interval(self),
            ),
            rounds=len(self.runs),
            outcomes=dict(Counter(r["outcome"] for r in self.runs.values() if "outcome" in r)),
            current=self.current,
            owner_adoption=self.owner_decisions.get(self.current.get("algorithm", {}).get("basis")),
            reviewed_families=len(self.seen),
            confirmation_families=len(self.spent),
            judge_due=self.due(),
            judge_protocol=self.policy["judge"].get("protocol", "legacy"),
            gt_review=self.gt_review,
            review_clock=self.review_clock(),
            since_judge={"algorithm_rounds": self.rounds_since, "mistakes": self.errors_since},
        )

"""Real temporary Git remotes. No live network, real votes, or changes to a production ref."""

import json
import unittest
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from n2s_judge.release import read
from n2s_rsi import controller, guidance, model, protocol, readers, run, solver, storage, version_git, vision
from n2s_rsi import versioning as v
from n2s_rsi.tests.legacy import policy32
from n2s_rsi.version_git import Blocked, Git
from n2s_rsi.version_records import FOLDER

CODE = model.ENGINE_PATH + "/run_flow.py"
TEST = model.ENGINE_PATH + "/tests/test_layout.py"
FRAME = "N2Simprove-by-zsh-rsi-test"
HIDDEN = "do not publish any of these private notes"


class GitHistory(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.tmp = root = Path(stack.enter_context(TemporaryDirectory())).resolve()
        self.git, self.remote = g, remote = Git(root / "framework"), Git(root / "test.git")
        self.work = Git(root / "candidate")
        g.root.mkdir()
        remote.root.mkdir()
        remote.run("init", "--bare", "-q", "-b", "main")
        g.run("init", "-q", "-b", FRAME)
        (g.root / CODE).parent.mkdir(parents=True)
        (g.root / CODE).write_bytes(b"baseline\n")
        g.run("add", "--", CODE)
        g.run("commit", "-m", "trusted test base", identity=True)
        self.base = g.text("rev-parse", "HEAD")
        # Absolute path to a bare test repo, never the production origin.
        g.run("remote", "add", "origin", remote.root.as_posix())
        g.run("push", "origin", "HEAD:refs/heads/main", "HEAD:refs/heads/" + FRAME)
        g.run("worktree", "add", "-q", "-b", "rsi-work/pilot", str(self.work.root), self.base)
        stack.enter_context(patch.object(version_git, "ORIGIN", remote.root.as_posix()))
        stack.enter_context(patch.object(v, "Git", return_value=g))
        stack.enter_context(patch.object(solver, "ROOT", g.root))
        self.home = root / "data"
        self.home.mkdir()
        db = self.db = stack.enter_context(storage.Ledger(self.home, new=True))
        initial = {
            "algorithm": {"commit": self.base, "basis": "study"},
            "judge": model.judge_ref("r31"),
        }
        db.record(
            "init",
            {
                "tracking": v.register(self.home),
                "study": str(root),
                "initial": initial,
                "framework": self.base,
                "env": {"policy": read(model.CONFIG), "registration": "0" * 64},
            },
            {"not-public": {"payload": HIDDEN}},
        )
        self.state = model.State(db)
        self.branch = "refs/heads/" + v.branch(db)
        self.tags = "refs/tags/" + v.tag_prefix(db)

    def write(self, path, body):
        p = self.work.root / path
        p.parent.mkdir(exist_ok=True, parents=True)
        p.write_bytes(body)
        self.work.run("add", "--", path)

    def sync(self, **kwargs):
        result = v.sync(self.db, self.state, **kwargs)
        self.assertIsNone(result["error"], result)
        self.assertEqual(result["pending"], 0)
        self.assertEqual(result["head"], self.remote.text("rev-parse", self.branch))
        self.assertEqual(self.remote.text("rev-parse", "main"), self.base)
        return result

    def doc(self, path, ref=None):
        return json.loads(self.remote.run("show", (ref or self.branch) + ":" + FOLDER + "/" + path))

    def close(self, ok=True):
        # Mechanical journal-transition fixtures, only inside the temporary test lab.
        state, db = self.state, self.db
        screen = {
            "reasons": [] if ok else ["weak_family_evidence"],
            "paired": 0,
            "changed": 0,
            "errors": {},
            "stats": {"decision": {"counts": {}}},
            "timing": {"ratio": None},
            "net_gain": 0,
            "primary_families": 1,
        }
        state.write(db, "screen", summary=screen)
        if ok:
            state.write(db, "review", receipt={}, families=[])
            for who in "ABC":
                state.write(db, "reader", form=who, kind="AI", identity=HIDDEN)
            state.write(
                db, "votes", summary={"kind": "AI", "counts": {"B": 1}, "reasons": [], "miss": 0,
                                      "clear": 1, "win_rate": 1.0, "required_share": 0.75}
            )
        state.write(db, "close", outcome="promoted" if ok else "rejected", reasons=screen["reasons"])

    def test_staged_engine_recover_exact_source_then_rollback_without_erasing_tag(self):
        self.sync()
        self.write(CODE, b"proposal = 1\n")
        self.write(TEST, b"assert 1\n")
        (self.work.root / "untracked.txt").write_text(HIDDEN)
        with patch.object(controller.evidence, "allowed_ids", return_value=([], [])):
            controller.begin(
                self.db, self.state, "algorithm", "full", "improve rails", staged=self.work.root
            )
        candidate = self.state.active["candidate"]["commit"]
        self.assertEqual(candidate, self.work.text("rev-parse", "HEAD"))
        first = self.sync()
        self.assertEqual(first["tags"], 0)
        self.assertEqual(self.doc("current.json")["checkout"], candidate)
        self.assertEqual(self.doc("current.json")["active"]["algorithm"], self.base)
        self.assertEqual(self.remote.text("show", candidate + ":" + CODE), "proposal = 1")
        self.close()
        tag = self.tags + "algorithm/R0001"
        accepted = self.sync()
        self.assertEqual(accepted["tags"], 1)
        self.assertEqual(accepted["head"], self.remote.text("rev-parse", tag))
        self.assertEqual(self.doc("current.json", tag)["active"]["algorithm"], candidate)
        self.assertEqual(self.remote.text("show", tag + ":" + TEST), "assert 1")
        self.state.rollback(self.db, HIDDEN)
        last = self.sync()
        self.assertEqual(last["head"], self.sync(force_check=True)["head"])
        self.assertEqual(self.remote.text("show", self.branch + ":" + CODE), "baseline")
        self.assertEqual(self.remote.text("show", tag + ":" + CODE), "proposal = 1")
        self.assertEqual(
            self.remote.text("rev-list", "--count", "--first-parent", self.base + ".." + self.branch),
            "4",
        )
        self.assertNotIn(HIDDEN.encode(), self.remote.run("archive", self.branch))
        self.assertFalse(self.remote.text("ls-tree", self.branch, TEST))
        self.assertEqual(self.git.text("rev-parse", "HEAD"), self.base)
        self.assertEqual(self.git.text("status", "--porcelain"), "")

    def test_upgrade_only_appends_pinned_protocol_after_backup_and_replay(self):
        # The only remote here is the temporary bare repo created by setUp.
        prev = policy32()
        pinned = patch.object(protocol, "DUAL32", (self.base, protocol.DUAL32[1]))
        pinned.start()
        self.addCleanup(pinned.stop)
        home = self.tmp / "legacy"
        home.mkdir()
        backup = self.tmp / "prior.sqlite"
        with storage.Ledger(home, new=True) as db:
            old = dict(self.state.init, tracking=v.register(home), env=dict(
                policy=prev, tool=protocol.DUAL32[1], registration="0" * 64,
            ))
            db.record("init", old)
            state = model.State(db)
            tip = db.tip
            first = v.sync(db, state)
            self.assertIsNone(first["error"])
            path = model.ENGINE_PATH + "/tools/n2s_rsi/policy.json"
            (self.git.root / path).parent.mkdir(parents=True)
            (self.git.root / path).write_bytes(model.CONFIG.read_bytes())
            self.git.run("add", "--", path)
            self.git.run("commit", "-m", "admission only", identity=True)
            revised = self.git.text("rev-parse", "HEAD")
            with self.assertRaises(Blocked):
                self.git.revisions([(self.base, revised)])
            with self.assertRaisesRegex(ValueError, "journal changed"):
                protocol.transition(db, state, revised, "invalid", backup)
            env = dict(old["env"], policy=read(model.CONFIG), tool=model.source_id())
            historical = patch.object(protocol, "XHIGH", (revised, env["tool"]))
            historical.start()
            self.addCleanup(historical.stop)
            with patch.object(model, "environment", return_value=env), \
                    patch.object(protocol, "Git", return_value=self.git), \
                    patch.object(controller, "verify_all") as replay:
                replay.side_effect = ValueError("rating drift")
                with self.assertRaisesRegex(ValueError, "rating drift"):
                    protocol.transition(db, state, revised, tip, backup)
                self.assertEqual(db.tip, tip)
                self.assertFalse(backup.exists())
                replay.side_effect = None
                receipt = protocol.transition(db, state, revised, tip, backup)
                self.assertEqual(receipt["tip"], tip)
                self.assertTrue(backup.is_file())
                self.assertEqual(replay.call_count, 2)
                state = model.State(db)
                self.assertEqual(state.framework, revised)
                self.assertEqual(state.current, old["initial"])
                self.assertEqual(state.init["env"]["policy"], prev)
                self.assertEqual(state.policy["visual"]["reasoning_effort"], "xhigh")
                self.assertEqual(state.policy["version"], "dual-3.2")
                self.assertEqual(len(db.events), 2)
                with self.assertRaisesRegex(ValueError, "predecessor"):
                    protocol.transition(db, state, revised, db.tip, backup)
            self.assertEqual(v.status(db, state)["pending"], 1)
            synced = v.sync(db, state)
            self.assertIsNone(synced["error"])
            self.assertEqual(self.remote.text("rev-parse", synced["head"] + "^1"), first["head"])
            self.assertEqual(self.remote.text("rev-parse", synced["head"] + "^2"), revised)
            self.assertEqual(self.doc("current.json", synced["head"])["framework"], revised)
            self.assertEqual(self.doc("study.json", synced["head"])["readers"]["reasoning_effort"], "max")
            record = self.doc("protocols/dual-3.2-xhigh.json", synced["head"])
            self.assertEqual(record["policy"]["visual"]["reasoning_effort"], "xhigh")
            self.assertEqual(self.remote.text("rev-parse", "main"), self.base)
            self.assertEqual(synced["head"], v.sync(db, state, force_check=True)["head"])

    def test_retry_registration_preserves_paused_panel_and_replays_its_receipts(self):
        home = self.tmp / "paused"
        home.mkdir()
        backup = self.tmp / "before.sqlite"
        previous = (self.base, protocol.XHIGH[1])
        with storage.Ledger(home, new=True) as db, patch.object(protocol, "XHIGH", previous):
            init = dict(self.state.init, tracking=v.register(home), api_home=str(home),
                        env=dict(self.state.env, tool=previous[1]))
            db.record("init", init)
            state = model.State(db)
            state.start(db, "algorithm", "pilot", "sealed dispatch test", {"commit": self.base}, [])
            state.write(db, "screen", summary={"reasons": []})
            state.write(db, "review", receipt={"size": 1, "controls": 0}, families=["sample"])
            identity = dict(pixels="a" * 64, prompt="b" * 64, **vision.profile())
            state.write(db, "api_start", number="A001", **identity)
            state.write(db, "api_received", number="A001",
                        meta=dict(response="c" * 64, input_tokens=5, output_tokens=10))
            state.write(db, "api_start", number="B001", **identity)
            first = v.sync(db, state)
            self.assertIsNone(first["error"])
            path = model.ENGINE_PATH + "/tools/n2s_rsi/readers.py"
            (self.git.root / path).parent.mkdir(parents=True)
            (self.git.root / path).write_text("# retry controller\n")
            self.git.run("add", "--", path)
            self.git.run("commit", "-m", "retry transport", identity=True)
            revised = self.git.text("rev-parse", "HEAD")
            with self.assertRaisesRegex(ValueError, "pause the blind panel"):
                protocol.transition(db, state, revised, db.tip, backup, retry_api=True)
            controller.suspend(db, state, "api_unknown")
            self.assertEqual(guidance.advice(db, state)["action"], "check-api-receipts")
            expected = readers.plan(state.active)
            seal, tip = state.active["seal"], db.tip
            env = dict(init["env"], tool=model.source_id())
            with patch.object(model, "environment", return_value=env), \
                    patch.object(protocol, "Git", return_value=self.git), \
                    patch.object(controller, "verify_all") as verify:
                with self.assertRaisesRegex(ValueError, "transport registration"):
                    protocol.transition(db, state, revised, tip, backup, self.home, retry_api=True)
                result = protocol.transition(db, state, revised, tip, backup, retry_api=True)
                verify.assert_called_once()
            self.assertEqual(result["tip"], tip)
            self.assertTrue(backup.exists())
            state = model.State(db)
            self.assertTrue(state.paused and state.retry_enabled)
            self.assertEqual(state.active["seal"], seal)
            self.assertEqual(readers.plan(state.active), expected)
            self.assertEqual(guidance.advice(db, state)["action"], "resume")
            synced = v.sync(db, state)
            self.assertIsNone(synced["error"])
            self.assertEqual(self.remote.text("rev-parse", synced["head"] + "^1"), first["head"])
            self.assertEqual(self.remote.text("rev-parse", synced["head"] + "^2"), revised)
            record = self.doc("protocols/dual-3.2-xhigh-retry-v1.json", synced["head"])
            self.assertEqual(record["policy"], init["env"]["policy"])
            self.assertEqual(record["transport"], model.RETRY_TRANSPORT)

    def test_gt_upgrade_backs_up_and_publishes_only_the_registration_and_source(self):
        from n2s_rsi import gt_index

        home = self.tmp / "local-study"
        home.mkdir()
        backup = self.tmp / "before-gt.sqlite"
        old = (self.base, protocol.RETRY[1])
        with storage.Ledger(home, new=True) as db, patch.object(protocol, "RETRY", old):
            init = dict(self.state.init, tracking=v.register(home), api_home=str(home),
                        transport=model.RETRY_TRANSPORT, env=dict(self.state.env, tool=old[1]))
            db.record("init", init)
            state = model.State(db)
            first = v.sync(db, state)
            self.assertIsNone(first["error"])
            path = model.ENGINE_PATH + "/tools/n2s_rsi/gt_review.py"
            (self.git.root / path).parent.mkdir(parents=True)
            (self.git.root / path).write_text("# offline reference study\n")
            self.git.run("add", "--", path)
            self.git.run("commit", "-m", "local reference study", identity=True)
            revised = self.git.text("rev-parse", "HEAD")
            env = dict(init["env"], tool=model.source_id())
            tip = db.tip
            with patch.object(model, "environment", return_value=env), \
                    patch.object(protocol, "Git", return_value=self.git), \
                    patch.object(controller, "verify_all") as verify:
                with patch.object(gt_index, "load", side_effect=ValueError("missing index")):
                    with self.assertRaisesRegex(ValueError, "missing index"):
                        protocol.transition(db, state, revised, tip, backup, gt_review=True)
                self.assertFalse(backup.exists())
                self.assertEqual(db.tip, tip)
                with patch.object(gt_index, "load"):
                    saved = protocol.transition(db, state, revised, tip, backup, gt_review=True)
                verify.assert_called_once()
            self.assertEqual(saved["tip"], tip)
            self.assertTrue(backup.exists())
            state = model.State(db)
            self.assertEqual(state.gt_review, model.GT_REVIEW)
            self.assertTrue(state.retry_enabled)
            self.assertEqual(state.current, init["initial"])
            self.assertEqual(len(state.runs), 0)
            synced = v.sync(db, state)
            self.assertIsNone(synced["error"])
            head = synced["head"]
            self.assertEqual(self.remote.text("rev-parse", head + "^1"), first["head"])
            self.assertEqual(self.remote.text("rev-parse", head + "^2"), revised)
            reg = self.doc("protocols/dual-3.2-xhigh-gt-v1.json", head)
            self.assertEqual(reg["policy"], init["env"]["policy"])
            self.assertEqual(reg["gt_review"], model.GT_REVIEW)
            self.assertEqual(self.remote.text("rev-parse", "main"), self.base)

    def test_paired_research_migration_preserves_the_accepted_pair(self):
        home = self.tmp / "formula-lab"
        home.mkdir()
        backup = self.tmp / "pre-source.sqlite"
        old = (self.base, protocol.CODEX[1])
        with storage.Ledger(home, new=True) as db, patch.object(protocol, "CODEX", old):
            init = dict(self.state.init, tracking=v.register(home), api_home=str(home),
                        transport=model.CODEX_TRANSPORT, gt_review=model.GT_REVIEW,
                        env=dict(self.state.env, tool=old[1]))
            db.record("init", init)
            state = model.State(db)
            first = v.sync(db, state)
            self.assertIsNone(first["error"])
            path = model.ENGINE_PATH + "/tools/n2s_rsi/rubric.py"
            (self.git.root / path).parent.mkdir(parents=True)
            (self.git.root / path).write_text("# scoring language\n")
            self.git.run("add", "--", path)
            self.git.run("commit", "-m", "register judge research", identity=True)
            revision = self.git.text("rev-parse", "HEAD")
            env = dict(init["env"], policy=model.source_policy(), tool=model.source_id())
            tip = db.tip
            with patch.object(model, "environment", return_value=env), \
                    patch.object(protocol, "Git", return_value=self.git), \
                    patch.object(controller, "verify_all") as verify:
                with self.assertRaisesRegex(ValueError, "cannot import"):
                    protocol.transition(db, state, revision, tip, backup, judge_source=True, codex=True)
                state.gt_plan = {"unfinished": True}
                with self.assertRaisesRegex(ValueError, "invalid paired"):
                    protocol.transition(db, state, revision, tip, backup, judge_source=True)
                state.gt_plan = None
                with patch.object(controller, "verify_all", side_effect=ValueError("failed replay")):
                    with self.assertRaisesRegex(ValueError, "failed replay"):
                        protocol.transition(db, state, revision, tip, backup, judge_source=True)
                self.assertEqual(tip, db.tip)
                self.assertFalse(backup.exists())
                saved = protocol.transition(db, state, revision, tip, backup, judge_source=True)
                verify.assert_called_once()
            self.assertTrue(backup.is_file())
            self.assertEqual(saved["tip"], tip)
            state = model.State(db)
            self.assertEqual(state.current, init["initial"])
            self.assertEqual(state.digest()["judge_protocol"], model.JUDGE_PROTOCOL)
            self.assertEqual(state.digest()["visual_readers"]["mode"], "codex-subagent")
            self.assertTrue(state.gt_review)
            self.assertFalse(state.runs)
            synced = v.sync(db, state)
            self.assertIsNone(synced["error"])
            head = synced["head"]
            self.assertEqual(self.remote.text("rev-parse", head + "^1"), first["head"])
            self.assertEqual(self.remote.text("rev-parse", head + "^2"), revision)
            reg = self.doc("protocols/dual-3.2-xhigh-paired-4.0.json", head)
            self.assertEqual(reg["policy"], model.source_policy())
            self.assertEqual(self.remote.text("rev-parse", "main"), self.base)

    def test_codex_registration_backs_up_then_publishes_only_the_protocol(self):
        root = model.ENGINE_PATH + "/tools/n2s_rsi/skill/n2s-rsi/agents/"
        self.assertTrue(version_git.FRAMEWORK.fullmatch(root + "openai.yaml"))
        for other in ("private.yaml", "openai.yaml.bak", "../openai.yaml"):
            self.assertFalse(version_git.FRAMEWORK.fullmatch(root + other))
        home = self.tmp / "isolated-lab"
        home.mkdir()
        backup = self.tmp / "pre-codex.sqlite"
        old = (self.base, protocol.GT[1])
        with storage.Ledger(home, new=True) as db, patch.object(protocol, "GT", old):
            init = dict(self.state.init, tracking=v.register(home), api_home=str(home),
                        transport=model.RETRY_TRANSPORT, gt_review=model.GT_REVIEW,
                        env=dict(self.state.env, tool=old[1]))
            db.record("init", init)
            state = model.State(db)
            first = v.sync(db, state)
            self.assertIsNone(first["error"])
            path = model.ENGINE_PATH + "/tools/n2s_rsi/codex_readers.py"
            (self.git.root / path).parent.mkdir(parents=True)
            (self.git.root / path).write_text("# isolated seats\n")
            self.git.run("add", "--", path)
            self.git.run("commit", "-m", "reader handoff", identity=True)
            revision = self.git.text("rev-parse", "HEAD")
            env = dict(init["env"], tool=model.source_id())
            tip = db.tip
            with patch.object(model, "environment", return_value=env), \
                    patch.object(protocol, "Git", return_value=self.git), \
                    patch.object(controller, "verify_all") as verify:
                with patch.object(controller, "verify_all", side_effect=ValueError("failed replay")):
                    with self.assertRaisesRegex(ValueError, "failed replay"):
                        protocol.transition(db, state, revision, tip, backup, codex=True)
                    self.assertEqual(db.tip, tip)
                    self.assertFalse(backup.exists())
                saved = protocol.transition(db, state, revision, tip, backup, codex=True)
                verify.assert_called_once()
            self.assertTrue(backup.is_file())
            self.assertEqual(saved["tip"], tip)
            state = model.State(db)
            self.assertEqual(state.digest()["visual_readers"]["mode"], "codex-subagent")
            self.assertEqual(state.current, init["initial"])
            self.assertFalse(state.runs)
            synced = v.sync(db, state)
            self.assertIsNone(synced["error"])
            head = synced["head"]
            self.assertEqual(self.remote.text("rev-parse", head + "^1"), first["head"])
            self.assertEqual(self.remote.text("rev-parse", head + "^2"), revision)
            reg = self.doc("protocols/dual-3.2-xhigh-codex-v1.json", head)
            self.assertEqual(reg["policy"], init["env"]["policy"])
            self.assertEqual(reg["transport"], model.CODEX_TRANSPORT)
            self.assertNotIn("session", json.dumps(reg))
            self.assertEqual(self.remote.text("rev-parse", "main"), self.base)

    def test_continuation_publishes_exact_accepted_tree_and_no_old_votes(self):
        self.write(CODE, b"accepted = 1\n")
        self.work.run("commit", "-qm", "accepted", identity=True)
        seed = self.work.text("rev-parse", "HEAD")
        self.write(CODE, b"accepted = 2\n")
        self.work.run("commit", "-qm", "accepted next", identity=True)
        final = self.work.text("rev-parse", "HEAD")
        next_home = self.tmp / "new-lab"
        next_home.mkdir()
        policy = dict(read(model.CONFIG), baseline=self.base)
        with storage.Ledger(next_home, new=True) as db:
            db.record(
                "init",
                dict(
                    tracking=v.register(next_home),
                    study=str(self.tmp),
                    initial=dict(algorithm=dict(commit=final, basis="seed"), judge=model.judge_ref("r31")),
                    framework=self.base,
                    api_home=str(next_home),
                    env=dict(policy=policy, registration="0" * 64),
                    continuation=dict(
                        lineage=[seed, final], algorithm=final, tip="a" * 64,
                        round="R0010", cases=602, seen=[HIDDEN], spent=[],
                    ),
                ),
            )
            state = model.State(db)
            status = v.sync(db, state)
            self.assertEqual(status["pending"], 0, status)
            self.assertEqual(self.remote.text("show", status["head"] + ":" + CODE), "accepted = 2")
            self.assertEqual(self.remote.text("rev-parse", status["head"] + "^2"), final)
            self.assertNotIn(HIDDEN.encode(), self.remote.run("archive", status["head"]))
            self.assertEqual(self.doc("current.json", status["head"])["active"]["algorithm"], final)
            self.assertEqual(self.remote.text("rev-parse", "main"), self.base)
            self.assertEqual(state.completed, 0)
            self.assertEqual(state.seen, {HIDDEN})

    def test_judge_then_six_round_checkpoint_with_private_human_answers(self):
        db, state = self.db, self.state
        state.start(db, "judge", "full", "judge test", model.judge_ref("r33"), [])
        self.close()
        state.start(db, "algorithm", "pilot", "diagnostic", {"commit": self.base}, [])
        state.write(db, "close", outcome="stopped", reasons=[HIDDEN])
        for i in range(2):
            for _ in range(3):
                state.start(db, "algorithm", "full", "algorithm test", {"commit": self.base}, [])
                self.close(ok=False)
            self.sync()
            self.assertFalse(self.remote.text("ls-tree", self.branch, FOLDER + "/calibration"))
            state.start(db, "judge", "full", "checkpoint", model.judge_ref("r32"), [])
            self.close(ok=False)
        result = self.sync()
        self.assertEqual(result["tags"], 1)
        self.assertEqual(self.doc("calibration/C0001.json")["human"], "pending")
        self.assertEqual(self.doc("calibration/C0001.json")["after"], "R0009")
        ref = self.tags + "judge/R0001"
        judge = self.doc("current.json", ref)["active"]["judge_id"]
        self.assertEqual(self.doc("rules/" + judge + ".json", ref)["resolved"], model.rule("r33"))
        db.record(
            "calibrate",
            {"after": "R0009", "number": 1, "count": 8, "controls": 2, "disagree": [HIDDEN]},
            {"human/R0009": {"reply": HIDDEN}},
        )
        self.state = model.State(db)
        self.assertEqual(self.sync()["tags"], 2)
        tag = self.tags + "calibration/C0001"
        snapshot = self.doc("calibration/C0001.json", tag)
        self.assertEqual(snapshot["human"], {"pairs": 8, "controls": 2, "disagreements": 1})
        self.assertEqual(len(snapshot["rounds"]), 6)
        self.assertNotIn(HIDDEN.encode(), self.remote.run("archive", self.branch))
        self.assertNotIn(str(self.tmp).encode(), self.remote.run("archive", self.branch))
        self.assertEqual(self.remote.text("tag", "--list").splitlines(), [tag[10:], ref[10:]])

    def test_failure_then_replay_is_idempotent_and_takes_no_votes(self):
        init = self.sync()
        self.state.start(self.db, "judge", "pilot", "pilot check", model.judge_ref("r32"), [])
        # Accepted by the remote but the response disappears. Rebuild the same exact commit.
        real = Git.run

        def lose_reply(git, *args, **kw):
            raw = real(git, *args, **kw)
            if args[0] == "push":
                raise Blocked("remote_unconfirmed")
            return raw

        with patch.object(Git, "run", lose_reply):
            receipt = v.sync(self.db, self.state)
        self.assertEqual(receipt["pending"], 1)
        self.assertEqual(receipt["head"], init["head"])
        self.assertEqual(receipt["error"], "remote_unconfirmed")
        accepted = self.remote.text("rev-parse", self.branch)
        self.assertEqual(receipt["local"], accepted)
        self.assertEqual(self.sync()["head"], accepted)
        self.state.write(self.db, "close", outcome="stopped", reasons=[HIDDEN])
        with patch.object(Git, "run", side_effect=Blocked("local_git_unavailable")):
            self.assertEqual(v.sync(self.db, self.state)["pending"], 1)
        self.assertEqual(self.remote.text("rev-parse", self.branch), accepted)
        self.assertEqual(self.sync()["tags"], 0)
        (self.home / v.RECEIPT).unlink()
        again = self.sync()
        self.assertEqual(
            self.remote.text("rev-list", "--count", "--first-parent", self.base + ".." + again["head"]),
            "3",
        )
        self.assertEqual(len(self.db.events), 3)
        with patch.object(Git, "run", side_effect=AssertionError("must be offline")):
            self.assertEqual(v.status(self.db, self.state), again)
            self.assertEqual(v.sync(self.db, self.state), again)

    def test_different_remote_history_or_tag_cannot_be_overwritten(self):
        init = self.sync()
        self.state.start(self.db, "judge", "full", "test protected tag", model.judge_ref("r32"), [])
        self.close()
        tag = self.tags + "judge/R0001"
        self.remote.run("update-ref", tag, self.base)
        self.assertEqual(v.sync(self.db, self.state)["error"], "remote_tag_conflict")
        self.assertEqual(self.remote.text("rev-parse", tag), self.base)
        self.assertEqual(self.remote.text("rev-parse", self.branch), init["head"])
        other = self.remote.text(
            "commit-tree", self.base + "^{tree}", "-p", init["head"], "-m", "concurrent", identity=True
        )
        self.remote.run("update-ref", self.branch, other)
        receipt = v.sync(self.db, self.state)
        self.assertEqual(receipt["error"], "remote_history_conflict")
        self.assertEqual(receipt["pending"], 2)
        self.assertEqual(self.remote.text("rev-parse", self.branch), other)
        self.assertEqual(self.remote.text("rev-parse", "main"), self.base)

    def test_reject_unrelated_ancestors_scope_and_secrets_before_registration(self):
        git, work, state = self.git, self.work, self.state
        with self.assertRaisesRegex(Blocked, "sensitive"):
            v.preflight(state, "a token " + "sk-" + "x" * 32, model.judge_ref("r33"), "judge")
        # Construct example secrets only in the disposable test checkout. The
        # framework's own source must also pass the full publication scan.
        with self.assertRaisesRegex(Blocked, "sensitive"):
            version_git.public(b"-----BEGIN " + b"OPENSSH PRIVATE KEY-----")
        self.write(CODE, b"password = '%s'\n" % b"secret string")
        with self.assertRaisesRegex(Blocked, "sensitive"):
            git.staged(work.root, self.base, "R0001")
        self.assertEqual(work.text("rev-parse", "HEAD"), self.base)
        self.write(CODE, b"harmless = True\n")
        self.write("packages/editor/changed.py", b"not_this_repo_area = True\n")
        with self.assertRaisesRegex(Blocked, "outside_engine_source"):
            git.staged(work.root, self.base, "R0001")
        work.run("commit", "-qm", "hidden parent", identity=True)
        first = work.text("rev-parse", "HEAD")
        with self.assertRaisesRegex(Blocked, "outside_engine_source"):
            git.revisions([(self.base, first)])
        work.run("rm", "-q", "packages/editor/changed.py")
        work.run("commit", "-qm", "remove it", identity=True)
        with self.assertRaisesRegex(Blocked, "expected_one_commit"):
            git.revisions([(self.base, work.text("rev-parse", "HEAD"))])
        self.assertEqual(len(self.db.events), 1)
        self.assertFalse(self.remote.text("branch", "--list", v.branch(self.db)))

    def test_readonly_and_foreign_destinations_cannot_publish(self):
        with self.assertRaisesRegex(Blocked, "use_separate"):
            self.git.staged(self.git.root, self.base, "R0001")
        self.git.run("remote", "set-url", "--push", "origin", (self.tmp / "other.git").as_posix())
        with self.assertRaisesRegex(Blocked, "wrong_origin"):
            v.register(self.home)
        failed = v.sync(self.db, self.state)
        self.assertEqual(failed["error"], "wrong_origin")
        self.assertEqual(failed["pending"], 1)
        self.assertFalse(self.remote.text("branch", "--list", v.branch(self.db)))
        with (
            patch.dict(self.state.init, {"tracking": None}),
            patch.object(Git, "run", side_effect=AssertionError),
        ):
            self.assertEqual(v.sync(self.db, self.state), {"enabled": False})
        with patch.dict(self.state.init["tracking"], {"home": str(self.tmp / "copy")}):
            self.assertEqual(v.sync(self.db, self.state)["error"], "use_original_lab_for_sync")

    def test_cli_start_stop_and_verify_do_not_duplicate_versions(self):
        def call(*args):
            return run.execute(run.parser().parse_args(["--home", str(self.home), *args]))

        # Stand in only for the large local study, still exercise real CLI, SQLite and Git.
        with (
            patch.object(controller, "preflight"),
            patch.object(model.State, "compatible"),
            patch.object(run.dashboard, "snapshot"),
            patch.object(run.guidance, "advice", return_value={}),
            patch.object(storage, "resources", return_value={"risks": []}),
        ):
            self.write(CODE, b"new_version = 2\n")
            with patch.object(controller.evidence, "allowed_ids", return_value=(["example"], [])):
                started = call(
                    "start",
                    "algorithm",
                    "--commit-staged",
                    str(self.work.root),
                    "--hypothesis",
                    "try a more compact layout",
                )
            self.assertEqual(started["remote"]["pending"], 0)
            self.assertEqual(self.remote.text("show", self.branch + ":" + CODE), "new_version = 2")
            self.assertEqual(self.doc("rounds/R0001.json")["hypothesis"], "try a more compact layout")
            with patch.object(v, "sync", side_effect=AssertionError):
                self.assertEqual(call("status")["remote"], started["remote"])
                self.assertEqual(len(call("history")), 1)
                call("report")
            stopped = call("stop", "--reason", HIDDEN)
            self.assertEqual(stopped["remote"]["tags"], 0)
            self.assertEqual(self.remote.text("show", self.branch + ":" + CODE), "baseline")
            self.assertNotIn(HIDDEN.encode(), self.remote.run("archive", self.branch))
            self.assertEqual(call("sync")["head"], stopped["remote"]["head"])
            j = call("start", "judge", "--proposal", "r32", "--hypothesis", "judge version")
            self.assertEqual(j["remote"]["pending"], 0)
            ref = self.doc("rounds/R0002.json")["proposed"]["judge_id"]
            self.assertEqual(self.doc(f"rules/{ref}.json")["spec"], "r32")

    def test_stage_is_compare_and_swap_and_ignores_untracked_files(self):
        self.write(CODE, b"first = True\n")
        plan = self.git.staged(self.work.root, self.base, "R0001")
        self.write(CODE, b"someone_else_edited = True\n")
        with self.assertRaisesRegex(Blocked, "index_changed"):
            plan.finish("R0001")
        self.assertEqual(self.work.text("rev-parse", "HEAD"), self.base)
        self.work.run("switch", "-q", "-c", "unrelated")
        with self.assertRaisesRegex(Blocked, "protected_branch"):
            self.git.staged(self.work.root, self.base, "R0001")
        self.assertEqual(self.work.text("show", ":" + CODE), "someone_else_edited = True")

    def test_no_publication_of_blind_material_and_no_tags_on_pilot(self):
        self.state.start(self.db, "judge", "pilot", "single parameter", model.judge_ref("r33"), [])
        self.sync()
        self.state.write(
            self.db,
            "screen",
            summary={
                "reasons": [],
                "net_gain": 3,
                "primary_families": 33,
                "panels": {"held_out": HIDDEN},
            },
        )
        self.state.write(self.db, "close", outcome="pilot", reasons=["pilot_no_promotion"])
        result = self.sync()
        self.assertEqual(result["tags"], 0)
        self.assertEqual(self.doc("rounds/R0001.json")["metrics"]["net_gain"], 3)
        self.assertEqual(self.doc("current.json")["active"]["judge"], "R3.1")
        self.assertIn("R0001", self.remote.text("show", self.branch + ":" + FOLDER + "/README.md"))
        self.assertNotIn(HIDDEN.encode(), self.remote.run("archive", self.branch))
        self.assertEqual(
            self.remote.text("rev-list", "--count", "--first-parent", self.base + ".." + self.branch),
            "3",
        )

    def test_no_prior_data_leaks_on_wrong_remote_or_unstageable_content(self):
        self.write(model.ENGINE_PATH + "/tests/report.svg", b"<svg/>")
        with self.assertRaisesRegex(Blocked, "outside_engine_source"):
            self.git.staged(self.work.root, self.base, "R0001")
        self.assertEqual(self.work.text("rev-parse", "HEAD"), self.base)
        self.assertEqual(self.remote.text("rev-parse", "main"), self.base)
        with self.assertRaisesRegex(Blocked, "sensitive"):
            version_git.public(b"binary\x00content")
        with self.assertRaisesRegex(Blocked, "sensitive"):
            version_git.public(b"data:image/png;base64," + b"x" * 50)

    def test_batched_audit_and_clean_clone_restore_the_original_commit(self):
        pairs = []
        parent = self.base
        for i in range(9):
            self.write(CODE, f"new_{i} = {i}\n".encode())
            self.work.run("commit", "-qm", f"candidate {i}", identity=True)
            child = self.work.text("rev-parse", "HEAD")
            pairs.append((parent, child))
            parent = child
        with patch.object(Git, "run", autospec=True, side_effect=Git.run) as calls:
            audit = self.git.revisions([*pairs, *pairs])
            self.assertEqual(calls.call_count, 8)
        self.assertEqual(list(audit), pairs)
        for parent, child in pairs:
            self.assertEqual(audit[(parent, child)][0][0], CODE.encode())
        sha = pairs[0][1]
        self.state.start(self.db, "algorithm", "pilot", "reconstruct the source", {"commit": sha}, [])
        self.state.write(self.db, "close", outcome="stopped", reasons=[HIDDEN])
        self.sync()
        # The stopped candidate isn't at branch tip. The clone must still have its code.
        clone = Git(self.tmp / "clone")
        self.git.run(
            "clone",
            "-q",
            "--no-local",
            "--no-checkout",
            "--single-branch",
            "--branch",
            v.branch(self.db),
            self.remote.root.as_posix(),
            str(clone.root),
        )
        self.assertEqual(clone.text("show", sha + ":" + CODE), "new_0 = 0")
        self.assertEqual(clone.text("show", "HEAD:" + CODE), "baseline")
        self.assertEqual(clone.text("rev-list", "--count", "--first-parent", self.base + "..HEAD"), "3")
        self.assertEqual(clone.text("rev-list", "--count", self.base + "..HEAD"), "4")

"""Cross-loop scheduling, hard-stop behavior and version pinning with temporary state."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from n2s_judge.release import read
from n2s_rsi import controller, gates, guidance, model, storage


class Coordination(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.db = storage.Ledger(self.home, new=True)
        self.addCleanup(self.db.db.close)
        current = dict(algorithm=dict(basis="study", commit="aaa"), judge=model.judge_ref("r31"))
        self.db.record(
            "init",
            dict(
                study=tmp.name,
                initial=current,
                framework="hash",
                env=dict(policy=read(model.CONFIG)),
            ),
        )
        self.state = model.State(self.db)

    def test_rule_expansion_and_registration(self):
        spec = {"version": "new-1", "deadband": 1.7}
        with patch.object(controller.solver, "checkout_id", return_value="this-revision"):
            controller.begin(self.db, self.state, "judge", "pilot", "test one rule", proposal=spec)
            spec["deadband"] = 9
            trial = self.state.active
            self.state.write(self.db, "screen", summary=dict(reasons=[]))
            self.state.write(self.db, "close", outcome="pilot", reasons=["pilot_no_promotion"])
            self.assertEqual(guidance.advice(self.db, self.state)["command"], "expand R0001")
            controller.expand(self.db, self.state, "R0001")
            live = self.state.active
            self.assertEqual(live["scope"], "full")
            self.assertEqual(live["meta"]["experiment"], trial["meta"]["experiment"])
            self.assertEqual(live["candidate"]["spec"]["deadband"], 1.7)
            self.assertNotEqual(live["seal"], trial["seal"])
            self.state.write(self.db, "screen", summary={"reasons": ["reduced_coverage"]})
            self.state.write(self.db, "close", outcome="rejected", reasons=["reduced_coverage"])
            self.assertRaises(ValueError, controller.expand, self.db, self.state, "R0001")
            self.assertRaises(
                ValueError,
                controller.begin,
                self.db,
                self.state,
                "judge",
                "pilot",
                "reuse identity",
                proposal=spec,
            )

    def test_hypothesis_rechecks_have_an_upper_bound(self):
        r = dict(
            outcome="pilot",
            axis="algorithm",
            votes=dict(kind="fixture", reasons=[], counts={"B": 4}),
            screen=dict(errors={}, stats={"decision": {"counts": {"B": 3}}}),
        )
        self.assertFalse(gates.can_expand(r))
        r["votes"]["kind"] = "AI"
        self.assertTrue(gates.can_expand(r))
        r["votes"]["counts"]["U"] = 5
        self.assertFalse(gates.can_expand(r))

    def test_pause_on_clean_boundary_and_resume_after_reopen(self):
        self.state.start(self.db, "judge", "pilot", "test request", model.judge_ref("r32"), [])
        controller.request_pause(self.home, self.state, "operator request")
        controller.step(self.db, self.state)
        loaded = model.State(self.db)
        self.assertTrue(loaded.paused)
        self.assertFalse(controller.request_path(self.home, loaded.active).exists())
        controller.resume(self.db, loaded)
        controller.step(self.db, loaded, stop_at=0)
        self.assertEqual(model.State(self.db).active["last_pause"], "time_slice")
        controller.resume(self.db, loaded)
        with patch.object(storage, "resources", return_value={"risks": ["free_ram"]}):
            controller.step(self.db, loaded)
        self.assertEqual(loaded.active["last_pause"], "resource: free_ram")

    def test_three_full_rounds_trigger_judge(self):
        for i in range(3):
            self.state.start(self.db, "algorithm", "full", "no claim", {"commit": str(i)}, [])
            self.state.write(self.db, "screen", summary={"reasons": ["not_good_enough"]})
            self.state.write(self.db, "close", outcome="rejected", reasons=["not_good_enough"])
        self.assertEqual(guidance.advice(self.db, model.State(self.db))["lane"], "judge")
        self.state.start(self.db, "judge", "full", "study sign errors", model.judge_ref("r32"), [])
        self.state.write(self.db, "screen", summary={"reasons": ["decline"]})
        self.state.write(self.db, "close", outcome="rejected", reasons=["decline"])
        self.assertFalse(model.State(self.db).due())

    def test_rejected_judge_never_opens_holdout(self):
        self.state.start(self.db, "judge", "full", "identify judge bias", model.judge_ref("r32"), [])
        self.state.write(self.db, "screen", summary={"reasons": ["not_enough_evidence"]})
        with patch.object(controller.reading, "prepare", side_effect=AssertionError("holdout used")):
            controller.step(self.db, self.state)
        self.assertFalse(self.state.spent)
        self.assertFalse(self.state.active)

    def test_early_error_review_never_shifts_fixed_rounds(self):
        s, db = self.state, self.db

        def algorithm(mistakes, bad=False):
            s.start(db, "algorithm", "full", "illustrate direction", {"commit": "new"}, [])
            s.write(db, "screen", summary={"reasons": []})
            s.write(db, "review", receipt={}, families=[])
            for reader in "ABC":
                s.write(db, "reader", form=reader, kind="AI")
            reasons = ["reader_disagreement"] if bad else ["visual_regressions"]
            s.write(db, "votes", summary=dict(kind="AI", miss=mistakes, reasons=reasons))
            s.write(db, "close", outcome="inconclusive", reasons=reasons)

        def judge():
            s.start(db, "judge", "full", "test a single hypothesis", model.judge_ref("r32"), [])
            s.write(db, "screen", summary={"reasons": ["decline"]})
            s.write(db, "close", outcome="rejected", reasons=["decline"])

        algorithm(6, bad=True)
        self.assertFalse(s.due())
        algorithm(5)
        self.assertTrue(s.review_clock()["error_trigger"])
        self.assertFalse(s.review_clock()["periodic"])
        before = db.tip
        with self.assertRaisesRegex(ValueError, "judge review"):
            s.start(db, "algorithm", "pilot", "skip the review", {"commit": "a"}, [])
        self.assertEqual(db.tip, before)
        judge()
        s = model.State(db)
        self.assertEqual(s.review_clock()["next_round"], 3)
        algorithm(5)
        self.assertTrue(s.review_clock()["error_trigger"])
        self.assertTrue(s.review_clock()["periodic"])
        judge()
        s = model.State(db)
        self.assertFalse(s.due())
        self.assertEqual(s.review_clock()["next_round"], 6)
        self.assertEqual(self.state.current["judge"], model.judge_ref("r31"))

    def test_judge_does_not_advance_on_missing_confirmations(self):
        self.state.start(self.db, "judge", "full", "test confirmation", model.judge_ref("r32"), [])
        self.state.write(self.db, "screen", summary={"reasons": []})
        with patch.object(controller.evidence, "questions", return_value=[]):
            controller.step(self.db, self.state)
        self.assertEqual(self.state.runs["R0001"]["outcome"], "inconclusive")
        self.assertEqual(self.state.current["judge"], model.judge_ref("r31"))

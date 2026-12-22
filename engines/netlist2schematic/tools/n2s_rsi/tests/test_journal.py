"""Small mechanical tests. No solver or private corpus is needed."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from n2s_judge.release import read
from n2s_rsi import model as m
from n2s_rsi import storage as st
from n2s_rsi.solver import revision


class Journal(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name).resolve()
        self.j = st.Ledger(self.root, new=True)
        self.addCleanup(self.j.db.close)
        self.initial = dict(algorithm=dict(commit="aa", basis="study"), judge=m.judge_ref("r31"))
        self.j.record(
            "init",
            dict(
                study=str(self.root),
                initial=self.initial,
                env=dict(policy=read(m.CONFIG)),
                framework="f",
            ),
        )
        self.state = m.State(self.j)

    def open_one(self):
        self.state.start(
            self.j, "algorithm", "pilot", "smoke hypothesis", dict(commit="bb"), ["E1", "E2"]
        )
        self.state.write(self.j, "case", key="E1", evidence={"cases/E1": {"ok": True}})

    def test_transaction_resume_and_restore(self):
        self.open_one()
        self.state.write(self.j, "pause", reason="unit")
        backup = self.root / "backup.db"
        receipt = self.j.backup(backup)
        self.assertRaises(ValueError, self.j.backup, backup)
        self.assertEqual(receipt["tip"], self.j.audit()["tip"])
        with st.Ledger(self.root, readonly=True) as again:
            state = m.State(again)
            self.assertEqual(state.active["done"], ["E1"])
            self.assertTrue(state.paused)
            self.assertEqual(again.read("R0001/cases/E1"), {"ok": True})
        self.state.write(self.j, "resume")
        self.state.write(self.j, "close", outcome="stopped", reasons=["test"])
        self.assertIsNone(m.State(self.j).active)
        self.assertEqual(self.state.current, self.initial)

    def test_reject_second_experiment(self):
        self.open_one()
        self.assertRaises(
            ValueError,
            self.state.start,
            self.j,
            "judge",
            "pilot",
            "concurrent change",
            m.judge_ref("r32"),
            [],
        )
        self.assertRaises(ValueError, self.state.rollback, self.j, "wrong time")

    def test_evidence_collision(self):
        self.open_one()
        before = self.j.tip
        self.assertRaises(ValueError, self.j.record, "case", {}, {"R0001/cases/E1": False})
        self.assertRaises(ValueError, self.j.record, "case", {}, {"new": float("nan")})
        self.assertEqual(before, self.j.tip)
        self.assertEqual(self.j.audit()["objects"], 1)

    def test_illegal_transition_is_not_committed(self):
        self.open_one()
        tip = self.j.tip
        self.assertRaises(ValueError, self.state.write, self.j, "case", key="E1")
        self.assertRaises(ValueError, self.state.write, self.j, "close", outcome="promoted", reasons=[])
        self.assertEqual(self.j.tip, tip)
        self.assertEqual(m.State(self.j).active["done"], ["E1"])

    def test_modified_history(self):
        self.open_one()
        with self.j.db:
            self.j.db.execute("UPDATE events SET id='other' WHERE n=2")
        self.assertRaises(ValueError, st.Ledger, self.root, readonly=True)

    def test_modified_blob(self):
        self.open_one()
        with self.j.db:
            self.j.db.execute("DELETE FROM objects")
        self.assertRaises(ValueError, self.j.audit)

    def test_writer_is_exclusive(self):
        with st.writer(self.root):
            with self.assertRaises(ValueError):
                with st.writer(self.root):
                    self.fail("both writers entered")
        with st.writer(self.root):
            pass

    def test_commit_only(self):
        for spec in ["main", "--help", "", "ab", "git@host:repo", "HEAD~2"]:
            with self.assertRaises(ValueError):
                revision(spec)

    def test_empty_second_policy(self):
        old = m.rule("r31")
        new = m.rule({"version": "demo-C", "deadband": 1.6})
        self.assertFalse(m.same_policy(old, new))
        self.assertEqual(new["deadband"], 1.6)
        self.assertRaises(ValueError, m.rule, {"version": "demo-C"})
        self.assertRaises(ValueError, m.rule, {"version": "R3.1", "deadband": 3.5})

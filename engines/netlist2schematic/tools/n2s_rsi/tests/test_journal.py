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

    def test_drawing_dedup_roundtrip_and_integrity(self):
        first = "Q+a/" * 5000 + "=="
        receipt = {"二次": [{"native": first}, first, None], "u": "🌿", "other": "T" * 4098}
        self.j.record("mock", {}, {"a": receipt, "b": [receipt, receipt]})
        self.assertEqual(self.j.db.execute("SELECT count(*) FROM parts").fetchone()[0], 2)
        self.assertEqual(self.j.read("b"), [receipt, receipt])
        self.j.audit()
        self.j.db.execute("DELETE FROM parts")
        self.assertRaises(ValueError, self.j.audit)

    def test_cleanup_only_removes_matching_closed_forms(self):
        from unittest.mock import patch
        from n2s_rsi import reading

        def render(path, key, pictures, who):
            path.write_text("template " + who)

        self.state.runs = {
            r: dict(phase="closed" if i < 5 else "reading", id=r, review={}, raters={})
            for i, r in enumerate(["R0001", "R0002", "R0003", "R0004", "R0005", "R0006"])
        }
        panel = dict(questions={}, keys=dict(A={}, B={}, C={}))
        with (
            patch.object(reading, "panel_for", return_value=panel),
            patch.object(reading.fresh, "masked_html", side_effect=render),
        ):
            dirs = [reading.expose(self.j, r) for r in self.state.runs.values()]
            (dirs[0] / "other").write_text("user file")
            (dirs[1] / "B.html").write_text("user changes")
            result = reading.tidy(self.j, self.state)
            self.assertEqual((result["removed"], result["preserved"]), (8, 1))
            self.assertEqual((dirs[0] / "other").read_text(), "user file")
            self.assertEqual((dirs[1] / "B.html").read_text(), "user changes")
            for folder in dirs[3:]:
                self.assertEqual(len(list(folder.iterdir())), 3)
            self.assertEqual(reading.tidy(self.j, self.state)["removed"], 0)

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

    def test_interrupted_seed_import_is_atomic(self):
        def records():
            yield "seed/first", {"native": "a" * 5000}
            raise ValueError("limit")

        prior = self.j.audit()
        with self.assertRaisesRegex(ValueError, "limit"):
            self.j.record("test", {}, stream=records())
        self.assertEqual(self.j.audit(), prior)
        self.assertEqual(self.j.db.execute("SELECT count(*) FROM parts").fetchone()[0], 0)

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

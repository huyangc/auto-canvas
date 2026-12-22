"""Calibration must survive restart, judge changes, trial stops and partial votes."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from n2s_judge.evidence import digest
from n2s_judge.release import read
from n2s_rsi import calibration as h, guidance, model, storage, solver, vision


def answer(pack):
    def vote(v):
        return "T" if v.get("identical") else "L" if v["left"] == 1 else "R"

    return dict(
        reader="H",
        formHash=model.fingerprint(pack["keys"]),
        answers={k: dict(vote=vote(v), reason="easier") for k, v in pack["keys"].items()},
    )


class Human(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.db = storage.Ledger(self.root, new=True)
        self.addCleanup(self.db.db.close)
        self.db.record(
            "init",
            dict(
                study=str(self.root),
                env=dict(policy=read(model.CONFIG)),
                initial=dict(algorithm={"commit": "a"}, judge=model.judge_ref("r31")),
                framework="v",
            ),
        )
        self.state = model.State(self.db)

    def complete(self, lane="algorithm", scope="full", stop=False):
        s = self.state
        base = len(s.runs)
        ids = ["foo", "bar"] if lane == "algorithm" else []
        s.start(self.db, lane, scope, "calibration test", {"commit": str(base)}, ids)
        if stop:
            s.write(self.db, "close", outcome="stopped", reasons=["stop"])
            return
        for i, k in enumerate(ids):
            imgs = [
                vision.drawing(t).replace(b"R1", ("R" + str(10 * base + i)).encode())
                for t in (True, False)
            ]
            a, b = map(solver.encoded, imgs)
            row = dict(
                A={"svg": digest(imgs[0])},
                B={"svg": digest(imgs[1])},
                same=False,
                status="paired",
                family=k + str(base),
                comparison={"decision": "A"},
            )
            v = dict(row=row, left=a, native=[None, b, None], inputs=[{}, {}])
            s.write(self.db, "case", key=k, evidence={"cases/" + k: v})
        s.write(self.db, "screen", summary=dict(reasons=["decline"]))
        s.write(
            self.db, "close", outcome="pilot" if scope == "pilot" else "rejected", reasons=["decline"]
        )

    def test_blocks_after_five_full_even_when_reopened(self):
        self.complete(stop=True)
        self.complete(scope="pilot")
        for _ in range(3):
            self.complete()
        self.assertTrue(self.state.due())
        self.complete("judge")
        for _ in range(2):
            self.complete()
        s = self.state = model.State(self.db)
        self.assertTrue(h.due(s))
        self.assertEqual(guidance.advice(self.db, s)["action"], "human-calibration")
        old = self.db.tip
        self.assertRaises(ValueError, self.complete)
        self.assertEqual(old, self.db.tip)
        pack = h.expose(self.db, s)
        markup = (self.root / h.PAGE).read_bytes()
        self.assertNotIn(b"cases/", markup)
        self.assertNotIn(b"R0008", markup)
        self.assertEqual(len(pack["keys"]), 10)
        bad = answer(pack)
        bad["answers"].pop("H003")
        self.assertRaises(ValueError, h.submit, self.db, s, bad)
        bad = answer(pack)
        sham = next(k for k, v in pack["keys"].items() if v.get("identical"))
        bad["answers"][sham]["vote"] = "L"
        self.assertRaises(ValueError, h.submit, self.db, s, bad)
        self.assertEqual(old, self.db.tip)
        result = h.submit(self.db, s, answer(pack))
        self.assertEqual(result["counts"], {"B": 8})
        self.assertEqual(len(result["disagree"]), 8)
        self.assertTrue(s.due())
        self.assertFalse(h.due(s))
        self.assertRaises(ValueError, h.submit, self.db, s, answer(pack))
        for _ in range(5):
            self.complete()
        s = model.State(self.db)
        self.assertTrue(h.due(s))
        self.assertRaises(ValueError, h.submit, self.db, s, answer(pack))
        next_pack = h.expose(self.db, s)
        h.submit(self.db, s, answer(next_pack))
        h.verify(self.db, model.State(self.db))
        self.assertEqual(s.digest()["calibration"]["next_round"], 15)

    def test_deduplicates_by_family_and_avoids_seen(self):
        pool = [dict(id=i, images=[str(i), "a"], family=i % 3, priority=i % 2) for i in range(8)]
        chosen = h.pick(pool, 8, "trial", set())
        self.assertEqual(len(chosen), 3)
        avoid = {model.fingerprint(sorted(c["images"])) for c in chosen}
        self.assertEqual(h.pick(chosen, 8, "trial", avoid), [])
        # Duplicated exact pictures are not counted a second time.
        self.assertTrue(all(v["priority"] == 0 for v in chosen))

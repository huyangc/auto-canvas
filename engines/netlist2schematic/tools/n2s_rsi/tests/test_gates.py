"""Counter-examples for self-confirmation, abstention bias, population and budget drift."""

from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from n2s_judge import aggregate
from n2s_judge.release import read
from n2s_rsi import evidence, gates, model as m, reading, storage


def judged(k, target, a, b):
    return dict(
        id=str(k),
        family=f"family-{k}",
        target=target,
        current_judge_decision=a,
        current_judge_direction=a,
        proposed_decision=b,
        proposed_direction=b,
    )


def review(n):
    return {
        "agreement": {k: {"same": n} for k in ("AB", "AC", "BC")},
        **{who: dict(identical=1, identical_tie=1, repeats=2, stable=2) for who in "ABC"},
    }


def study_rows(n=30):
    item = dict(axes={k: 30 for k in aggregate.AXES}, metrics={k: 5 for k in aggregate.METRICS})
    verdict = dict(decision="B", delta=2, strong=None, reasons=[], contributions={"trace": 2})
    return [
        dict(
            status="paired",
            id=str(i),
            same=False,
            n=8,
            comparison=deepcopy(verdict),
            A=item,
            B=item,
            family=str(i),
        )
        for i in range(n)
    ]


def run_screen(rows, mult=1):
    both = {"A": {"seconds": 1, "status": "ok"}, "B": {"seconds": mult, "status": "ok"}}
    return gates.algorithm_screen(
        rows, [both] * len(rows), read(m.CONFIG), {r["id"]: "data" for r in rows}
    )


class Gates(unittest.TestCase):
    policy = read(m.CONFIG)

    def test_unavailable_and_missing_are_not_wins(self):
        rows = study_rows()
        self.assertFalse(run_screen(rows)["reasons"])
        self.assertIn("runtime_regression", run_screen(rows, 1.25)["reasons"])
        rows[0] = dict(id="0", n=8, status="bus")
        self.assertIn("incomplete_or_invalid_delivery", run_screen(rows)["reasons"])
        self.assertIn("incomplete_or_invalid_delivery", run_screen(rows[:1])["reasons"])
        for v in rows[1:]:
            v["comparison"]["decision"] = None
        self.assertIn("low_decision_coverage", run_screen(rows)["reasons"])

    def test_family_repetition_cannot_promote(self):
        trial = study_rows()
        for v in trial:
            v.update(family="one")
        self.assertEqual(run_screen(trial)["affected"], 1)
        self.assertIn("too_few_changed_families", run_screen(trial)["reasons"])

    def test_shared_panel_may_not_be_counted_twice(self):
        p = [judged(i, "B", "A", "B") for i in range(8)]
        self.assertRaises(ValueError, gates.judge_screen, {"C": p, "field": p}, self.policy)
        q = gates.judge_screen({"C": p[:2], "field": p[2:]}, self.policy)
        self.assertEqual(q["net_gain"], 16)
        self.assertFalse(q["independent"])

    def test_only_keeping_easy_questions_fails(self):
        rows = [judged(i, "B", "A" if i < 9 else "B", None if i < 9 else "B") for i in range(30)]
        v = gates.judge_screen({"field": rows[:17], "C": rows[17:]}, self.policy)
        self.assertGreater(v["net_gain"], 0)
        self.assertIn("reduced_coverage.field", v["reasons"])

    def test_visual_sign_reversal_blocks_numerical_gain(self):
        rows = [judged(i, "B" if i < 26 else "A", None if i < 26 else "A", "A") for i in range(30)]
        q = gates.review_stats(rows, review(30), "AI", "algorithm", self.policy)
        self.assertIn("visual_algorithm_conflict", q["reasons"])
        self.assertEqual(q["comparison"]["current"]["agreement"], 1)

    def test_unreliable_reader_or_fixture(self):
        rows = [judged(i, "B", "B", "B") for i in range(30)]
        self.assertFalse(
            gates.review_stats(rows, review(30), "AI", "algorithm", self.policy)["reasons"]
        )
        check = review(30)
        check["A"]["identical_tie"] = 0
        check["B"]["stable"] = 1
        self.assertIn(
            "identity_control.A",
            gates.review_stats(rows, check, "AI", "algorithm", self.policy)["reasons"],
        )
        self.assertIn(
            "reversal_control.B",
            gates.review_stats(rows, check, "AI", "algorithm", self.policy)["reasons"],
        )
        self.assertIn(
            "fixture_only",
            gates.review_stats(rows, review(30), "fixture", "algorithm", self.policy)["reasons"],
        )

    def test_confirmation_requires_new_evidence(self):
        rows = [judged(i, "B", "A" if i % 5 == 0 else "B", "B") for i in range(30)]
        self.assertFalse(gates.review_stats(rows, review(30), "human", "judge", self.policy)["reasons"])
        self.assertIn(
            "small_blind_sample",
            gates.review_stats(rows[:10], review(10), "AI", "judge", self.policy)["reasons"],
        )
        trial = dict(scope="full", phase="screened", screen={"reasons": []})
        self.assertEqual(gates.final_decision(trial)[0], "inconclusive")
        trial.update(scope="pilot")
        self.assertEqual(gates.final_decision(trial)[0], "pilot")

    def test_one_loop_at_a_time_and_rollback_keeps_exposure(self):
        with TemporaryDirectory() as tmp, storage.Ledger(Path(tmp).resolve(), new=True) as db:
            start = dict(judge=m.judge_ref("r31"), algorithm={"commit": "aaa"})
            db.record("init", dict(study=tmp, env=dict(policy=self.policy), initial=start))
            state = m.State(db)

            def start_judge():
                state.start(db, "judge", "full", "new hypothesis", m.judge_ref("r32"), [])
                state.write(db, "screen", summary={"reasons": []})
                state.write(db, "review", receipt={}, families=["never reuse"])

            start_judge()
            state.write(db, "reader", form="A", kind="AI")
            self.assertRaises(ValueError, state.write, db, "reader", form="A", kind="AI")
            self.assertRaises(ValueError, state.write, db, "reader", form="B", kind="human")
            state.write(db, "reader", form="B", kind="AI")
            self.assertRaises(ValueError, state.write, db, "votes", summary={})
            state.write(db, "reader", form="C", kind="AI")
            state.write(db, "votes", summary={"reasons": [], "kind": "AI", "miss": 2})
            state.write(db, "close", outcome="promoted", reasons=[])
            self.assertEqual(state.current["algorithm"], start["algorithm"])
            self.assertNotEqual(state.current["judge"], start["judge"])
            state.rollback(db, "break in the evidence")
            state = m.State(db)
            self.assertEqual(state.current, start)
            self.assertRaises(ValueError, start_judge)

    def test_masked_answer_contract(self):
        entries = {"a": {"images": ["abc", "def"]}}
        panel = {"keys": reading.forms(entries, "salt")}
        a = panel["keys"]["A"]
        b = panel["keys"]["B"]
        self.assertNotEqual(
            [v["swap"] for v in a.values() if not v.get("repeat") and not v.get("identical")],
            [v["swap"] for v in b.values() if not v.get("repeat") and not v.get("identical")],
        )
        data = dict(reader="A", formHash=m.fingerprint(a), answers={k: dict(vote="T") for k in a})
        self.assertNotEqual(
            m.fingerprint(a), m.fingerprint(reading.forms(entries, "another round")["A"])
        )
        self.assertEqual(len(reading.checked_answer(panel, data).splitlines()), len(a))
        self.assertRaises(ValueError, reading.checked_answer, panel, {**data, "reader": "B"})
        data["answers"]["A001"] = {"vote": "B"}
        self.assertRaises(ValueError, reading.checked_answer, panel, data)
        del data["answers"]["A001"]
        self.assertRaises(ValueError, reading.checked_answer, panel, data)

    def test_neutral_pair_choice_is_stable(self):
        items = {str(i): dict(pool=str(i % 3), n=i % 18 + 1) for i in range(100)}
        a = evidence.balanced(items, 12, "test")
        b = evidence.balanced(dict(reversed(list(items.items()))), 100, "test")
        self.assertEqual(a, b[:12])
        self.assertEqual(set(b), set(items))

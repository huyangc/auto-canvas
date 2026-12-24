"""The prospective rules and the previous journal deliberately use different contracts."""

from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from n2s_judge.evidence import digest
from n2s_judge.release import read
from n2s_rsi import admission, evidence, gates, guidance, model, reading, runtime, scoring, version_records, web
from n2s_rsi.tests.legacy import policy31
from n2s_rsi.tests.test_gates import judged, review, study_rows


class Rates(unittest.TestCase):
    policy = read(model.CONFIG)

    def trial(self, answers, scope="full"):
        rows = [judged(i, answer, "A", "A") for i, answer in enumerate(answers)]
        receipt = review(len(rows))
        receipt["A"].update(identical_tie=0, stable=0)
        receipt["agreement"]["AC"]["same"] = 0
        votes = gates.review_stats(rows, receipt, "AI", "algorithm", self.policy, scope=scope)
        return dict(scope=scope, axis="algorithm", phase="decision", votes=votes, reader_kind="AI",
                    protocol=self.policy["version"], admission=self.policy["algorithm"]["visual_admission"],
                    screen=dict(reasons=[], errors={}, warnings=["negative_family_net", "browser_sample_failed"]))

    def test_full_only_counts_decisive_majorities(self):
        for answers, verdict in ((["B", "B", "B", "A", "split", "U", "T"], "promoted"),
                                 ("B", "promoted"), ("BBBAA", "inconclusive"),
                                 ("TTUU", "inconclusive"), ("AAAA", "inconclusive")):
            trial = self.trial(answers)
            self.assertEqual(gates.final_decision(trial)[0], verdict)
        self.assertIsNone(self.trial("TU")["votes"]["win_rate"])
        self.assertEqual(self.trial("BBBATTUU")["votes"]["win_rate"], 0.75)

    def test_pilot_exact_boundary_and_independent_safety(self):
        for answers, ok in (("BBBAATUU", True), ("BA", False), ("B", True), ("UU", False)):
            trial = self.trial(answers, "pilot")
            trial["outcome"] = "pilot"
            self.assertEqual(gates.can_expand(trial), ok)
            trial["screen"]["errors"] = {"k": "audit_error"}
            self.assertFalse(gates.can_expand(trial))
        trial = self.trial("B")
        for reason in ("incomplete_or_invalid_delivery", "too_many_adverse_families",
                       "too_few_changed_families", "runtime_regression"):
            trial["screen"]["reasons"] = [reason]
            self.assertEqual(gates.final_decision(trial), ("rejected", [reason]))

    def test_judge_still_needs_independent_progress_without_stability_controls(self):
        rows = [judged(i, "B", "A" if i % 5 == 0 else "B", "B") for i in range(30)]
        receipt = review(30)
        receipt["A"]["stable"] = 0
        receipt["agreement"]["BC"]["same"] = 0
        self.assertEqual(gates.review_stats(rows, receipt, "AI", "judge", self.policy)["reasons"], [])
        for r in rows:
            r["current_judge_decision"] = r["current_judge_direction"] = "B"
        self.assertIn("no_confirmed_gain", gates.review_stats(rows, receipt, "AI", "judge",
                                                             self.policy)["reasons"])

    def test_maximum_decks(self):
        questions = {str(i): {"images": [str(i), str(i + 48)]} for i in range(48)}
        for axis in ("algorithm", "judge"):
            trial = dict(axis=axis, scope="full", policy=self.policy, protocol=self.policy["version"])
            forms = reading.forms(questions, "frozen", reading._controls(trial))
            self.assertEqual(sum(map(len, forms.values())), 144)
            for deck in forms.values():
                self.assertEqual(sum(item["swap"] for item in deck.values()), 24)
                self.assertEqual(len({q["id"] for q in deck.values()}), 48)
            self.assertNotEqual([v["id"] for v in forms["A"].values()], [v["id"] for v in forms["C"].values()])

    def test_signed_delta_across_native_and_replay(self):
        for delta, expected in ((1e-10, "B"), (-0.01, "A"), (0, "tie"), (None, "unknown")):
            old = dict(decision="unknown" if delta is None else "review", direction=None,
                       reasons=["scope"] if delta is None else ["small_difference"], delta=delta)
            with patch.object(scoring, "_compare", side_effect=lambda *a, **kw: deepcopy(old)):
                self.assertEqual(scoring.paired({}, {}, {}, policy=policy31()), old)
                native = scoring.paired({}, {}, {}, policy=self.policy)
                self.assertEqual(native["decision"], expected)
            replay = dict(current_judge_delta=delta, current_judge_decision=old["decision"],
                          current_judge_direction=None, current_judge_why=old["reasons"])
            with patch.object(scoring.replay, "coded", return_value=replay):
                row = scoring.coded("seen", {}, (), {"current_judge": {}}, policy=self.policy)
            self.assertEqual(row["current_judge_decision"], expected)
            self.assertEqual(row["current_judge_direction"], native["direction"])
        with self.assertRaises(ValueError):
            scoring._signed({"delta": float("nan")})


class History(unittest.TestCase):
    def setUp(self):
        self.policy = read(model.CONFIG)
        self.state = SimpleNamespace(policy=self.policy, study=None)
        self.rows = study_rows(12)
        self.items = {r["id"]: dict(n=8, pool="S") for r in self.rows}
        self.trial = dict(id="R0020", scope="full", cases=list(self.items), done=list(self.items),
                          meta={"timing": []}, policy=self.policy, axis="algorithm",
                          protocol=self.policy["version"], goal="example", phase="screened",
                          candidate={"commit": "next"}, before={"algorithm": {"basis": "R0017",
                          "native_basis": "R0015", "commit": "base"}})
        self.stored = {}
        self.db = Mock(objects={})
        self.db.read.side_effect = self.stored.__getitem__
        for row in self.rows:
            k = row["id"]
            row["A"] = dict(row["A"], svg="old" + k)
            row["B"] = dict(row["B"], svg="new" + k)
            self.stored["R0020/cases/" + k] = dict(row=row, duration={"B": dict(seconds=6, status="ok")})
            self.stored["R0015/cases/" + k] = dict(row=dict(id=k, B=row["A"]),
                                                   duration={"B": dict(seconds=5, status="ok")})

    def test_population_has_no_extra_solver_jobs(self):
        with patch.object(evidence, "cohorts", return_value=self.items):
            ids, timing = evidence.allowed_ids(self.state, None, "full")
            self.assertEqual((len(ids), timing), (12, []))
            self.state.policy = policy31()
            self.assertEqual(len(evidence.allowed_ids(self.state, None, "full")[1]), 10)

    def test_history_and_web_failure_do_not_require_new_baseline_or_online_replay(self):
        for err in (TimeoutError(), RuntimeError(), {"bad": True}):
            with patch.object(evidence, "cohorts", return_value=self.items), \
                    patch.object(web, "check_batch", side_effect=[err]) as batch:
                result = evidence.summary(self.db, self.state, self.trial, execute=True)
                self.trial["screen"] = result
                self.assertEqual(result, evidence.summary(self.db, self.state, self.trial, deep=True))
                batch.assert_called_once()
            self.assertEqual(result["reasons"], [])
            self.assertFalse(result["web"]["passed"])
            self.assertEqual(len(result["web"]["results"]), 3)
            self.assertIn("browser_sample_failed", result["warnings"])
            self.assertFalse(version_records.measure(self.trial)["web_passed"])
            self.assertFalse(guidance.report(self.trial)["web_passed"])
            self.assertEqual(result["timing"]["ratio"], 1.2)
            self.assertEqual(result["timing"]["history"]["mean"], 5)
            self.assertEqual(result["timing"]["current"]["p95"], 6)
            self.assertEqual(result["timing"]["n"], 12)

    def test_checkpoint_keeps_totals_and_web_signal_separate(self):
        times = [dict(A={"status": "ok", "seconds": 5}, B={"status": "ok", "seconds": 6})]
        metrics = dict(timing=runtime.summary(times), completed_cases=1,
                       web_passed=False, visual={"A": 6, "B": 33, "T": 5}, win_rate=33 / 39)
        rows = [dict(id="R0101", outcome="promoted", metrics=metrics)]
        current = dict(algorithm=dict(commit="f" * 40), judge=dict(version="R3.1", id="a" * 64))
        pages = version_records.checkpoint(1, rows, current)
        result = next(v for k, v in pages.items() if k.endswith(".md"))
        self.assertIn("5.000 | 6.000 | 33 / 6 | 84.6% | 未通过", result)

    def test_browser_negative_result_is_preserved(self):
        pick = web.selection(self.rows, self.policy["limits"])
        report = dict(mode="native-batch", source=digest(web.SCRIPT.read_bytes()),
                      results=[dict(id=k, engine=s, ok=False, phase="import") for k, s in pick])
        with patch.object(evidence, "cohorts", return_value=self.items), \
                patch.object(web, "check_batch", return_value=report):
            result = evidence.summary(self.db, self.state, self.trial, execute=True)
        self.assertEqual(result["web"], dict(report, passed=False))
        self.assertFalse(result["reasons"])

    def test_history_rejects_missing_time_wrong_drawing_or_slowdown(self):
        baseline = self.stored["R0015/cases/0"]
        with patch.object(evidence, "cohorts", return_value=self.items), \
                patch.object(web, "check_batch", side_effect=OSError):
            baseline["duration"]["B"]["seconds"] = 4
            result = evidence.summary(self.db, self.state, self.trial, execute=True)
            self.assertEqual(result["reasons"], ["runtime_regression"])
            del baseline["duration"]
            result = evidence.summary(self.db, self.state, self.trial, execute=True)
            self.assertIsNone(result["timing"]["ratio"])
            self.assertEqual(result["reasons"], ["missing_history_timing"])
            baseline["row"]["B"] = {"svg": "wrong"}
            with self.assertRaisesRegex(ValueError, "drawing changed"):
                evidence.summary(self.db, self.state, self.trial, execute=True)

    def test_initial_seed_and_study_timings(self):
        clock = [{"B": {"status": "ok", "seconds": 2}}]
        ref = self.trial["before"]["algorithm"]
        ref.pop("native_basis")
        ref["basis"] = "study"
        self.items["0"]["bound"] = dict(proof={"svg": "old0"}, params={"generation_seconds": 4})

        def compare():
            return runtime.summary(list(runtime.historical(
                self.db, self.trial, self.items, self.rows[:1], clock
            )))

        self.assertEqual(compare()["ratio"], 0.5)
        ref["basis"] = "seed"
        self.stored["seed/cases/0"] = self.stored["R0015/cases/0"]
        self.assertEqual(compare()["ratio"], 0.4)
        self.db.objects = {runtime.SEED_TIMES: "hash"}
        self.stored[runtime.SEED_TIMES] = {"0": 8}
        self.assertEqual(compare()["ratio"], 0.25)
        self.assertIsNone(runtime.summary(clock, pilot=True)["ratio"])

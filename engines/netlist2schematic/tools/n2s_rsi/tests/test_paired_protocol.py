"""Secondary judge study, including the cases that made side bias misleading."""

from copy import deepcopy
from types import SimpleNamespace
from unittest import TestCase
from n2s_judge.release import read
from n2s_rsi import gates, guidance, model, version_records
from n2s_rsi.tests.test_gates import judged, review


def label(i, truth, left, right):
    reverse = "B" if truth == "A" else "A"
    return judged(i, truth, truth if left else reverse, truth if right else reverse)


def samples(old=27, new=30, total=38):
    return [label(i, "AB"[i % 2], i < old, i < new) for i in range(total)]


def evaluate(items, policy=None):
    return gates.review_stats(items, review(len(items)), "AI", "judge",
                              policy or model.source_policy())


class Paired(TestCase):
    def test_paired_does_not_rewrite_the_old_rule(self):
        rows = samples()
        old = evaluate(rows, read(model.CONFIG))
        self.assertIn("insufficient_confirmation_agreement", old["reasons"])
        self.assertNotIn("paired_confirmation", old)
        new = evaluate(rows)
        self.assertEqual(new["reasons"], [])
        self.assertEqual(new["paired_confirmation"]["net_corrected"], 3)
        self.assertAlmostEqual(new["paired_confirmation"]["paired_exact_p"], 0.25)
        self.assertEqual(read(model.CONFIG)["judge"]["min_decision_agreement"], 0.80)
        for item in ("algorithm", "comparison", "limits", "visual"):
            self.assertEqual(read(model.CONFIG)[item], model.source_policy()[item])

    def test_seat_assignment_is_irrelevant_to_gate(self):
        rows = samples()
        original = evaluate(rows)
        for row in rows:
            for k in ("target", "current_judge_decision", "current_judge_direction",
                      "proposed_direction", "proposed_decision"):
                row[k] = {"A": "B", "B": "A"}[row[k]]
            result = evaluate(rows)
            self.assertEqual(result["paired_confirmation"], original["paired_confirmation"])
            self.assertEqual(result["reasons"], original["reasons"])

    def test_more_abstentions_or_forcing_ties_cannot_buy_a_pass(self):
        r = samples()
        for k in (35, 36, 37):
            r[k] = judged(k, "B", "A", "unknown")
        self.assertIn("reduced_coverage", evaluate(r)["reasons"])
        self.assertIn("more_mistakes", evaluate(samples() + [judged("t", "T", "tie", "B")])["reasons"])

    def test_more_answers_but_no_paired_improvement(self):
        items = samples(24, 24, 33)
        items.extend(judged(i, "B", "unknown", "B") for i in range(33, 40))
        counts = evaluate(items)
        self.assertGreater(counts["comparison"]["net_gain"], 3)
        self.assertIn("insufficient_paired_gain", counts["reasons"])

    def test_not_enough_information_or_not_better_than_chance(self):
        self.assertIn("small_blind_sample", evaluate(samples(16, 22, 23))["reasons"])
        self.assertIn("weak_common_agreement", evaluate(samples(15, 21))["reasons"])
        self.assertIn("no_confirmed_gain", evaluate(samples(29, 30))["reasons"])
        self.assertIn("more_mistakes", evaluate(samples(32, 30))["reasons"])
        unknown = [judged(i, "T", "tie", "tie") for i in range(48)]
        self.assertIsNone(evaluate(unknown)["paired_confirmation"]["wilson95"])
        self.assertIn("small_blind_sample", evaluate(unknown)["reasons"])

    def test_source_archive_and_report_exclude_raw_responses(self):
        from n2s_rsi import layout_profile, rubric
        j = model.judge_ref(rubric.spec(layout_profile.SOURCE))
        items = version_records.rule_file(j)
        self.assertEqual(len(items), 1)
        self.assertEqual(next(iter(items.values()))["spec"], j["spec"])
        screen = dict(primary_families=178, net_gain=3, controls={"control": 1})
        t = dict(id="R9998", candidate=j, before={}, meta={}, axis="judge", votes=evaluate(samples()),
                 reader_kind="AI", screen=screen, goal="trial", scope="full", phase="closed",
                 done=[], cases=[], policy=model.source_policy())
        for r in (version_records.measure(t), guidance.report(t)):
            self.assertEqual(r["paired_confirmation"]["net_corrected"], 3)
            self.assertNotIn("readers", r)
            self.assertNotIn("votes", r)


class Recommendation(TestCase):
    def test_independent_of_raw_scale_and_coverage(self):
        r = [dict(axis=a, priority=b) for a, b in (
            ("trace", 15.0), ("organization", 0.35), ("access", 0.07), ("order", 0))]
        self.assertEqual(guidance.recommend(r, 18, [])["axis"], "organization")
        self.assertEqual(guidance.recommend(r, 19, ["organization"])["axis"], "trace")
        self.assertEqual(guidance.recommend(r, 20, ["organization", "trace"])["axis"], "access")
        self.assertEqual(guidance.recommend([r[0], r[-1]], 18, [])["axis"], "trace")

    def test_recompute_priorities_for_the_same_accepted_engine_and_rollback(self):
        alg = dict(basis="R0019")
        current = dict(algorithm=alg, judge=dict(id="updated"))
        row = dict(after=deepcopy(current), axis="judge", policy=model.source_policy())
        state = SimpleNamespace(current=current, stack=["R0020"], runs={"R0020": row})
        data = {"R0019/diagnosis": {"a": 1}, "R0020/diagnosis": dict(judge="updated", basis="R0019")}
        db = SimpleNamespace(read=data.__getitem__)
        self.assertEqual(guidance.profile(db, state), data["R0020/diagnosis"])
        data["R0020/diagnosis"]["judge"] = "other"
        with self.assertRaisesRegex(ValueError, "stale"):
            guidance.profile(db, state)
        state.stack.clear()
        self.assertEqual(guidance.profile(db, state), data["R0019/diagnosis"])

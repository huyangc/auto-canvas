"""Offline end-to-end panels. Replace the network and the renderer, never record real votes."""

from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from n2s_judge.release import read
from n2s_judge.evidence import digest
from n2s_rsi.tests.legacy import policy31
from n2s_rsi import admission, controller, guidance, model, readers, reading, run, solver, storage, vision


def pair(n):
    pictures = [
        vision.drawing(detour).replace(b"R1", f"R{n}".encode()) for detour in (True, False)
    ]
    return dict(
        pictures=list(map(solver.encoded, pictures)),
        images=list(map(digest, pictures)),
        inputs=[dict(family=f"f{n}", stage="final")] * 2,
    )


def prediction(key, item, configs, *, policy=None):
    return dict(
        id=key,
        family=item["inputs"][0]["family"],
        current_judge_decision="A",
        proposed_decision="A",
        current_judge_direction="A",
        proposed_direction="A",
    )


def render(bundle, numbers, folder):
    for n in numbers:
        order = bundle["keys"][n[0]][n]
        (folder / (n + ".png")).write_bytes((" ".join(order["images"])).encode())


class Harness:
    def policy(self):
        return read(model.CONFIG)

    def setUp(self):
        s = self.stack = ExitStack()
        self.addCleanup(s.close)
        self.home = Path(s.enter_context(TemporaryDirectory())).resolve()
        self.db = s.enter_context(storage.Ledger(self.home, new=True))
        self.db.record(
            "init",
            dict(
                study=str(self.home),
                env=dict(policy=self.policy()),
                initial=dict(algorithm={"commit": "a"}, judge=model.judge_ref("r31")),
                api_home=str(self.home),
                transport=getattr(self, "transport", None),
            ),
        )
        self.state = model.State(self.db)
        s.enter_context(patch.object(run.dashboard, "snapshot"))
        s.enter_context(patch.object(readers, "pixels", render))
        s.enter_context(patch.object(reading, "predict", prediction))
        s.enter_context(patch.object(storage, "resources", return_value={"risks": []}))
        self.connect = s.enter_context(patch.object(vision, "connect", return_value=Mock()))
        self.creds = s.enter_context(patch.object(vision.credentials, "status", return_value={"configured": True}))
        self.count = 0
        self.ask = s.enter_context(patch.object(vision, "ask", side_effect=self.reply))

    def reply(self, image, *, channel):
        self.count += 1
        return (dict(vote="T", reason="same"), dict(
            response=digest(str(self.count).encode()), model=vision.MODEL,
            reasoning_effort=vision.EFFORT, input_tokens=15, output_tokens=3,
        ))

    def register(self, lane="algorithm", n=1, scope="pilot"):
        candidate = model.judge_ref("r32") if lane == "judge" else {"commit": "b", "source": "fake"}
        self.state.start(self.db, lane, scope, "exercise blind panels", candidate, [],
                         meta=dict(timing=[], experiment="test-registration"))
        self.state.write(self.db, "screen", summary=dict(
            reasons=[], paired=n, changed=n, errors={}, stats=dict(decision=dict(counts={"A": n})),
            timing=dict(ratio=1.0), net_gain=0, primary_families=1,
        ))
        pairs = [(str(k), pair(k + (100 if lane == "judge" else 0))) for k in range(n)]
        with patch.object(reading.evidence, "questions", return_value=iter(pairs)):
            self.assertTrue(reading.prepare(self.db, self.state))
        return self.state.active

    def drive(self, cmd="run"):
        run.step(self.db, self.state, SimpleNamespace(command=cmd))


class RatePanels(Harness, unittest.TestCase):
    def test_only_primary_questions_in_both_lanes(self):
        for axis, n, scope in (("algorithm", 1, "pilot"), ("algorithm", 2, "full"), ("judge", 24, "full")):
            trial = self.register(axis, n, scope)
            deck = reading.panel_for(self.db, trial)
            self.assertEqual(readers.plan(trial)["calls"], 3 * n)
            self.assertEqual(trial["review"]["controls"], 0)
            for who, form in deck["keys"].items():
                self.assertEqual(sorted(form), [f"{who}{i+1:03}" for i in range(n)])
                self.assertEqual({q["id"] for q in form.values()}, set(deck["questions"]))
            before = self.ask.call_count
            self.drive()
            self.assertEqual(self.ask.call_count - before, 3 * n)
            self.assertEqual({k[0] for k in trial["api"]}, set("ABC"))
            self.assertEqual({j["reasoning_effort"] for j in trial["api"].values()}, {"xhigh"})
            self.assertEqual(readers.plan(trial)["reasoning_effort"], "xhigh")
            with patch.dict(trial["api"]["A001"]["meta"], reasoning_effort="max"):
                with self.assertRaisesRegex(ValueError, "bad visual receipt"):
                    readers.verify(self.db, trial, deck, api_only=True)
            self.assertEqual(trial["votes"]["counts"], {"T": n})
            self.assertEqual(trial["outcome"], "pilot" if scope == "pilot" else "inconclusive")
            if axis == "algorithm":
                self.assertEqual(trial["votes"]["reasons"], ["no_decisive_pairs"])
            else:
                self.assertIn("small_blind_sample", trial["reasons"])
            self.state = model.State(self.db)
        self.assertEqual(len(self.state.spent), 24)

    def test_r0015_counts_pass_without_controls_even_if_quantitative_direction_differs(self):
        trial = self.register(n=44, scope="full")
        deck = reading.panel_for(self.db, trial)

        def answer(image, *, channel):
            k, = readers.plan(trial)["unknown"]
            entry = deck["keys"][k[0]][k]
            self.assertEqual(image.decode(), " ".join(entry["images"]))
            n = int(entry["id"])
            vote = "T" if n >= 39 else "L" if entry["left"] == int(n < 33) else "R"
            if k.startswith("C"):
                vote = "U"
            _, meta = self.reply(image, channel=channel)
            return dict(vote=vote, reason="offline"), meta

        self.ask.side_effect = answer
        with patch.object(controller, "verify_all") as check, patch.object(self.state, "compatible"), \
                patch.object(controller.evidence, "next_profile", return_value={}):
            self.drive()
            check.assert_called_once_with(self.db, self.state, deep=True, only=trial["id"])
        self.assertEqual(self.ask.call_count, 132)
        self.assertEqual(trial["votes"]["counts"], {"B": 33, "A": 6, "T": 5})
        self.assertAlmostEqual(trial["votes"]["win_rate"], 33 / 39)
        self.assertEqual(trial["outcome"], "promoted")
        self.assertEqual(model.State(self.db).current["algorithm"], trial["candidate"])
        self.assertEqual(admission.waiting(self.state), [])
        readers.verify(self.db, trial, deck, api_only=True)


class Panels(Harness, unittest.TestCase):
    def setUp(self):
        super().setUp()
        # Recreate the historical implementation for the legacy confirmation tests.
        self.stack.enter_context(patch.object(vision, "EFFORT", "max"))

    def policy(self):
        return policy31()

    def synthetic_panel(self, trial, misses):
        deck = reading.panel_for(self.db, trial)
        wrong = {
            k for who in "AB" for k in
            [q for q, item in deck["keys"][who].items() if item.get("repeat")][:misses]
        }

        def answer(image, *, channel):
            k, = readers.plan(trial)["unknown"]
            item = deck["keys"][k[0]][k]
            self.assertEqual(image.decode(), " ".join(item["images"]))
            n = int(item["id"])
            choice = "T"
            if not item.get("identical") and n < 39:
                choice = "L" if item["left"] == int(n < 33) else "R"
            if k in wrong:
                choice = "U"
            _, meta = self.reply(image, channel=channel)
            return dict(vote=choice, reason="offline"), meta

        self.ask.side_effect = answer
        self.drive()
        self.assertEqual(trial["votes"]["counts"], {"B": 33, "A": 6, "T": 5})
        self.assertEqual(trial["votes"]["readers"]["A"]["stable"], 10 - misses)
        readers.verify(self.db, trial, deck, api_only=True)
        return deck

    def begin_confirmation(self):
        t = self.register(n=44, scope="full")
        self.assertEqual(readers.plan(t)["calls"], 174)
        original = self.synthetic_panel(t, 3)
        self.assertEqual(t["outcome"], "candidate")
        self.assertEqual(self.state.current, t["before"])
        self.state = model.State(self.db)
        self.assertEqual(guidance.advice(self.db, self.state)["action"], "confirm-candidate")
        with patch.object(solver, "checkout_id", return_value=self.state.framework), \
                patch.object(solver, "engine_id", return_value="fake"):
            controller.confirm(self.db, self.state, t["id"])
        self.state = model.State(self.db)
        self.assertEqual(admission.waiting(self.state), [])
        self.assertEqual(solver.case_key(self.state.active, "x"), t["id"] + "/cases/x")
        return original

    def test_fresh_confirmation_same_pairs_no_generation_no_extra_round(self):
        deck = self.begin_confirmation()
        new = self.state.active
        self.assertEqual(new["scope"], "confirm")
        with patch.object(controller.evidence, "summary", return_value=self.state.runs["R0001"]["screen"]), \
                patch.object(reading.evidence, "questions", return_value=deck["questions"].items()):
            controller.step(self.db, self.state)
        with patch.object(controller, "verify_all") as verify, patch.object(self.state, "compatible"), \
                patch.object(controller.evidence, "next_profile", return_value={}):
            other = self.synthetic_panel(new, 2)
            verify.assert_called_once_with(self.db, self.state, deep=True, only=new["id"])
        self.assertEqual(other["questions"], deck["questions"])
        for who in "ABC":
            def order(panel):
                return [q["id"] for q in panel["keys"][who].values() if not q.get("repeat")]
            self.assertNotEqual(order(other), order(deck))
        self.assertEqual(self.ask.call_count, 348)
        self.assertEqual(new["outcome"], "promoted")
        self.state = model.State(self.db)
        self.assertEqual(self.state.current["algorithm"]["native_basis"], "R0001")
        self.assertEqual(self.state.completed, 1)
        self.assertEqual(self.state.digest()["calibration"]["algorithm_rounds"], 1)
        self.assertFalse(self.state.spent)
        self.state.rollback(self.db, "exercise rollback")
        self.assertEqual(admission.waiting(self.state), [])
        with self.assertRaises(ValueError):
            controller.confirm(self.db, self.state, "R0001")

    def test_replacing_a_pair_prevents_even_one_new_call_and_stop_consumes_attempt(self):
        deck = self.begin_confirmation()
        sample = list(deck["questions"].items())
        sample[0] = ("modified", pair(2000))
        with patch.object(controller.evidence, "summary", return_value=self.state.runs["R0001"]["screen"]), \
                patch.object(reading.evidence, "questions", return_value=sample), \
                self.assertRaisesRegex(ValueError, "confirmation pairs changed"):
            self.drive()
        self.assertEqual(self.ask.call_count, 174)
        self.state.write(self.db, "close", outcome="stopped", reasons=["cancelled"])
        self.assertEqual(admission.waiting(model.State(self.db)), [])

    def test_one_command_both_lanes_no_local_answer_substitution(self):
        for axis, n, scope, calls in (
            ("algorithm", 1, "pilot", 9),
            ("algorithm", 2, "full", 12),
            ("judge", 24, "full", 84),
        ):
            with self.subTest(lane=axis, scope=scope):
                # Distinct families on the confirmation side of the same ledger.
                t = self.register(axis, n, scope)
                self.assertEqual(guidance.advice(self.db, self.state)["action"], "run")
                for kind in ("AI", "human", "fixture"):
                    self.assertRaises(ValueError, reading.submit, self.db, self.state, {}, kind, "reader")
                self.assertRaises(ValueError, self.state.write, self.db, "reader", form="A", kind="AI")
                self.assertEqual(readers.run(self.db, self.state, t["id"], 0)["remaining"], calls)
                before = self.ask.call_count
                self.drive()
                self.assertEqual(self.ask.call_count - before, calls)
                self.assertIsNone(self.state.active)
                self.assertEqual(t["outcome"], "pilot" if scope == "pilot" else "inconclusive")
                self.assertEqual(t["raters"], list("ABC"))
                self.assertEqual(t["votes"]["counts"], {"T": n})
                self.assertFalse((self.home / "rounds").exists())
                bundle = reading.panel_for(self.db, t)
                readers.verify(self.db, t, bundle, api_only=True)
                self.drive()
                self.assertEqual(self.ask.call_count - before, calls)
                self.state = model.State(self.db)
        self.assertEqual(self.state.digest()["visual_readers"]["usage"]["input_tokens"], 105 * 15)
        self.assertEqual(len(self.state.spent), 24)

    def test_network_failure_never_retries_a_possibly_billed_question(self):
        t = self.register()
        self.ask.side_effect = [self.reply(None, channel=None), ValueError("lost receipt")]
        self.drive()
        self.state = model.State(self.db)
        self.assertTrue(self.state.paused)
        self.assertEqual(self.state.active["last_pause"], "api_unknown")
        self.assertEqual(guidance.advice(self.db, self.state)["api"]["unknown"], ["B001"])
        self.drive("resume")
        self.assertEqual(self.ask.call_count, 2)
        self.assertRaises(ValueError, readers.run, self.db, self.state, t["id"], 3, retry=["A001"])
        self.ask.side_effect = self.reply
        readers.run(self.db, self.state, t["id"], 1, retry=["B001"])
        self.drive()
        self.assertEqual(self.ask.call_count, 10)
        self.assertEqual(self.state.digest()["visual_readers"]["usage"]["unconfirmed_attempts"], 1)
        self.assertEqual(readers.usage(self.state.runs.values())["received"], 9)

    def test_quota_refusal_and_missing_secret_stop_until_resume(self):
        t = self.register()
        self.creds.return_value = {"configured": False}
        self.drive()
        self.assertTrue(self.state.paused)
        self.connect.assert_not_called()
        self.creds.return_value = {"configured": True}
        self.ask.side_effect = vision.Declined("HTTP 429")
        self.drive("resume")
        self.assertEqual(t["last_pause"], "api_declined")
        self.assertEqual(readers.plan(t)["unknown"], [])
        self.drive()
        self.ask.assert_called_once()
        self.ask.side_effect = self.reply
        self.drive("resume")
        self.assertIsNone(self.state.active)
        self.assertEqual(self.ask.call_count, 10)
        u = readers.usage([t])
        self.assertEqual((u["declined"], u["received"], u["unconfirmed_attempts"]), (1, 9, 0))

    def test_expired_budget_and_copied_lab_do_not_spend(self):
        self.register()
        with patch.dict(self.state.init, api_home="another lab"), self.assertRaises(ValueError):
            self.drive()
        readers.automatic(self.db, self.state, 0)
        self.assertTrue(self.state.paused)
        self.connect.assert_not_called()
        self.ask.assert_not_called()

    def test_rejected_judge_never_requests_votes(self):
        self.state.start(self.db, "judge", "full", "screen first", model.judge_ref("r32"), [])
        self.state.write(self.db, "screen", summary={"reasons": ["decline"]})
        self.drive()
        self.assertFalse(self.state.spent)
        self.ask.assert_not_called()
        self.connect.assert_not_called()

    def test_duplicate_receipt_blocks_finalization_and_does_not_change_the_baseline(self):
        t = self.register()
        self.ask.side_effect = None
        self.ask.return_value = self.reply(None, channel=None)
        self.drive()
        self.assertEqual(readers.plan(t)["unknown"], ["B001"])
        self.assertEqual(self.state.current, self.state.init["initial"])
        self.assertNotIn("votes", t)
        self.assertRaises(ValueError, controller.begin, self.db, self.state, "judge", "full", "skip pending")

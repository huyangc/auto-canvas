"""Tests deliberately do not contact an API and cannot produce a paid vote."""

from contextlib import ExitStack
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from n2s_judge.release import read
from n2s_rsi.tests.legacy import policy31, policy32
from n2s_rsi import model, reading, readers, storage, vision, gates


class VisualContracts(unittest.TestCase):
    def test_fresh_stateless_request(self):
        data = vision.payload(b"\x89PNG\r\n\x1a\nexample")
        self.assertFalse(data["store"])
        self.assertFalse(set(data) & {"previous_response_id", "conversation", "tools"})
        self.assertEqual(len(data["input"]), 1)
        self.assertNotIn("E001", json.dumps(data))
        self.assertRaises(ValueError, vision.payload, b"<svg/>")
        self.assertRaises(ValueError, vision.response, {"status": "incomplete"})

    def test_all_readers_request_astra_xhigh_without_live_calls(self):
        self.assertEqual(vision.READERS, "ABC")
        with patch.object(vision, "send") as send, patch.object(vision, "response"):
            for reader in vision.READERS:
                for demo in (False, True):
                    with self.subTest(reader=reader, synthetic=demo):
                        vision.ask(b"\x89PNG\r\n\x1a\n" + reader.encode(), demo=demo, channel=Mock())
                        _, path, body = send.call_args.args
                        self.assertEqual(path, "/v1/responses")
                        request = json.loads(body)
                        self.assertEqual(request["model"], "gpt-6.3-astra")
                        self.assertEqual(request["reasoning"], {"effort": "xhigh"})
                        self.assertEqual(request["max_output_tokens"], 4096 if demo else 8192)
                        self.assertFalse(request["store"])
            self.assertEqual(send.call_count, 6)

    def test_legacy_max_is_bound_to_the_original_policy(self):
        for policy in (policy31(), policy32()):
            trial = dict(policy=policy, review=dict(size=1, controls=0))
            self.assertEqual(readers.plan(trial)["reasoning_effort"], "max")
            self.assertNotEqual(vision.profile(policy), vision.profile())

    def test_bad_controls_cannot_win_by_majority(self):
        settings = policy31()
        row = dict(
            id="key",
            family="f",
            target="B",
            current_judge_decision="B",
            current_judge_direction="B",
            proposed_direction="B",
            proposed_decision="B",
        )
        receipt = {k: dict(identical=1, identical_tie=1, stable=1, repeats=1) for k in "ABC"}
        receipt.update(agreement={k: dict(same=1) for k in ("AB", "AC", "BC")})
        receipt["C"]["stable"] = 0
        receipt["agreement"]["AC"]["same"] = 0
        outcome = gates.review_stats([row], receipt, "AI", "algorithm", settings)
        self.assertIn("reversal_control.C", outcome["reasons"])
        self.assertIn("reader_disagreement", outcome["reasons"])
        self.assertFalse(gates.reliable(outcome))

    def test_resume_does_not_double_spend(self):
        with (
            TemporaryDirectory() as d,
            storage.Ledger(Path(d), new=True) as db,
            ExitStack() as stack,
        ):
            db.record(
                "init",
                dict(
                    study=d,
                    env=dict(policy=read(model.CONFIG)),
                    initial=dict(algorithm={"commit": "a"}, judge=model.judge_ref("r31")),
                ),
            )
            state = model.State(db)
            state.start(db, "algorithm", "pilot", "one test", {"commit": "b"}, [])
            state.write(db, "screen", summary={"reasons": []})
            trial = state.active
            questions = {str(i): dict(images=[f"a{i}", f"b{i}"]) for i in range(3)}
            bundle = dict(questions=questions, keys=reading.forms(questions, trial["seal"], False))
            state.write(
                db,
                "review",
                receipt=dict(size=3, controls=0, sealed=model.fingerprint(bundle)),
                families=["f"],
                evidence=dict(panel=bundle),
            )

            def render(bundle, numbers, folder):
                for n in numbers:
                    (folder / (n + ".png")).write_bytes(b"aaa")

            stack.enter_context(patch.object(readers, "pixels", render))
            stack.enter_context(
                patch.object(vision.credentials, "status", return_value={"configured": True})
            )
            stack.enter_context(patch.object(vision, "connect", return_value=Mock()))
            stack.enter_context(patch("n2s_rsi.storage.resources", return_value={"risks": []}))
            stack.enter_context(patch("n2s_rsi.controller.step"))

            def reply(n):
                return dict(vote="T", reason="same"), dict(
                    response=str(n), input_tokens=10, output_tokens=1
                )

            send = stack.enter_context(
                patch.object(
                    vision,
                    "ask",
                    side_effect=[
                        reply(1),
                        ValueError("unknown receipt"),
                        *[reply(i) for i in range(2, 10)],
                    ],
                )
            )
            plan = readers.run(db, state, "R0001", 0)
            self.assertEqual(plan["calls"], 9)
            self.assertEqual(plan["model"], "gpt-6.3-astra")
            self.assertEqual(plan["reasoning_effort"], "xhigh")
            self.assertEqual(plan["readers"], list("ABC"))
            self.assertEqual(plan["max_output_tokens"], 8192)
            send.assert_not_called()
            self.assertRaisesRegex(ValueError, "unknown receipt", readers.run, db, state, "R0001", 2)
            state = model.State(db)
            self.assertEqual(readers.plan(state.active)["unknown"], ["B001"])
            self.assertRaises(ValueError, readers.run, db, state, "R0001", 9)
            self.assertEqual(send.call_count, 2)
            job = state.active["api"]["B001"]
            with self.assertRaisesRegex(ValueError, "changed the blind request"):
                state.write(
                    db,
                    "api_start",
                    number="B001",
                    retry=True,
                    pixels="changed",
                    model=job["model"],
                    prompt=job["prompt"],
                )
            with self.assertRaisesRegex(ValueError, "changed the blind request"):
                state.write(
                    db,
                    "api_start",
                    number="B001",
                    retry=True,
                    pixels=job["pixels"],
                    prompt=job["prompt"],
                    model=job["model"],
                    reasoning_effort="low",
                    max_output_tokens=job["max_output_tokens"],
                )
            self.assertEqual(send.call_count, 2)
            self.assertEqual(readers.run(db, state, "R0001", 2, retry=["B001"])["completed"], 3)
            state = model.State(db)
            self.assertEqual(readers.run(db, state, "R0001", 6)["remaining"], 0)
            self.assertEqual(state.active["raters"], list("ABC"))
            self.assertEqual(send.call_count, 10)
            readers.verify(db, state.active, bundle)
            for job in state.active["api"].values():
                self.assertEqual(job["model"], "gpt-6.3-astra")
                self.assertEqual(job["reasoning_effort"], "xhigh")
            with patch.dict(job, {"reasoning_effort": "low"}):
                self.assertRaisesRegex(
                    ValueError, "implementation changed", readers.verify, db, state.active, bundle
                )
            self.assertEqual(len(list(db.home.glob("n2s-pixels-*"))), 0)

    def test_answer_validation_and_identity(self):
        raw = dict(
            status="completed",
            id="opaque",
            model=vision.MODEL,
            output=[
                dict(
                    type="message",
                    content=[dict(type="output_text", text='{"vote":"L","reason":"clear"}')],
                )
            ],
        )
        self.assertEqual(vision.response(raw)[0]["vote"], "L")
        receipt = vision.response(dict(raw, reasoning={"effort": "xhigh"}))[1]
        self.assertEqual(receipt["reasoning_effort"], "xhigh")
        self.assertRaisesRegex(
            ValueError,
            "unexpected reasoning effort",
            vision.response,
            dict(raw, reasoning={"effort": "max"}),
        )
        self.assertRaisesRegex(
            ValueError, "unexpected visual model", vision.response, dict(raw, model="unexpected")
        )
        raw["output"][0]["content"][0]["text"] = '{"vote":"X","reason":"clear"}'
        self.assertRaises(ValueError, vision.response, raw)
        panel = reading.forms(
            {str(i): dict(images=[str(i) + "a", str(i) + "b"]) for i in range(15)}, "a"
        )
        self.assertEqual(set(panel), set("ABC"))
        order = lambda k: [t["id"] for t in panel[k].values()]
        self.assertNotEqual(order("A"), order("C"))
        self.assertEqual(len(set(order("C"))), 15)

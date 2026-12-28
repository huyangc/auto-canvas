"""Exercise the real handoff and journal, with synthetic image bytes and offline votes."""

from contextlib import contextmanager
import os
from unittest import TestCase
from unittest.mock import patch

from n2s_judge.evidence import digest, packed
from n2s_judge.release import read
from n2s_rsi import codex_ballot as ballot, codex_packets as packets, codex_readers as native
from n2s_rsi import controller, guidance, model, protocol, readers, reading, run, storage
from n2s_rsi.tests.test_api_panels import Harness


SESSION = "synthetic-session-0001"


class Native(Harness, TestCase):
    transport = model.CODEX_TRANSPORT

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.dict(os.environ, CODEX_SESSION_ID=SESSION, CODEX_THREAD_ID=SESSION))
        self.worker_number = 0
        self.trial = None

    def begin(self, *args, **kwargs):
        self.trial = self.register(*args, **kwargs)
        self.drive()
        self.assertEqual(self.trial["reader_mode"], model.CODEX)
        self.assertEqual(guidance.advice(self.db, self.state)["action"], "codex-dispatch")

    def dispatch(self, **kw):
        result = native.dispatch(self.db, self.state, self.trial["id"], **kw)
        self.assertEqual(result["action"], "spawn-independent-readers")
        for task in result["tasks"]:
            self.assertEqual((task["model"], task["reasoning_effort"], task["fork_turns"]),
                             ("gpt-6.3-astra", "xhigh", "none"))
        self.assertEqual(guidance.advice(self.db, self.state)["action"], "codex-wait")
        return self.trial["codex_wave"]

    def reload(self):
        self.state = model.State(self.db)
        self.trial = self.state.runs[self.trial["id"]]

    @contextmanager
    def worker(self, thread=None):
        self.worker_number += 1
        with patch.dict(os.environ, CODEX_THREAD_ID=thread or f"synthetic-worker-{self.worker_number}"):
            yield

    def send(self, pack, rows=None, thread=None):
        where = packets.location(self.home, pack)
        with self.worker(thread):
            return ballot.submit(where, rows or [[i+1, "T", "两图可读性相当"] for i in range(len(pack["slots"]))])

    def check_no_paid(self):
        self.connect.assert_not_called()
        self.ask.assert_not_called()
        self.creds.assert_not_called()
        info = self.state.digest()["visual_readers"]
        self.assertEqual(info["mode"], "codex-subagent")
        self.assertEqual(info["automatic_retry"], "off")
        self.assertEqual(info["usage"]["attempted"], 0)

    def test_both_lanes_same_three_seats_new_threads_every_batch(self):
        for axis, n, scope in (("algorithm", 2, "pilot"), ("judge", 24, "full")):
            self.begin(axis, n, scope)
            self.assertEqual(guidance.advice(self.db, self.state)["purpose"],
                             "algorithm-review" if axis == "algorithm" else "independent-validation")
            waves = 0
            while self.state.active:
                packets_by_seat = self.dispatch()
                self.assertEqual(set(packets_by_seat), set("ABC"))
                for p in packets_by_seat.values():
                    self.send(p)
                self.drive()
                self.reload()
                waves += 1
                self.assertLess(waves, 5)
            self.assertEqual(native.usage([self.trial]), dict(received=3*n, threads=3*waves))
            self.assertEqual(self.trial["votes"]["counts"], {"T": n})
            self.assertEqual(self.trial["outcome"], "pilot" if axis == "algorithm" else "inconclusive")
            deck = reading.panel_for(self.db, self.trial)
            readers.verify(self.db, self.trial, deck, api_only=True)
            self.assertFalse(list(self.home.glob("mask-*")))
            self.assertNotIn("api", self.trial)
            self.assertEqual(guidance.report(self.trial)["reader_mode"], model.CODEX)
        self.assertEqual(len(self.state.spent), 24)
        self.assertEqual(len(self.state.codex_threads), 12)
        self.check_no_paid()

    def test_delivery_has_only_neutral_images_and_blind_instructions(self):
        self.begin(n=4)
        group = self.dispatch()
        for p in group.values():
            folder = packets.location(self.home, p)
            self.assertEqual(set(f.name for f in folder.iterdir()),
                             {"instructions.txt", "send.py", "card.json", "01.png", "02.png", "03.png", "04.png"})
            data = read(folder / "card.json")
            self.assertEqual(set(data), {"images", "session", "ticket"})
            self.assertEqual(data["images"], [digest((folder / f"{i:02}.png").read_bytes()) for i in range(1, 5)])
            text = (folder / "instructions.txt").read_text(encoding="utf8")
            self.assertNotIn(self.trial["id"], text)
            self.assertNotIn(self.trial["goal"], text)
            self.assertNotIn(SESSION, packed(data).decode())
            self.assertNotIn("prediction", text)
        self.assertRaises(ValueError, self.dispatch)
        self.check_no_paid()

    def test_partial_receipts_pause_resume_and_reissue_only_missing(self):
        self.begin(n=3)
        wave = self.dispatch()
        self.send(wave["A"])
        self.send(wave["B"], [[2, "R", "右图主支路较清晰"]])
        controller.suspend(self.db, self.state, "operator pause")
        self.reload()
        self.drive()
        self.assertEqual(native.plan(self.trial)["completed"], 0)
        self.drive("resume")
        self.reload()
        self.assertEqual(native.plan(self.trial)["completed"], 4)
        self.assertFalse(self.trial["raters"])
        self.assertEqual(native.plan(self.trial)["outstanding"], {"A": 0, "B": 2, "C": 3})
        self.drive()
        self.assertEqual(native.plan(self.trial)["completed"], 4)
        original = self.db.read(self.trial["id"] + "/codex/B002")
        with patch.dict(os.environ, CODEX_THREAD_ID="fresh-session-0002", CODEX_SESSION_ID="fresh-session-0002"):
            with patch.object(readers, "pixels", side_effect=AssertionError("must reuse original PNG")):
                remaining = self.dispatch(replace=True)
            self.assertEqual(set(remaining), {"B", "C"})
            self.assertEqual(remaining["B"]["slots"], ["B001", "B003"])
            self.assertEqual(remaining["B"]["images"], wave["B"]["images"][::2])
            self.assertFalse(packets.location(self.home, wave["A"]).exists())
            for pack in remaining.values():
                self.send(pack)
            self.drive()
        self.reload()
        self.assertEqual(self.db.read(self.trial["id"] + "/answer-B")["reply"]["answers"]["B002"], original)
        self.assertEqual(self.trial["phase"], "closed")
        self.check_no_paid()

    def test_same_thread_reused_across_seats_is_rejected_before_any_commit(self):
        self.begin(n=1)
        wave = self.dispatch()
        for pack in wave.values():
            self.send(pack, thread="shared-worker-0001")
        self.assertRaises(ValueError, self.drive)
        self.reload()
        self.assertFalse(self.trial.get("codex"))
        self.assertFalse(self.trial["raters"])
        self.check_no_paid()

    def test_parent_wrong_session_and_manual_inputs_rejected(self):
        self.begin(n=1)
        pack = self.dispatch()["A"]
        folder = packets.location(self.home, pack)
        rows = [[1, "T", "equal"]]
        self.assertRaises(ValueError, ballot.submit, folder, rows)
        with patch.dict(os.environ, CODEX_SESSION_ID="foreign-session-0001"):
            self.assertRaises(ValueError, self.send, pack)
        self.assertRaises(ValueError, reading.submit, self.db, self.state, {}, "AI", "parent")
        self.assertRaises(ValueError, self.state.write, self.db, "reader", form="A", kind="AI", channel=packets.MODE)
        self.assertRaises(ValueError, self.state.write, self.db, "api_start", number="A001")
        self.assertRaises(ValueError, readers.run, self.db, self.state, self.trial["id"], 1)
        self.assertRaises(ValueError, readers.collect, self.db, self.state, "A001", b"", persistent=True,
                          pause=lambda: False)
        self.assertEqual(readers.run(self.db, self.state, self.trial["id"], 0)["mode"], packets.MODE)
        self.check_no_paid()

    def test_wrong_image_receipt_or_packet_and_inconsistent_worker_fail_closed(self):
        self.begin(n=2)
        wave = self.dispatch()
        p = wave["A"]
        folder = packets.location(self.home, p)
        image = folder / "01.png"
        original = image.read_bytes()
        image.write_bytes(b"substitute")
        self.assertRaises(ValueError, self.send, p)
        self.assertRaises(ValueError, self.drive)
        image.write_bytes(original)
        self.send(p, [[1, "L", "left"]])
        self.assertRaises(ValueError, self.send, p, [[1, "T", "repeat"]])
        reply = folder / "01.vote"
        body = read(reply)
        for change in (dict(index=2), dict(ticket=wave["B"]["ticket"]), dict(thread=p["session"]),
                       dict(answer={"vote": "L", "reason": ""}), dict(image="0"*64), dict(other=True)):
            reply.write_bytes(packed(dict(body, **change)))
            self.assertRaises(ValueError, self.drive)
        reply.write_bytes(packed(body))
        self.send(p, [[2, "T", "next"]])
        self.assertRaises(ValueError, self.drive)
        self.assertFalse(self.trial.get("codex"))
        self.check_no_paid()

    def test_no_dispatch_outside_codex_original_lab_and_after_pause(self):
        self.begin()
        with patch.dict(os.environ, CODEX_SESSION_ID="", CODEX_THREAD_ID=""):
            self.assertRaises(ValueError, self.dispatch)
        with patch.dict(self.state.init, api_home=str(self.home.parent)):
            self.assertRaises(ValueError, self.dispatch)
        with patch.object(storage, "resources", return_value={"risks": ["memory"]}):
            self.assertRaises(ValueError, self.dispatch)
        controller.request_pause(self.home, self.state, "requested stop")
        self.assertRaises(ValueError, self.dispatch)
        self.assertFalse(list(self.home.glob("mask-*")))
        self.check_no_paid()

    def test_explicit_api_only_at_registration(self):
        self.state.start(self.db, "algorithm", "pilot", "opted in to api", dict(commit="test"), [],
                         meta=dict(timing=[], experiment="testing"), reader_mode="api")
        self.state.write(self.db, "screen", summary=dict(reasons=[], paired=1, changed=1, errors={},
                         stats=dict(decision=dict(counts={"A": 1})), timing=dict(ratio=1)))
        from n2s_rsi.tests.test_api_panels import pair
        with patch.object(reading.evidence, "questions", return_value=[("0", pair(1))]):
            reading.prepare(self.db, self.state)
        self.trial = self.state.active
        self.assertRaises(ValueError, self.dispatch)
        self.assertEqual(readers.status(self.state)["mode"], "api")
        self.assertRaises(ValueError, self.state.write, self.db, "codex_issue", packs={})
        self.drive()
        self.reload()
        self.assertEqual(self.ask.call_count, 3)
        self.assertEqual(readers.status(self.state)["mode"], packets.MODE)
        self.assertRaises(ValueError, self.state.check_mode,
                          dict(meta=dict(from_pilot=self.trial["id"]), reader_mode=packets.MODE))

    def test_native_provenance_is_audited_again_on_promotion(self):
        self.begin(n=10, scope="full")
        deck = reading.panel_for(self.db, self.trial)
        for seat, pack in self.dispatch().items():
            order = deck["keys"][seat]
            rows = [[i, "L" if order[n]["left"] == 1 else "R", "clear"] for i, n in enumerate(pack["slots"], 1)]
            self.send(pack, rows)
        with patch.object(controller, "verify_all") as audit, patch.object(self.state, "compatible"), \
                patch.object(controller.evidence, "next_profile", return_value={}):
            self.drive()
            audit.assert_called_once_with(self.db, self.state, deep=True, only=self.trial["id"])
        self.reload()
        self.assertEqual(self.trial["outcome"], "promoted")
        self.assertEqual(self.state.completed, 1)
        self.assertEqual(self.trial["votes"]["win_rate"], 1)
        with patch.dict(self.trial["codex"]["A001"], answer="0" * 64):
            self.assertRaises(ValueError, readers.verify, self.db, self.trial, deck, api_only=True)
        self.check_no_paid()

    def test_only_missing_votes_are_retired_after_session_loss(self):
        self.begin(n=2)
        first = self.dispatch()
        self.send(first["A"])
        self.reload()
        next_wave = self.dispatch(replace=True)
        self.assertEqual(set(next_wave), {"B", "C"})
        self.assertFalse(set(p["ticket"] for p in first.values()) &
                         set(p["ticket"] for p in next_wave.values()))
        self.assertRaises(ValueError, self.state.write, self.db, "codex_received", number="B001",
                          ticket=first["B"]["ticket"], thread="f"*64,
                          image=first["B"]["images"][0], answer="f"*64)
        for p in next_wave.values():
            self.send(p)
        self.drive()
        self.reload()
        self.assertEqual(len(self.trial["codex"]), 6)
        self.check_no_paid()

    def test_incomplete_worker_cannot_be_reused_or_switch_transport(self):
        self.begin(n=11)
        wave = self.dispatch()
        for seat, p in wave.items():
            self.send(p, thread="constant-worker-" + seat)
        self.drive()
        self.reload()
        self.assertEqual(self.trial["phase"], "reading")
        remaining = self.dispatch()
        self.send(remaining["A"], thread="constant-worker-A")
        self.assertRaises(ValueError, self.drive)
        self.assertEqual(native.plan(self.trial)["completed"], 30)
        self.assertRaises(ValueError, self.state.write, self.db, "api_start", number="A011")
        self.check_no_paid()

    def test_transition_preserves_review_and_calibration_clocks(self):
        prior = dict(self.state.init, framework=protocol.GT[0], gt_review=model.GT_REVIEW,
                     transport=model.RETRY_TRANSPORT, env=dict(self.state.env, tool=protocol.GT[1]))
        obj = type("DB", (), dict(events=[dict(op="init", data=prior)], tip="before"))
        state = model.State(obj)
        state.completed = state.reviewed_at = 14
        before = state.review_clock()
        data = dict(transport=model.CODEX_TRANSPORT, from_tip=obj.tip,
                    contract=model.fingerprint(state.env), framework="a"*40,
                    tool=model.source_id(), policy=state.policy)
        event = dict(op="protocol", prev=obj.tip, data=data)
        for change in (dict(transport="unknown"), dict(policy={}), dict(tool="x"), dict(gt_review="extra")):
            self.assertRaises(ValueError, state.apply, dict(event, data=dict(data, **change)))
        for attr, value in (("active", {"id": "test"}), ("paused", True), ("gt_plan", {"id": "open"}),
                            ("gt_review", None), ("framework", "b"*40), ("completed", 15)):
            with patch.object(state, attr, value):
                self.assertRaises(ValueError, state.apply, event)
        state.apply(event)
        self.assertEqual(state.review_clock(), before)
        self.assertEqual(state.completed, 14)
        self.assertTrue(state.codex_enabled)
        self.assertRaises(ValueError, state.apply, event)
        self.assertTrue(run.parser().parse_args(["init", "--study", ".", "--codex-subagents"]).codex_subagents)
        self.assertTrue(run.parser().parse_args(["codex-dispatch", "--round", "R0001",
                                                "--replace-unfinished"]).replace_unfinished)

    def test_missing_mode_cannot_fall_back_to_paid_calls(self):
        self.begin()
        self.trial.pop("reader_mode")
        self.assertRaises(ValueError, self.drive)
        self.assertRaises(ValueError, readers.run, self.db, self.state, self.trial["id"], 2)
        self.check_no_paid()

    def test_replacement_never_adds_unissued_cards_or_loses_a_late_answer(self):
        self.begin(n=12)
        first = self.dispatch()
        for seat in "AB":
            self.send(first[seat])
        self.send(first["C"], [[i, "U", "看不清"] for i in range(1, 10)], thread="synthetic-early")
        self.drive()
        with patch.object(packets, "build", side_effect=OSError("disk")):
            self.assertRaises(OSError, self.dispatch, replace=True)
        self.reload()
        self.assertEqual(native.plan(self.trial)["completed"], 29)
        self.assertEqual(self.trial["codex_wave"], first)
        self.assertRaises(ValueError, self.state.write, self.db, "codex_retire")
        self.send(first["C"], [[10, "T", "一样"]], thread="synthetic-early")
        result = native.dispatch(self.db, self.state, self.trial["id"], replace=True)
        self.assertEqual(result, {"tasks": [], "action": "run"})
        self.assertEqual(native.plan(self.trial)["completed"], 30)
        self.assertEqual({k: p["slots"] for k, p in self.dispatch().items()},
                         {s: [s + "011", s + "012"] for s in "ABC"})
        self.check_no_paid()

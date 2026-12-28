"""Simulated faults only. The clock, network and image renderer are offline."""

from contextlib import redirect_stderr
from io import StringIO
from unittest import TestCase
from unittest.mock import Mock, patch

from n2s_rsi import controller, guidance, model, readers, storage, vision
from n2s_rsi.tests.test_api_panels import Harness


class RetryPanels(Harness, TestCase):
    transport = model.RETRY_TRANSPORT

    def setUp(self):
        super().setUp()
        self.now = 0
        self.stack.enter_context(redirect_stderr(StringIO()))
        self.stack.enter_context(patch.object(readers, "monotonic", lambda: self.now))
        self.sleep = self.stack.enter_context(patch.object(readers, "sleep", side_effect=self.tick))

    def tick(self, seconds):
        self.assertGreater(seconds, 0)
        self.assertLessEqual(seconds, 2)
        self.now += seconds
        self.assertLess(self.now, 20000, "unexpected infinite loop")

    def test_recovers_after_many_failures_on_both_lanes(self):
        for lane, n, scope in (("algorithm", 2, "full"), ("judge", 24, "full")):
            t = self.register(lane, n, scope)
            before = self.now
            self.ask.reset_mock()
            self.ask.side_effect = [
                self.reply(None, channel=None),
                *[TimeoutError("lost") for _ in range(10)],
                vision.Declined("HTTP 429", 370),
                vision.RequestFailure("HTTP 503"),
                *[self.reply(None, channel=None) for _ in range(3 * n - 1)],
            ]
            self.drive()
            self.assertIsNone(self.state.active)
            self.assertEqual(self.now - before, sum([5, 10, 20, 40, 80, 160] + [300] * 5 + [370]))
            self.assertEqual(t["api"]["A001"]["attempt"], 1)
            self.assertEqual(t["api"]["B001"]["attempt"], 13)
            self.assertEqual(self.ask.call_count, 3 * n + 12)
            self.assertEqual(len({c.args[0] for c in self.ask.call_args_list[1:14]}), 1)
            u = readers.usage([t])
            self.assertEqual((u["received"], u["unconfirmed_attempts"], u["declined"]), (3 * n, 11, 1))
            self.state = model.State(self.db)
            self.assertTrue(self.state.retry_enabled)

    def test_restart_finishes_pending_first_and_never_revotes(self):
        t = self.register()
        self.ask.side_effect = [self.reply(None, channel=None), KeyboardInterrupt()]
        with self.assertRaises(KeyboardInterrupt):
            self.drive()
        self.state = model.State(self.db)
        advice = guidance.advice(self.db, self.state)
        self.assertEqual((advice["action"], advice["api"]["unknown"]), ("run", ["B001"]))
        controller.suspend(self.db, self.state, "api_unknown")
        self.state = model.State(self.db)
        self.assertEqual(guidance.advice(self.db, self.state)["action"], "resume")
        self.ask.side_effect = self.reply
        self.drive("resume")
        self.assertEqual(self.ask.call_args_list[1].args, self.ask.call_args_list[2].args)
        self.assertEqual(self.ask.call_count, 4)
        self.assertEqual(readers.usage(self.state.runs.values())["received"], 3)
        self.assertEqual(self.state.runs[t["id"]]["api"]["A001"]["attempt"], 1)

    def test_connect_wait_is_free_and_interruptible(self):
        t = self.register()
        self.connect.side_effect = [OSError()] * 8 + [Mock() for _ in range(3)]
        self.drive()
        self.assertEqual(self.connect.call_count, 11)
        self.assertEqual(readers.usage([t])["attempted"], 3)

    def test_pause_during_wait_is_respected_until_explicit_resume(self):
        t = self.register()
        self.ask.side_effect = OSError()
        self.sleep.side_effect = lambda _: controller.request_pause(self.home, self.state, "manual pause")
        self.drive()
        self.assertEqual(t["last_pause"], "manual pause")
        self.drive()
        self.assertEqual(self.ask.call_count, 1)
        self.assertFalse(list(self.home.glob("n2s-pixels-*")))
        self.ask.side_effect = self.reply
        self.drive("resume")
        self.assertEqual(self.ask.call_count, 4)
        self.assertFalse(self.state.active)

    def test_deadline_and_disk_stop_retry(self):
        t = self.register()
        self.ask.side_effect = TimeoutError()
        readers.automatic(self.db, self.state, 3)
        self.assertEqual(t["last_pause"], "time_slice")
        self.ask.assert_called_once()
        self.sleep.side_effect = lambda _: setattr(storage.resources, "return_value", {"risks": ["disk"]})
        self.drive("resume")
        self.assertEqual(t["last_pause"], "reader_resource_limit")
        self.assertEqual(self.ask.call_count, 2)

    def test_explicit_request_limit_still_applies(self):
        t = self.register()
        self.ask.side_effect = TimeoutError()
        result = readers.run(self.db, self.state, t["id"], 1)
        self.assertEqual(result["unknown"], ["A001"])
        self.ask.assert_called_once()
        self.sleep.assert_not_called()
        self.assertEqual(readers.run(self.db, self.state, t["id"], 0), result)
        self.ask.assert_called_once()

    def test_copied_lab_never_spends_and_missing_key_pauses(self):
        t = self.register()
        with patch.dict(self.state.init, api_home="copy"), self.assertRaisesRegex(ValueError, "copies"):
            self.drive()
        self.creds.return_value = {"configured": False}
        self.drive()
        self.assertEqual(t["last_pause"], "api_credential")
        self.connect.assert_not_called()
        self.ask.assert_not_called()
        self.sleep.assert_not_called()

    def test_duplicate_or_changed_identity_does_not_get_retried(self):
        t = self.register()
        same = self.reply(None, channel=None)
        self.ask.side_effect = [same, same]
        self.drive()
        self.assertEqual(t["last_pause"], "api_invalid_receipt")
        self.assertEqual(self.ask.call_count, 2)
        self.sleep.assert_not_called()
        self.assertEqual(readers.plan(t)["completed"], 1)

    def test_local_trust_failure_cannot_retry_or_leak_key(self):
        t = self.register()
        self.connect.side_effect = vision.IntegrityError("bad certificate")
        self.drive()
        self.assertEqual(t["last_pause"], "api_connection_config")
        self.ask.assert_not_called()
        self.sleep.assert_not_called()
        self.assertEqual(readers.usage([t])["attempted"], 0)


class ServiceFeedback(TestCase):
    def test_http_status_and_retry_after(self):
        for status, code, seconds, error, expected in (
            (429, "rate_limit_exceeded", "17", vision.Declined, 17),
            (429, "insufficient_quota", "3", vision.Declined, 300),
            (401, "invalid_api_key", None, vision.Declined, 300),
            (503, "server_error", "675", vision.RequestFailure, 675),
            (408, "timeout", "invalid", vision.RequestFailure, 0),
        ):
            channel = Mock()
            msg = channel.getresponse.return_value
            msg.status = status
            msg.getheader.return_value = seconds
            msg.read.return_value = ('{"error":{"code":"%s","message":"private"}}' % code).encode()
            with patch.object(vision.credentials, "key", return_value="dummy"), self.assertRaises(error) as ex:
                vision.send(channel, "/test", b"test")
            self.assertEqual(ex.exception.retry_after, expected)
            self.assertNotIn("private", str(ex.exception))
            channel.request.assert_called_once()
        with patch.object(vision.time, "time", return_value=100):
            self.assertEqual(vision.retry_after("Thu, 01 Jan 1970 00:02:05 GMT"), 25)

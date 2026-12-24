"""Independent owner acceptance never rewrites votes or starts a new experiment."""

import unittest
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import patch

from n2s_judge.release import read
from n2s_rsi import adoption, model, version_records


class OwnerSelection(unittest.TestCase):
    def setUp(self):
        env = dict(policy=read(model.CONFIG), tool="old", registration="a" * 64)
        initial = dict(algorithm=dict(basis="seed", commit="a" * 40), judge=model.judge_ref("r31"))
        init = dict(study=".", env=env, framework="f" * 40, api_home="lab", initial=initial)
        self.db = SimpleNamespace(events=[dict(op="init", data=init)], tip="tip")
        s = self.state = model.State(self.db)
        ref = dict(basis="R0001", commit="c" * 40, source="s")
        self.data = dict(round="R0001", review="R0002", release="d" * 40, algorithm=ref["commit"],
                         from_tip="tip", contract=model.fingerprint(env), framework_before=s.framework,
                         framework="e" * 40, tool=model.source_id())
        self.event = dict(op="adopt", data=self.data, prev="tip", at="2026-01-02T00:00:00+00:00")
        reasons = ["reversal_control.A"]
        trial = dict(id="R0001", seal="seal", candidate=ref, axis="algorithm", scope="full",
                     before=initial, after=initial, reader_kind="AI", phase="closed", cases=["k"],
                     done=["k"], outcome="inconclusive", reasons=reasons, meta={},
                     votes=dict(reasons=reasons, counts={"B": 20, "A": 2}, clear=22, interval=[.6, .98]),
                     screen=dict(errors=[], reasons=[], paired=1))
        second = dict(deepcopy(trial), id="R0002", scope="confirm",
                      candidate=dict(ref, basis="R0002", native_basis="R0001"),
                      meta=dict(confirm="R0001", parent_seal="seal"))
        s.runs.update(R0001=trial, R0002=second)
        s.completed = 1

    def test_current_keeps_native_basis_and_verdict_and_can_roll_back(self):
        s = self.state
        saved = deepcopy(s.runs)
        s.apply(self.event)
        self.assertEqual(s.current["algorithm"], saved["R0001"]["candidate"])
        self.assertEqual(s.current["judge"], s.init["initial"]["judge"])
        self.assertEqual(s.stack, ["R0001"])
        self.assertEqual(s.completed, 1)
        self.assertEqual(s.runs, saved)
        s.apply(dict(op="rollback", data={"round": "R0001"}))
        self.assertEqual(s.current, s.init["initial"])
        self.assertEqual(s.runs, saved)
        self.data.update(contract=model.fingerprint(s.env), framework_before=s.framework)
        with self.assertRaises(ValueError):
            s.apply(self.event)

    def test_stale_or_wrong_release_and_ineligible_votes_are_blocked(self):
        s = self.state
        for field, value in (("from_tip", "stale"), ("review", "R0001"), ("algorithm", "0" * 40)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                adoption.validate(s, dict(self.data, **{field: value}), "tip")
        for key, value in (("reasons", ["identity_control.B"]), ("done", []),
                           ("reader_kind", "fixture"), ("outcome", "rejected"),
                           ("screen", dict(errors=["connectivity"], reasons=[], paired=1))):
            with patch.dict(s.runs["R0002"], {key: value}), self.assertRaises(ValueError):
                s.apply(self.event)
        with patch.dict(s.runs["R0001"]["votes"], interval=[.45, .8]), self.assertRaises(ValueError):
            s.apply(self.event)
        self.assertEqual(s.stack, [])

    def test_git_decision_has_a_separate_tag_and_no_modified_ballots(self):
        s = self.state
        s.apply(self.event)
        self.db.events = []
        for rid, trial in s.runs.items():
            trial.update(goal="pilot", started=self.event["at"])
            self.db.events.append(dict(op="close", data={"round": rid}, at=self.event["at"]))
        self.db.events.append(self.event)
        with patch.object(version_records, "measure", return_value={}):
            _, _, tag, delta, files = list(version_records.snapshots(self.db, s))[-1]
        self.assertEqual(tag, "owner/R0001")
        self.assertEqual(delta, ("a" * 40, "c" * 40, False))
        self.assertEqual(files["current.json"]["active"]["algorithm"], "c" * 40)
        self.assertEqual(files["owner/R0001.json"], self.data)
        self.assertFalse(any(k.startswith("rounds/") for k in files))

    def test_no_silent_selection(self):
        with self.assertRaisesRegex(ValueError, "owner decision"):
            adoption.transition(None, self.state, None, SimpleNamespace(owner_approved=False))

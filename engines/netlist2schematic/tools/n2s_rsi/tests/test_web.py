"""Batch selection cannot drop failed cases or replace them after looking."""

from pathlib import Path
import os
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, skipUnless
from n2s_judge.release import activate, read
from n2s_judge.evidence import digest
from n2s_rsi import model, web


class WebBatch(TestCase):
    def test_deterministic_changed_first(self):
        limits = read(model.CONFIG)["limits"]
        rows = [
            dict(id=str(k), status="paired", same=k > 5, B={"svg": str(k)}, n=k) for k in range(1, 14)
        ]
        a = web.selection(rows, limits)
        self.assertEqual([k for k, _ in a], ["1", "3", "5"])
        self.assertEqual(a, web.selection(rows[::-1], limits))
        self.assertEqual(len(web.selection(rows[:1], limits)), 1)
        self.assertEqual(web.selection([], limits), [])

    def test_refuse_partial_or_wrong_image(self):
        sample = [("one", "first"), ("two", "second")]

        def row(k, sha):
            return dict(
                id=k,
                engine=sha,
                ok=True,
                atomic=True,
                electrical=True,
                geometry=True,
                pending=0,
                edits=5,
                ink=500,
            )

        report = dict(
            source=digest(web.SCRIPT.read_bytes()),
            mode="native-batch",
            results=[row(*q) for q in sample],
        )
        self.assertTrue(web.validate(report, sample))
        report["results"][0]["pending"] = 1
        self.assertFalse(web.validate(report, sample))
        report["results"].pop()
        self.assertRaises(ValueError, web.validate, report, sample)

    @skipUnless(os.getenv("N2S_RSI_BROWSER") == "1", "requires offline Auto-Canvas checkout")
    def test_real_replay_without_solver(self):
        study = Path(os.environ["JUDGE_DIR"])
        activate(study)
        with TemporaryDirectory() as tmp:
            status = web.quick(
                SimpleNamespace(home=Path(tmp)), SimpleNamespace(study=study, policy=read(model.CONFIG))
            )
            self.assertTrue(status["passed"], status)
            self.assertEqual(len(status["results"]), 3)
            self.assertEqual(list(Path(tmp).iterdir()), [])

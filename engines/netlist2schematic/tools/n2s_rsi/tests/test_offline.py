"""Local locked-data integration. Explicit opt-in, no downloads and no reserve ballots."""

import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from n2s_judge import delivery, rounds
from n2s_judge.release import activate, read
from n2s_rsi.tests.legacy import policy31
from n2s_rsi import controller, dashboard, evidence, guidance, model, reading, solver, storage


def archived_case(study, item):
    pool = rounds.base_of(study, item)
    k = item["id"]
    a = solver.from_pool(pool, k, "incumbent")
    b = solver.from_pool(pool, k, "alt-1")
    row = solver.pair(k, a, b, model.rule("r31"), policy=read(model.CONFIG))
    native = [solver.encoded(x) for x in delivery.read_zip(pool, k, "alt-1")[1:]]
    return dict(
        row=row,
        duration={"B": dict(seconds=0, status="ok")},
        native=native,
        inputs=[a.observation, b.observation],
        left=solver.encoded(a.image),
    )


@unittest.skipUnless(os.environ.get("N2S_RSI_ACCEPTANCE") == "1", "requires local R3.1 study")
class Offline(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.study = Path(os.environ["JUDGE_DIR"]).resolve(strict=True)
        activate(self.study)
        self.solver = read(model.CONFIG)["baseline"]

    def test_sparse_human_checkpoint_uses_only_released_alternatives(self):
        from types import SimpleNamespace
        from n2s_rsi import calibration as h, readers

        rounds = {
            f"R{i:04}": dict(
                axis="algorithm",
                scope="full",
                outcome="rejected",
                id=f"R{i:04}",
                done=[],
                seal="demo" + str(i),
            )
            for i in range(1, 7)
        }
        state = SimpleNamespace(
            human={}, study=self.study, policy=read(model.CONFIG), active=None, runs=rounds, due=lambda: False
        )
        db = SimpleNamespace(home=self.root)
        pack = h.expose(db, state)
        self.assertEqual(len(pack["entries"]), 8)
        markup = (self.root / h.PAGE).read_bytes()
        for k in pack["entries"]:
            self.assertTrue(k.startswith("archive/"))
            self.assertNotIn(k.encode(), markup)
        if os.getenv("N2S_RSI_BROWSER") == "1":
            info = readers.sheet(self.root / h.PAGE, rows=1, output=self.root / "sample.png")
            self.assertEqual(info["total"], 10)
            subprocess.run(
                [
                    os.getenv("JUDGE_NODE", "node"),
                    str(Path(__file__).with_name("check_pages.cjs")),
                    str(self.root),
                    "--calibration",
                ],
                cwd=self.root,
                timeout=50,
                check=True,
            )
            record, _ = h.evaluate(pack, read(self.root / "fixture-H.json"))
            self.assertEqual(record["source_round"], 0)
            self.assertEqual(record["counts"], {"T": 8})

    def test_source_pilot_replays_but_cannot_change_the_champion(self):
        from n2s_rsi import judge_lab, scoring

        with storage.Ledger(self.root, new=True) as db:
            model.initialize(db, self.study, solver.checkout_id())
            state = model.State(db)
            with TemporaryDirectory() as tmp:
                draft = Path(tmp) / "first.py"
                judge_lab.template(state, draft)
                tip = db.tip
                preview = judge_lab.preview(db, state, draft)
                self.assertEqual(tip, db.tip)
                controller.begin(db, state, "judge", "pilot", "layout functions", proposal=draft)
            controller.step(db, state)
            r = state.runs["R0001"]
            self.assertEqual(r["candidate"]["id"], preview["id"])
            self.assertEqual(r["screen"]["primary_families"], 178)
            self.assertEqual(r["screen"]["net_gain"], preview["net_gain"])
            self.assertEqual(r["screen"]["controls"], preview["controls"])
            self.assertEqual(state.current, state.init["initial"])
            self.assertFalse(state.seen)
            self.assertFalse(state.completed)
            controller.verify_all(db, state)
            item = model.cohorts(self.study)["X008"]
            pool = rounds.base_of(self.study, item)
            left, right = [solver.from_pool(pool, item["id"], name) for name in ("incumbent", "alt-1")]
            proof = solver.proof_pair(left, right)
            self.assertIn("spatial", proof["inputs"][0])
            self.assertNotIn("spatial", solver.proof_pair(left, right, legacy=True)["inputs"][0])
            decision = reading.predict(item["id"], proof, evidence.rules(r), policy=r["policy"])
            cfg = model.rule(r["candidate"]["spec"])
            pair = solver.pair(item["id"], left, right, cfg, policy=r["policy"])
            self.assertEqual(pair["comparison"]["decision"], decision["proposed_decision"])
            self.assertEqual(pair["A"]["groups"], scoring.card(left.observation, cfg)["groups"])
            profile = evidence.profile_from_cards(cfg, [(item["id"], pair["A"])])
            self.assertEqual(profile["size"], 1)
            self.assertEqual(set(t["name"] for t in profile["dimensions"]), set(pair["A"]["dimensions"]))

    def test_power_ports_replay(self):
        with storage.Ledger(self.root, new=True) as db:
            model.initialize(db, self.study, solver.checkout_id())
            state = model.State(db)
            controller.begin(db, state, "judge", "pilot", "GT port conventions", proposal="r33")
            controller.step(db, state)
            self.assertEqual(state.runs["R0001"]["screen"]["primary_families"], 178)
            trial = state.runs["R0001"]
            self.assertEqual(trial["screen"]["net_gain"], 4)
            legacy, _ = evidence.retrospective(state, db, dict(trial, policy=policy31()))
            self.assertEqual(legacy["net_gain"], -1)
            self.assertEqual(state.current["judge"]["spec"], "r31")
            controller.verify_all(db, state, deep=True)

    def test_real_ballot_roundtrip(self):
        with storage.Ledger(self.root, new=True) as db:
            model.initialize(db, self.study, solver.checkout_id())
            state = model.State(db)
            controller.begin(db, state, "judge", "pilot", "replay R3.2", proposal="r32")
            controller.step(db, state)
            screen = state.runs["R0001"]["screen"]
            self.assertEqual((screen["primary_families"], screen["net_gain"]), (178, 6))
            self.assertIn("lost_historical_engineer_preference", screen["reasons"])
            legacy, _ = evidence.retrospective(state, db, dict(state.runs["R0001"], policy=policy31()))
            self.assertEqual(legacy["net_gain"], -3)
            key = "X008"
            controller.begin(
                db,
                state,
                "algorithm",
                "pilot",
                "test historical forms",
                revision=self.solver,
                cases=[key],
            )
            # Test the actual reading pipeline on an existing alternative, never a new claim.
            item = model.cohorts(self.study)[key]
            with patch.object(solver, "generate", return_value=archived_case(self.study, item)):
                controller.step(db, state)
            self.assertEqual(state.active["phase"], "reading")
            self.assertEqual(guidance.advice(db, state)["missing"], ["A", "B", "C"])
            dashboard.snapshot(db, state)
            # An incomplete ballot does not expose the candidate/score.
            self.assertRaises(ValueError, dashboard.compare, db, state, "R0002", [key])
            if os.getenv("N2S_RSI_BROWSER") == "1":
                dashboard.compare(db, state, None, [key, "X002"])
                subprocess.run(
                    [
                        os.getenv("JUDGE_NODE", "node"),
                        str(Path(__file__).with_name("check_pages.cjs")),
                        str(self.root),
                    ],
                    cwd=self.root,
                    timeout=55,
                    check=True,
                )
                answers = {k: read(self.root / ("fixture-" + k + ".json")) for k in "ABC"}
            else:
                panel = reading.panel_for(db, state.active)
                answers = {
                    k: dict(
                        reader=k,
                        formHash=model.fingerprint(idx),
                        answers={n: dict(vote="T") for n in idx},
                    )
                    for k, idx in panel["keys"].items()
                }
            reading.submit(db, state, answers["A"], "fixture", "reader-1")
            self.assertRaises(ValueError, reading.submit, db, state, answers["B"], "AI", "reader-2")
            self.assertRaises(
                ValueError, reading.submit, db, state, answers["B"], "fixture", "reader-1"
            )
        with storage.Ledger(self.root) as db:
            state = model.State(db)
            self.assertEqual(guidance.advice(db, state)["missing"], ["B", "C"])
            reading.submit(db, state, answers["B"], "fixture", "reader-2")
            controller.step(db, state)
            self.assertEqual(state.active["phase"], "reading")
            reading.submit(db, state, answers["C"], "fixture", "reader-3")
            controller.step(db, state)
            r = state.runs["R0002"]
            self.assertEqual(r["outcome"], "pilot")
            self.assertIn("fixture_only", r["reasons"])
            self.assertEqual(r["votes"]["counts"], {"T": 1})
            self.assertEqual(1, controller.verify_all(db, state, deep=True)["native_rechecked"])
            self.assertEqual(0, len(state.spent))
            self.assertEqual(state.current, state.init["initial"])

    def test_real_cli_cold_start_pause_resume(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("JUDGE_", "N2S_", "PYTHON"))}

        def cli(*args, ok=True):
            child = subprocess.run(
                [
                    sys.executable,
                    "-I",
                    "-X",
                    "utf8",
                    "-B",
                    str(model.HERE / "run.py"),
                    "--home",
                    str(self.root),
                    *args,
                ],
                env=env,
                cwd=self.root,
                timeout=170,
                capture_output=True,
            )
            self.assertEqual(child.returncode, 0 if ok else 2, child.stderr.decode(errors="replace"))
            return json.loads(child.stdout if ok else child.stderr)

        result = cli("init", "--study", str(self.study))
        self.assertEqual(result["next"]["action"], "design-algorithm")
        cli(
            "start",
            "algorithm",
            "--revision",
            self.solver,
            "--cases",
            "E003",
            "X008",
            "--hypothesis",
            "reproduce frozen generator",
        )
        paused = cli("run", "--max-cases", "1")
        self.assertEqual(paused["next"]["phase"], "paused")
        self.assertEqual(paused["next"]["done"], 1)
        self.assertEqual(cli("run")["tip"], paused["tip"])
        finished = cli("resume")
        self.assertEqual(finished["last"]["paired"], 2)
        self.assertEqual(finished["last"]["changed"], 0)
        self.assertEqual(cli("verify", "--deep")["native_rechecked"], 2)
        self.assertEqual(finished["current"], result["current"])
        self.assertTrue(Path(cli("compare", "--round", "R0001")["output"]).is_file())
        self.assertIn(
            "error",
            cli(
                "start",
                "algorithm",
                "--revision",
                self.solver,
                "--hypothesis",
                "no selection",
                "--scope",
                "full",
                "--cases",
                "E003",
                ok=False,
            ),
        )
        self.assertIn(
            "error",
            cli(
                "start",
                "algorithm",
                "--revision",
                self.solver,
                "--hypothesis",
                "holdout protection",
                "--cases",
                "X177",
                ok=False,
            ),
        )
        self.assertEqual(cli("status")["tip"], finished["tip"])

    def test_identifiable_rules_and_unseen_protection(self):
        items = model.cohorts(self.study)
        self.assertEqual(len(items), 602)
        self.assertFalse(items.keys() & model.cohorts(self.study, ("reserve49",)).keys())
        self.assertTrue(all(k["bound"]["params"]["controls"]["limit"] > 0 for k in items.values()))
        policy = model.rule("r31")
        q = evidence.priorities(self.study, {k: items[k] for k in list(items)[:4]}, policy)
        self.assertTrue(q["diagnosis_only"])
        self.assertEqual(q["size"], 4)

"""Exercise the delivery path after exhausted placement or failed lettering."""

import json
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.choose import compare
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions


class ProjectionRecovery(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.net = Path(tmp.name) / "pair.cir"
        self.out = self.net.parent / "out"
        self.net.write_text(
            "* common\n.model nf nmos\nMa a p u 0 nf\nMb b n u 0 nf\nIret u 0 4u\nRa a vdd 1k\nRb b vdd 1k\n.end\n",
            encoding="utf8",
        )

    def runflow(self, **opts):
        return run_flow.run(
            self.net,
            out_dir=self.out,
            capture_candidates=True,
            composition="auto",
            iterations=0,
            time_seconds=45,
            **opts,
        )

    @patch("netlist2schematic.flow.run_flow._normal_result")
    def test_recovery_only_after_both_primary_and_reference_failed(self, normal):
        normal.side_effect = RoutingFailure("exhausted", {"reason": "no_route"})
        self.runflow()
        self.assertEqual(normal.call_count, 3)
        report = json.loads((self.out / "pair-placement.json").read_text("utf8"))
        self.assertEqual(set(report["placement"]), {"Ma", "Mb", "Iret", "Ra", "Rb"})
        self.assertTrue(report["validation"]["valid"])
        p = report["candidate_pipeline"]
        self.assertEqual(p["candidate_order"], ["2", "3", "1", "4"])
        self.assertEqual(p["composition"]["recovery"], "routing")
        self.assertTrue((self.out / "pair-formal.svg").exists())
        self.assertEqual(p["selection"]["presentation_eligibility"]["checks"][0]["status"], "valid")
        self.assertFalse(p["reference_fallback_used"])
        self.assertTrue((self.out / "candidates/candidate-4-selection-placement.json").exists())

    @patch("netlist2schematic.flow.run_flow._normal_result")
    def test_no_recovery_after_explicit_opt_out(self, normal):
        normal.side_effect = RoutingFailure("exhausted", {"reason": "no_route"})
        with patch(
            "netlist2schematic.plugins.composition.choose.compare", side_effect=AssertionError
        ):
            with self.assertRaises(RoutingFailure):
                self.runflow(fallback="off")
        self.assertEqual(normal.call_count, 2)

    @patch("netlist2schematic.flow.run_flow._normal_result")
    def test_no_recovery_from_a_source_or_power_error(self, normal):
        for error in (
            ValueError("broken source"),
            RoutingFailure("supply", {"reason": "power_connections"}),
        ):
            self.out = self.net.parent / type(error).__name__
            normal.side_effect = error
            with patch(
                "netlist2schematic.plugins.composition.choose.compare", side_effect=AssertionError
            ):
                with self.assertRaises(type(error)):
                    self.runflow()

    def test_reference_gets_its_turn_before_any_projection_search(self):
        native = run_flow._normal_result
        seen = []

        def normal(*args, **kwargs):
            seen.append("normal")
            if len(seen) <= 2:
                raise RoutingFailure("exhausted", {"reason": "no_route"})
            return native(*args, **kwargs)

        def exclude(selected, selection, *a, **kwargs):
            self.assertIsNotNone(selected)
            self.assertEqual(selected[8], "1")
            seen.append("compare")
            return selected, selection, {"reason": "test_no_alternative"}

        with (
            patch.object(run_flow, "_normal_result", side_effect=normal),
            patch("netlist2schematic.plugins.composition.choose.compare", side_effect=exclude),
        ):
            self.runflow()
        self.assertEqual(seen, ["normal"] * 3 + ["compare"])
        report = json.loads((self.out / "pair-placement.json").read_text("utf8"))
        self.assertEqual(report["candidate_pipeline"]["selected_candidate"], "1")

    def test_rejected_projection_has_its_own_record(self):
        with patch(
            "netlist2schematic.plugins.composition.choose.choose",
            return_value="test_prefer_incumbent",
        ):
            self.runflow()
        manifest = json.loads((self.out / "candidates/manifest.json").read_text("utf8"))
        self.assertNotEqual(manifest["selected_candidate"], "4")
        self.assertTrue(set(manifest["snapshots"]) <= set(manifest["candidates"]))
        fourth = manifest["candidates"]["4"]
        self.assertEqual(fourth["selection_outcome"], "rejected")
        self.assertEqual(fourth["verdict"], "test_prefer_incumbent")
        self.assertEqual(fourth["reason"], "no_publishable_gain")
        other = json.loads(Path(manifest["snapshots"]["4"]["path"]).read_text("utf8"))
        self.assertTrue(other["validation"]["valid"])
        self.assertEqual(fourth["metrics"], other["metrics"])

    def test_replay_rejects_new_composition(self):
        for mode in ("--reroute-placement", "--simplify-placement"):
            with self.subTest(mode=mode), redirect_stderr(StringIO()) as stderr:
                with self.assertRaises(SystemExit) as error:
                    run_flow.main([mode, "saved.json", "--composition", "auto"])
                self.assertEqual(error.exception.code, 2)
                self.assertIn("cannot request composition", stderr.getvalue())

    def test_lettering_refusal_never_skipped(self):
        par = run_flow.load_local("place_and_route", "place-and-route.py")

        def always_fail(row):
            return {"status": "failed", "reason": "too close"}

        def invoke(b):
            return compare(
                None, {}, par, self.net, None, RoutingOptions(), "off", 0, "strict", always_fail, b
            )

        winner, _, detail = invoke(run_flow.DiagramBudget(40))
        self.assertIsNone(winner)
        self.assertEqual(detail["reason"], "no_publishable_gain")
        self.assertTrue(
            any(q.get("presentation", {}).get("status") == "failed" for q in detail["choices"])
        )
        winner, _, detail = invoke(run_flow.DiagramBudget(1))
        self.assertIsNone(winner)
        self.assertEqual(detail["reason"], "publication_reserve")

    def test_fresh_formal_failure_enters_only_verified_substitute(self):
        from netlist2schematic.flow import presentation_eligibility as checks

        native = checks.checker

        def trial(*args, **kwargs):
            verify = native(*args, **kwargs)

            def outcome(row):
                if row[8] != "4":
                    return {"status": "failed", "reason": "no label"}
                return verify(row)

            return outcome

        with patch.object(checks, "checker", side_effect=trial):
            self.runflow()
        report = json.loads((self.out / "pair-placement.json").read_text("utf8"))
        p = report["candidate_pipeline"]
        self.assertEqual(p["selected_candidate"], "4")
        self.assertEqual(p["composition"]["recovery"], "labels")
        self.assertEqual(p["selection"]["presentation_eligibility"]["checks"][0]["status"], "valid")
        self.assertEqual(
            p["selection"]["primary_selection"]["presentation_eligibility"]["stop_reason"],
            "no_verified_presentation",
        )
        self.assertTrue(report["validation"]["valid"])

"""Exercise composition first, deferred comparison and final publication."""

import json
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.choose import compare, prepare
from netlist2schematic.plugins.composition.rank_projection import independent_readability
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
            composition="historical",
            iterations=0,
            time_seconds=opts.pop("time_seconds", 45),
            **opts,
        )

    @staticmethod
    def defer():
        return patch(
            "netlist2schematic.plugins.composition.choose.independent_readability",
            side_effect=lambda *args: {"reasons": ["needs_comparison"]},
        )

    def test_verified_first_drawing_skips_sa_and_notifies_only_the_winner(self):
        from unittest.mock import Mock
        from netlist2schematic.routing.sa_routing import validate_final_routes

        observer = Mock()
        with patch.object(run_flow, "_normal_result", side_effect=AssertionError("SA ran")):
            data = self.runflow(on_checkpoint=observer)
        observer.selected.assert_called_once_with("4")
        observer.assert_not_called()
        pipeline = data["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4"])
        self.assertTrue(pipeline["composition"]["readability"]["direct"])
        self.assertEqual(pipeline["selection"]["reason"], "independent_excellence")
        self.assertEqual(data["quality"]["comparison_stage"], "independent_readability")
        self.assertFalse(data["annealing"]["used"])
        self.assertEqual(set(data["placement"]), {"Ma", "Mb", "Iret", "Ra", "Rb"})
        path = self.out / "pair-placement.json"
        saved, _, par, pl, _, nets, index = run_flow.load_placement(path)
        validate_final_routes(par, nets, pl, index, list(saved["routes"].items()),
                              options=RoutingOptions())
        self.assertTrue((self.out / "pair-formal.svg").exists())

    @patch("netlist2schematic.flow.run_flow._normal_result")
    def test_deferred_result_can_rescue_failed_primaries_before_reference(self, normal):
        normal.side_effect = RoutingFailure("exhausted", {"reason": "no_route"})
        with self.defer(), patch(
            "netlist2schematic.plugins.composition.choose.prepare", wraps=prepare
        ) as generated:
            report = self.runflow()
        generated.assert_called_once()
        self.assertEqual(normal.call_count, 2)
        self.assertTrue(report["validation"]["valid"])
        p = report["candidate_pipeline"]
        self.assertEqual(p["candidate_order"], ["4", "2", "3"])
        self.assertEqual(p["composition"]["recovery"], "routing")
        self.assertEqual(p["selection"]["presentation_eligibility"]["checks"][0]["status"], "valid")
        self.assertFalse(p["reference_fallback_used"])
        self.assertTrue((self.out / "candidates/candidate-4-selection-placement.json").exists())

    @patch("netlist2schematic.flow.run_flow._normal_result")
    def test_no_reference_after_explicit_opt_out(self, normal):
        normal.side_effect = RoutingFailure("exhausted", {"reason": "no_route"})
        with patch("netlist2schematic.plugins.composition.choose.compile_model", return_value=None):
            with self.assertRaises(RoutingFailure) as caught:
                self.runflow(fallback="off")
        self.assertEqual(normal.call_count, 2)
        p = caught.exception.diagnostics["candidate_pipeline"]
        self.assertEqual(p["composition"]["reason"], "unsupported_incidence")
        self.assertEqual(p["candidate_order"], ["2", "3"])

    @patch("netlist2schematic.flow.run_flow._normal_result")
    def test_no_recovery_from_a_source_or_power_error(self, normal):
        for error in (
            ValueError("broken source"),
            RoutingFailure("supply", {"reason": "power_connections"}),
        ):
            self.out = self.net.parent / type(error).__name__
            with patch("netlist2schematic.plugins.composition.choose.search", side_effect=error):
                with self.assertRaises(type(error)):
                    self.runflow()
        normal.assert_not_called()

    def test_reference_last_after_exhausted_search_and_both_primaries(self):
        native = run_flow._normal_result
        seen = []

        def normal(*args, **kwargs):
            seen.append(args[8])
            if args[8] != "1":
                raise RoutingFailure("exhausted", {"reason": "no_route"})
            return native(*args, **kwargs)

        def search(*args):
            seen.append("4")
            raise RoutingFailure("timeout", {"reason": "deadline"})

        with (
            patch.object(run_flow, "_normal_result", side_effect=normal),
            patch("netlist2schematic.plugins.composition.choose.search", side_effect=search),
            patch("netlist2schematic.plugins.composition.choose.projections", return_value=[]),
        ):
            report = self.runflow()
        self.assertEqual(seen, ["4", "2", "3", "1"])
        p = report["candidate_pipeline"]
        self.assertEqual(p["candidate_order"], seen)
        self.assertEqual(p["selected_candidate"], "1")
        self.assertEqual(p["composition"]["selected"], "1")
        self.assertTrue(p["reference_fallback_used"])
        self.assertTrue(report["validation"]["valid"])

    def test_short_request_still_tries_composition_before_sa(self):
        with patch.object(run_flow, "_normal_result", side_effect=AssertionError("SA ran")):
            report = self.runflow(time_seconds=12)
        self.assertEqual(report["candidate_pipeline"]["candidate_order"], ["4"])
        self.assertTrue(report["validation"]["valid"])

    def test_unsupported_size_skips_projection_structure_work(self):
        from netlist2schematic.layout import structured_placement as sp

        self.net.write_text(
            "* unsupported size\n"
            + "".join(f"R{k} n{k} 0 1k\n" for k in range(49))
            + ".end\n",
            encoding="utf8",
        )
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        with patch.object(sp, "_structures", side_effect=AssertionError("unneeded recognition")):
            batch = prepare(par, self.net, None, RoutingOptions(), "off", 0, "strict",
                            lambda row: {"status": "valid"}, run_flow.DiagramBudget(45))
        self.assertEqual(batch.report["reason"], "unsupported_incidence")

    def test_very_short_deadline_does_not_starve_sa_after_projection_rejection(self):
        from netlist2schematic.flow import presentation_eligibility as checks

        def check(row):
            return {"status": "failed" if row[8] == "4" else "valid"}

        budget = run_flow.DiagramBudget(5.75, clock=lambda: 0.)
        with (
            patch.object(checks, "checker", return_value=check),
            patch.object(run_flow, "DiagramBudget", return_value=budget),
        ):
            report = self.runflow(time_seconds=5.75, fallback="off")
        pipeline = report["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3"])
        self.assertIn(pipeline["selected_candidate"], ("2", "3"))
        self.assertIn("publication_reserve", pipeline["composition"]["readability"]["reasons"])
        self.assertTrue(report["validation"]["valid"])

    def test_direct_trial_defers_if_rail_planning_would_spend_the_primary_margin(self):
        from netlist2schematic.flow import presentation_eligibility as checks
        now = [0.]
        budget = run_flow.DiagramBudget(12, clock=lambda: now[0])
        checked = []

        def late(*args, **kwargs):
            batch = prepare(*args, **kwargs)
            now[0] = 2.9
            return batch

        def check(row):
            checked.append(row[8])
            if row[8] == "4":
                now[0] += 5.2
                return {"status": "failed"}
            return {"status": "valid"}

        with (
            patch.object(run_flow, "DiagramBudget", return_value=budget),
            patch("netlist2schematic.plugins.composition.choose.prepare", side_effect=late),
            patch.object(checks, "checker", return_value=check),
        ):
            report = self.runflow(time_seconds=12, fallback="off")
        self.assertIn(checked[0], ("2", "3"))
        self.assertIn(report["candidate_pipeline"]["selected_candidate"], ("2", "3"))
        self.assertGreater(budget.stages[0]["allocated_seconds"], 0)

    def test_short_budget_preserves_deferred_verification_when_sa_spends_its_allocation(self):
        from unittest.mock import Mock
        observer = Mock()
        now = [0.]
        budget = run_flow.DiagramBudget(12, clock=lambda: now[0])

        def exhaust(*args, **kwargs):
            now[0] += args[7]
            failure = RoutingFailure("deadline", {"reason": "time_budget"})
            failure._primary_placements = [dict(candidate_id=args[8], context=None, checkpoint=None)]
            raise failure

        with (
            self.defer(),
            patch.object(run_flow, "DiagramBudget", return_value=budget),
            patch.object(run_flow, "_normal_result", side_effect=exhaust),
        ):
            report = self.runflow(time_seconds=12, on_checkpoint=observer)
        observer.assert_called_once_with("2", rows=[dict(candidate_id="2", context=None, checkpoint=None)])
        pipeline = report["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3"])
        self.assertEqual(pipeline["selected_candidate"], "4")
        self.assertGreater(now[0], 0)
        self.assertGreater(budget.remaining(), 5)
        self.assertEqual(pipeline["selection"]["presentation_eligibility"]["checks"][0]["status"], "valid")

    def test_verified_primary_has_a_publication_margin_for_optional_checks(self):
        for remaining, expect_trial in [(3.5, False), (4.5, True)]:
            with self.subTest(remaining=remaining):
                self.out = self.net.parent / f"trial-{remaining}"
                self._check_after_primary(remaining, expect_trial)

    def _check_after_primary(self, remaining, expect_trial):
        from netlist2schematic.flow import presentation_eligibility as checks
        now = [0.]
        budget = run_flow.DiagramBudget(12, clock=lambda: now[0])
        checked = []

        def check(row):
            checked.append(row[8])
            if row[8] != "4":
                now[0] = 12. - remaining
            return {"status": "valid", "assignment": dict(names=5, ambiguous=0, far=0)}

        with (
            self.defer(),
            patch.object(checks, "checker", return_value=check),
            patch.object(run_flow, "DiagramBudget", return_value=budget),
            patch("netlist2schematic.plugins.composition.choose.choose", return_value="improved"),
            patch("netlist2schematic.plugins.composition.choose.protect", return_value=[]),
        ):
            report = self.runflow(time_seconds=12)
        self.assertIn(checked[0], ("2", "3"))
        pipeline = report["candidate_pipeline"]
        if expect_trial:
            self.assertEqual(checked[-1], "4")
            self.assertEqual(pipeline["selected_candidate"], "4")
        else:
            self.assertNotIn("4", checked)
            self.assertEqual(pipeline["selected_candidate"], checked[0])
            self.assertEqual(pipeline["composition"]["reason"], "publication_reserve")

    def test_definitive_projection_failure_releases_the_primary_budget(self):
        from netlist2schematic.flow import presentation_eligibility as checks
        now = [0.]
        budget = run_flow.DiagramBudget(12, clock=lambda: now[0])

        def single(*args, **kwargs):
            batch = prepare(*args, **kwargs)
            batch.options[:] = [batch.options[batch.leading_index()]]
            batch.report["choices"] = [batch.options[0][0]]
            return batch

        def check(row):
            if row[8] == "4":
                now[0] = 6.
            return {"status": "failed" if row[8] == "4" else "valid"}

        with (
            patch.object(checks, "checker", return_value=check),
            patch.object(run_flow, "DiagramBudget", return_value=budget),
            patch("netlist2schematic.plugins.composition.choose.prepare", side_effect=single),
        ):
            report = self.runflow(time_seconds=12, fallback="off")
        self.assertIn(report["candidate_pipeline"]["selected_candidate"], ("2", "3"))
        self.assertEqual(budget.stages[0]["allocated_seconds"], 2.)

    def test_reference_can_use_the_remaining_cleanup_margin_after_expensive_rejection(self):
        from netlist2schematic.flow import presentation_eligibility as checks
        now = [0.]
        budget = run_flow.DiagramBudget(12, clock=lambda: now[0])
        normal = run_flow._normal_result
        allocations = []

        def exhaust(*args, **kwargs):
            if args[8] != "1":
                now[0] += args[7]
                raise RoutingFailure("timeout", {"reason": "deadline"})
            allocations.append(args[7])
            return normal(*args, **kwargs)

        def check(row):
            if row[8] == "4":
                now[0] = 8.1
                return {"status": "failed"}
            return {"status": "valid"}

        with (
            self.defer(),
            patch.object(checks, "checker", return_value=check),
            patch.object(run_flow, "DiagramBudget", return_value=budget),
            patch.object(run_flow, "_normal_result", side_effect=exhaust),
        ):
            report = self.runflow(time_seconds=12)
        self.assertAlmostEqual(allocations[0], 0.9)
        self.assertEqual(report["candidate_pipeline"]["selected_candidate"], "1")
        self.assertTrue(report["validation"]["valid"])

    def test_comparison_can_use_cached_approval_after_the_io_cutoff(self):
        from unittest.mock import Mock
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        options = RoutingOptions()
        check = Mock(side_effect=AssertionError("new formal trial"))
        batch = prepare(par, self.net, None, options, "off", 0, "strict",
                        check, run_flow.DiagramBudget(45))
        audit, row, cleanup = batch.options[0]
        audit.update(compacted=False, presentation={
            "status": "valid", "assignment": {"names": 5, "far": 1, "ambiguous": 0}})
        earlier = dict(audit, priority=audit["priority"] - 1)
        del earlier["presentation"]
        batch.options = [(earlier, row, cleanup), (audit, row, cleanup)]
        winner, _, _ = compare(None, {}, par, self.net, None, options, "off", 0,
                               "strict", check, run_flow.DiagramBudget(2), prepared=batch)
        self.assertIs(winner, row)
        check.assert_not_called()

    def test_verified_projection_survives_when_alternatives_spend_cleanup_budget(self):
        from netlist2schematic.plugins.composition.choose import search

        now = [0.]
        budget = run_flow.DiagramBudget(12, clock=lambda: now[0])

        def spend(*args):
            yield from search(*args)
            now[0] = 3.01

        with (
            self.defer(),
            patch.object(run_flow, "DiagramBudget", return_value=budget),
            patch("netlist2schematic.plugins.composition.choose.search", side_effect=spend),
            patch.object(run_flow, "_normal_result",
                         side_effect=RoutingFailure("no route", {"reason": "no_route"})),
        ):
            report = self.runflow(time_seconds=12)
        pipeline = report["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3"])
        self.assertEqual(pipeline["selected_candidate"], "4")
        self.assertEqual(pipeline["composition"]["cleanup"]["budget_seconds"], 0)
        self.assertTrue(report["validation"]["valid"])

    def test_interrupted_selection_still_archives_the_routed_projection(self):
        from netlist2schematic.flow import presentation_eligibility as checks

        def stop(row):
            raise ValueError("interrupted presentation")

        with patch.object(checks, "checker", return_value=stop):
            with self.assertRaisesRegex(ValueError, "interrupted presentation"):
                self.runflow()
        manifest = json.loads((self.out / "candidates/manifest.json").read_text("utf8"))
        self.assertFalse(manifest["complete"])
        self.assertIsNone(manifest["selected_candidate"])
        self.assertEqual(manifest["candidates"]["4"]["status"], "valid")
        one = json.loads(Path(manifest["snapshots"]["4"]["path"]).read_text("utf8"))
        self.assertTrue(one["validation"]["valid"])

    def test_unchecked_reference_can_proceed_to_independent_final_export(self):
        from netlist2schematic.flow import presentation_eligibility as checks

        def check(row):
            return {"status": "not_checked" if row[8] == "1" else "failed"}

        with patch.object(checks, "checker", return_value=check):
            report = self.runflow()
        pipeline = report["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3", "1"])
        self.assertEqual(pipeline["selected_candidate"], "1")
        self.assertEqual(pipeline["selection"]["presentation_eligibility"]["stop_reason"],
                         "not_checked")
        self.assertTrue((self.out / "pair-formal.svg").exists())
        self.assertTrue(report["validation"]["valid"])

    def test_transient_presentation_error_retries_the_same_drawing_before_reference(self):
        from netlist2schematic.flow import presentation_eligibility as checks
        native = checks.checker
        attempts = []

        def trial(*args, **kwargs):
            verify = native(*args, **kwargs)

            def check(row):
                attempts.append(row)
                if len(attempts) == 1:
                    return {"status": "not_checked", "reason": "temporary_snapshot_unavailable"}
                return verify(row)

            return check

        with (
            patch.object(checks, "checker", side_effect=trial),
            patch.object(run_flow, "_normal_result",
                         side_effect=RoutingFailure("no route", {"reason": "no_route"})),
        ):
            pipeline = self.runflow()["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3"])
        self.assertEqual(pipeline["selected_candidate"], "4")
        self.assertEqual(len(attempts), 2)
        self.assertIs(attempts[0], attempts[1])
        composition = pipeline["composition"]
        audit = composition["choices"][composition["readability"]["choice_index"]]
        self.assertEqual(audit["initial_presentation"]["status"], "not_checked")
        self.assertEqual(audit["presentation"]["status"], "valid")

    def test_failed_reference_does_not_replace_the_primary_or_notify_a_false_winner(self):
        from unittest.mock import Mock
        from netlist2schematic.flow import presentation_eligibility as checks
        observer = Mock()
        with patch.object(checks, "checker", return_value=lambda row: {"status": "failed"}):
            pipeline = self.runflow(on_checkpoint=observer)["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3", "1"])
        info = pipeline["selection"]["presentation_eligibility"]
        self.assertEqual(info["stop_reason"], "no_verified_presentation")
        preferred = info["native_preferred_candidate"]
        self.assertIn(preferred, ("2", "3"))
        self.assertEqual(pipeline["selected_candidate"], preferred)
        self.assertEqual(pipeline["composition"]["selected"], preferred)
        self.assertFalse(pipeline["reference_fallback_used"])
        observer.selected.assert_called_once_with(preferred)
        last = pipeline["candidates"][-1]
        self.assertEqual(last["candidate_id"], "1")
        self.assertEqual(last["presentation_validation"]["status"], "failed")

    def test_reference_can_follow_definitive_presentation_failures(self):
        from netlist2schematic.flow import presentation_eligibility as checks

        def check(row):
            if row[8] == "1":
                return {"status": "valid"}
            return {"status": "failed", "reason": "label collision"}

        with patch.object(checks, "checker", return_value=check):
            report = self.runflow()
        pipeline = report["candidate_pipeline"]
        self.assertEqual(pipeline["candidate_order"], ["4", "2", "3", "1"])
        self.assertEqual(pipeline["selected_candidate"], "1")
        self.assertEqual(pipeline["composition"]["selected"], "1")
        self.assertEqual(pipeline["composition"]["recovery"], "labels")
        self.assertTrue(report["validation"]["valid"])

    def test_formal_failure_or_unknown_never_shortcuts_comparison(self):
        from netlist2schematic.flow import presentation_eligibility as checks
        native = checks.checker
        for status in ("failed", "not_checked", "ambiguous"):
            self.out = self.net.parent / status

            def trial(*args, **kwargs):
                verify = native(*args, **kwargs)

                def outcome(row):
                    if row[8] != "4":
                        return verify(row)
                    if status == "ambiguous":
                        return dict(status="valid", assignment=dict(names=5, ambiguous=1, far=0))
                    return dict(status=status)

                return outcome

            with self.subTest(status=status), patch.object(checks, "checker", side_effect=trial):
                p = self.runflow()["candidate_pipeline"]
                self.assertEqual(p["candidate_order"], ["4", "2", "3"])
                self.assertIn(p["selected_candidate"], ("2", "3"))
                self.assertIn("presentation", p["composition"]["readability"]["reasons"])

    def test_absolute_readability_needs_structure_and_short_clear_routes(self):
        from copy import deepcopy
        p = self.runflow()["candidate_pipeline"]["composition"]
        m = p["choices"][p["readability"]["choice_index"]]["measurement"]
        self.assertFalse(independent_readability(m, 5)["reasons"])
        cases = [
            (("roles", "raw", "flip"), 1, "branch_conflict"),
            (("roles", "raw", "axis"), 1, "misalignment"),
            (("roles", "uncertain"), 1, "uncertain_structure"),
            (("channels", "coupling"), 2, "attachment_access"),
            (("early", "stage_errors"), 1, "branch_conflict"),
            (("early", "metrics", "crossings"), 2, "trace_density"),
            (("trace", "worst"), 210, "detour"),
            (("roles", "penalty"), 150, "organization"),
        ]
        for keys, value, reason in cases:
            proposal = deepcopy(m)
            target = proposal
            for k in keys[:-1]:
                target = target[k]
            target[keys[-1]] = value
            with self.subTest(keys=keys):
                self.assertIn(reason, independent_readability(proposal, 5)["reasons"])

    def test_rejected_projection_has_its_own_record(self):
        with self.defer(), patch(
            "netlist2schematic.plugins.composition.choose.choose",
            return_value="test_prefer_incumbent",
        ):
            self.runflow()
        manifest = json.loads((self.out / "candidates/manifest.json").read_text("utf8"))
        self.assertEqual(set(manifest["snapshots"]), {"2", "3", "4"})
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

        with self.defer(), patch.object(checks, "checker", side_effect=trial):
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

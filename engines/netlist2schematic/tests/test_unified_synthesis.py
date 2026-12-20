"""The shipping path cannot obtain a drawing from any replay pipeline."""
import io
import json
from contextlib import ExitStack, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
import unittest
from unittest.mock import Mock, patch

from netlist2schematic.flow import run_flow
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis.delivery import VERSION, SLOT, package, verify
from netlist2schematic.synthesis.geometry import pressure, relax
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import FAILURES, Frontier, merit


LOADS = """* separate dividers
Iload vdd x 12u
Iret x 0 14u
Ra vdd x 1k
Rb x 0 2k
.end
"""

DIFF = """* differential pair, tail and series feedback
.model transistor nmos
R31 vdd n1 4k
R17 vdd n2 4k
M90 n1 plus common 0 transistor
M35 n2 minus common 0 transistor
It common 0 1u
R67 n1 middle 200
C34 middle n2 15p
.end
"""


class UnifiedTests(unittest.TestCase):
    def setUp(self):
        ctx = ExitStack()
        self.addCleanup(ctx.close)
        self.dir = Path(ctx.enter_context(TemporaryDirectory()))
        ctx.enter_context(redirect_stdout(io.StringIO()))
        for path in ("flow.candidate_pipeline.run_candidates", "flow.run_flow._bus_result",
                     "flow.run_flow._normal_result", "flow.aesthetic_flow.select_layout",
                     "plugins.composition.choose.compare"):
            ctx.enter_context(patch("netlist2schematic." + path,
                                    side_effect=AssertionError("legacy generator called: " + path)))
        self.path = self.dir / "unseen.cir"
        self.path.write_text(LOADS, encoding="utf8")
        self.target = self.dir / "out"

    def circuit(self):
        run_flow.configure_resources()
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        return Circuit.read(par, self.path, None, RoutingOptions(protect_supply_caps=True))

    def generate(self, **kwargs):
        original = self.path.read_bytes()
        opts = dict(iterations=20, time_seconds=30, quality_seconds=10,
                    simplify_seconds=.2, out_dir=self.target)
        ans = run_flow.run(self.path, **{**opts, **kwargs})
        self.assertEqual(original, self.path.read_bytes())
        report = ans["candidate_pipeline"]
        self.assertEqual(report["version"], VERSION)
        self.assertEqual(report["candidate_order"], [SLOT])
        self.assertEqual(report["selected_candidate"], SLOT)
        self.assertFalse(report["reference_fallback_used"] or report["automatic_bus"])
        self.assertEqual(len(report["candidates"]), 1)
        self.assertTrue(ans["validation"]["valid"])
        saved, _, par, pl, comps, nets, ix = run_flow.load_placement(
            self.target / "unseen-placement.json")
        routes, metrics, check = validate_final_routes(
            par, nets, pl, ix, list(saved["routes"].items()))
        self.assertTrue(check["valid"])
        self.assertEqual(metrics, ans["metrics"])
        self.assertEqual(len(saved["placement"]), len(comps))
        return ans

    def test_default_and_explicit_auto_publish_only_one_verified_result(self):
        observer = Mock()
        first = self.generate(on_checkpoint=observer, capture_candidates=True)
        observer.selected.assert_called_once_with(SLOT)
        manifest = json.loads((self.target / "candidates/manifest.json").read_text("utf8"))
        self.assertEqual(set(manifest["snapshots"]), {SLOT})
        other = self.generate(composition="auto")
        for key in ("placement", "metrics", "routes"):
            self.assertEqual(first[key], other[key])
        self.assertNotIn("_candidate_cleanup", first)

    def test_output_style_does_not_choose_the_generator(self):
        result = self.generate(formal_output="off", simplify_routes="off")
        self.assertEqual("not_checked", result["candidate_pipeline"]["synthesis"][
            "attempts"][-1]["presentation"][-1]["status"])

    def test_sparse_success_does_not_run_detailed_search(self):
        with patch("netlist2schematic.synthesis.engine.final_route",
                   side_effect=AssertionError("unneeded detailed solve")):
            result = self.generate()
        self.assertEqual("verify_sketch", result["candidate_pipeline"]["synthesis"][
            "attempts"][-1]["step"])

    def test_non_projectable_graph_enters_the_same_search(self):
        self.path.write_text("R2 src k 15k\nC7 k 0 13p\n.end\n", encoding="utf8")
        result = self.generate()
        self.assertEqual("unoriented", result["candidate_pipeline"]["synthesis"]["search"]["incidence"])

    def test_no_guide_can_reach_independent_router(self):
        with patch("netlist2schematic.synthesis.search.sketch", return_value=None):
            result = self.generate()
        self.assertEqual("detailed_route", result["candidate_pipeline"]["synthesis"][
            "attempts"][-1]["step"])

    def test_no_static_plan_preserves_all_previously_published_files(self):
        self.generate()
        before = {p: p.read_bytes() for p in self.target.glob("unseen-*") if p.is_file()}
        with patch.object(Frontier, "explore"), patch(
                "netlist2schematic.synthesis.geometry.frame", return_value=None):
            with self.assertRaises(RoutingFailure) as caught:
                self.generate()
        pipeline = caught.exception.diagnostics["candidate_pipeline"]
        self.assertEqual(pipeline["stop_reason"], "no_verified_plan")
        self.assertIsNone(pipeline["selected_candidate"])
        self.assertEqual(pipeline["candidate_order"], [SLOT])
        self.assertTrue(before)
        for p, original in before.items():
            self.assertEqual(original, p.read_bytes())

    def test_rejected_presentation_cannot_be_published(self):
        check = lambda row: dict(status="failed", reason="test")
        with patch("netlist2schematic.flow.presentation_eligibility.checker", return_value=check):
            with self.assertRaises(RoutingFailure) as caught:
                self.generate(fallback="off")
        attempts = caught.exception.diagnostics["candidate_pipeline"]["synthesis"]["attempts"]
        self.assertTrue(any(t["outcome"] == "presentation_failed" for t in attempts))
        self.assertFalse(list(self.target.glob("*-placement.json")))

    def test_breaking_a_trace_cannot_reuse_a_valid_score(self):
        c = self.circuit()
        frontier = Frontier(c)
        self.assertIn("no_complete_sketch", pressure(frontier))
        frontier.explore(perf_counter() + 5.)
        self.assertTrue(frontier.shortlist)
        draft = frontier.shortlist[0]
        verify(c, draft, perf_counter() + 2.)
        draft.paths = []
        with self.assertRaises(FAILURES):
            verify(c, draft, perf_counter() + 2.)
        with self.assertRaises(FAILURES):
            package(c, (None, None, None, None, {}), ([], {}, {"valid": False}))

    def test_degenerate_module_releases_only_the_packing_constraint(self):
        self.path.write_text(DIFF, encoding="utf8")
        c = self.circuit()
        plan = Frontier(c)
        plan.stats["relaxations"] = [dict(insertion="no_legal_slot")]
        before = dict(c.levels["device_levels"])
        syms = [component["id"] for component in c.comps]
        result = relax(plan, perf_counter() + 8., seed=17, steps=10, layout_budget=None,
                       preflight=True, wide=True)
        self.assertIsNotNone(result)
        self.assertTrue(plan.stats["relaxations"][-1]["release_modules"])
        self.assertEqual(before, c.levels["device_levels"])
        self.assertEqual(syms, [p["id"] for p in result.placement.comps])
        self.assertEqual(len(result.placement.comp_at), len(c.comps))

    def test_expired_refinement_cannot_erase_verified_geometry(self):
        plan = Frontier(self.circuit())
        plan.explore(perf_counter() + 4.)
        previous = list(plan.shortlist)
        self.assertTrue(previous)
        self.assertIsNone(relax(plan, perf_counter() - 1., seed=15, steps=200,
                                layout_budget=None, preflight=True))
        self.assertEqual(previous, plan.shortlist)
        self.assertLessEqual(len(previous), 10)

    def test_sparse_guide_cost_ignores_unavailable_active_relations(self):
        straight = dict(wirelength=100, crossings=0, bends=0)
        self.assertEqual(100, merit(None, straight))
        for key in straight:
            self.assertGreater(merit(None, {**straight, key: straight[key] + 1}),
                               merit(None, straight))

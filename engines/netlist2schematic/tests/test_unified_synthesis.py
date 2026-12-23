"""The shipping path cannot obtain a drawing from any replay pipeline."""
import io
import json
from contextlib import ExitStack, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace

from netlist2schematic.flow import run_flow
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis.delivery import CleanupBudget, VERSION, SLOT, context, package, verify
from netlist2schematic.synthesis.channels import _prefer
from netlist2schematic.synthesis.pockets import _sites, reserve
from netlist2schematic.rendering import formal_svg, nearby_labels
from netlist2schematic.rendering.sa_render import _wire_in_box
from netlist2schematic.synthesis.engine import Limits, Search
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

    def test_explicit_unified_request_never_silently_replays_old_planner(self):
        with self.assertRaisesRegex(ValueError, "composition auto requires"):
            self.generate(composition="auto", branch_layout="off")
        with patch.dict("os.environ", NETLIST2SCHEMATIC_RSI_DEFAULTS="off"):
            with self.assertRaisesRegex(ValueError, "composition auto requires"):
                self.generate(composition="auto")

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

    def test_failed_frame_exposes_detached_progress_but_never_a_winner(self):
        observer = Mock()
        failure = RoutingFailure("routing interrupted", dict(reason="quality_time_budget"))
        failure._rescue_context = {"completed": {"x": []}}
        with patch("netlist2schematic.synthesis.search.sketch", return_value=None), patch(
                "netlist2schematic.synthesis.engine.final_route", side_effect=failure):
            with self.assertRaises(RoutingFailure) as caught:
                self.generate(fallback="off", repair_seconds=0, on_checkpoint=observer)
        observer.reserve_finish.assert_called_once()
        observer.selected.assert_not_called()
        self.assertIsNone(caught.exception.diagnostics["candidate_pipeline"]["selected_candidate"])
        self.assertTrue(observer.called)
        for args, kwargs in observer.call_args_list:
            self.assertIn(args[0], ("2", "3"))
            row, = kwargs["rows"]
            self.assertEqual(row["candidate_id"], args[0])
            pl, parts, _, _, metadata = row["context"]
            self.assertEqual(len(pl.comp_at), len(parts))
            self.assertEqual(metadata["candidate_id"], args[0])
            self.assertEqual(row["checkpoint"], failure._rescue_context)
            self.assertIsNot(row["checkpoint"]["completed"], failure._rescue_context["completed"])
        self.assertFalse(list(self.target.glob("*-placement.json")))

    def test_projection_is_not_an_editable_primary_frame(self):
        c = self.circuit()
        frontier = Frontier(c)
        frontier.explore(perf_counter() + 5)
        pose = frontier.shortlist[0].pose
        self.assertIsNone(pose.draft_slot)
        observer = Mock()
        budget = Mock()
        budget.allocate.return_value = 10
        search = Search(c, budget, Limits(10, 0, 0, 0, 1.5, 1), Mock(), None,
                        ("off", 0, "strict"), observer)
        with patch("netlist2schematic.synthesis.engine.final_route",
                   side_effect=RoutingFailure("stopped")):
            self.assertIsNone(search.detail(pose, search.normal_end))
        observer.assert_not_called()
        observer.selected.assert_not_called()

    def test_optional_work_leaves_time_to_verify_an_existing_sketch(self):
        for seconds in (.04, .45, 1.3, 4.):
            with self.subTest(seconds=seconds), ExitStack() as ctx:
                now = [0.]
                ctx.enter_context(patch("netlist2schematic.synthesis.engine.perf_counter",
                                        side_effect=lambda: now[0]))
                budget = Mock()
                budget.allocate.return_value = seconds
                session = Search(self.circuit(), budget, Limits(seconds, 0, 0, 0, 1.5, 0),
                                 Mock(), None, ("off", 0, "strict"))
                draft = SimpleNamespace(metrics=dict(crossings=0, bends=1), detail={}, score=10,
                                        pose=SimpleNamespace(family="columns"))
                session.frontier.shortlist = [draft]

                def spend(end, cap):
                    now[0] = max(now[0], min(end, now[0] + cap))

                def allocate(circuit, item, end, log):
                    spend(end, .88)
                    return item

                def replace(name, **kwargs):
                    return ctx.enter_context(patch("netlist2schematic.synthesis." + name, **kwargs))

                ctx.enter_context(patch.object(Frontier, "explore"))
                ctx.enter_context(patch.object(Frontier, "prioritize_blocks"))
                replace("engine.pressure", return_value=[])
                cols = replace("contact_columns.propose", side_effect=lambda _, end: spend(end, .52))
                bank = replace("terminal_bank.propose", side_effect=lambda _, end: spend(end, .44))
                tracks = replace("engine.allocate", side_effect=allocate)
                verify_draft = replace("engine.verify")
                replace("engine.context")
                ctx.enter_context(patch.object(session, "finish", return_value="verified"))
                self.assertEqual(session.solve(1, 20, None, True), "verified")
                verify_draft.assert_called_once_with(session.c, draft, session.normal_end)
                self.assertGreater(session.remaining(), 0.)
                if seconds == 4.:
                    for work in (cols, bank, tracks):
                        work.assert_called_once()

    def test_final_distinct_pose_can_use_all_remaining_normal_time(self):
        c = self.circuit()
        for count in (1, 2):
            budget = Mock()
            budget.allocate.return_value = 20
            session = Search(c, budget, Limits(20, 0, 0, 0, 1.5, 2), Mock(), None,
                             ("off", 0, "strict"))
            poses = [object() for _ in range(count)]
            session.frontier.unrouted = [poses[0], *poses]
            with patch.object(Frontier, "explore"), patch(
                    "netlist2schematic.synthesis.engine.pressure", return_value=[]), patch(
                    "netlist2schematic.synthesis.contact_columns.propose") as columns, patch.object(
                    session, "detail", return_value=None) as detail:
                self.assertIsNone(session.solve(1, 10, None, True))
            columns.assert_called_once_with(session.frontier, session.normal_end)
            self.assertEqual([call.args[0] for call in detail.call_args_list], poses)
            self.assertEqual(detail.call_args.args[1], session.normal_end)
            if count == 2:
                self.assertLess(detail.call_args_list[0].args[1], session.normal_end)

    def test_frame_repair_is_independent_of_spacing_policy(self):
        with patch("netlist2schematic.synthesis.engine.synthesize",
                   side_effect=RoutingFailure("capture limits")) as synthesize:
            with self.assertRaises(RoutingFailure):
                self.generate(fallback="off", repair_seconds=4.)
        limits = synthesize.call_args.kwargs["limits"]
        self.assertEqual((limits.repair, limits.spacing), (4., 0.))

    def test_congested_frame_keeps_wider_pose_when_projection_queue_is_full(self):
        c = self.circuit()
        budget = Mock()
        budget.allocate.return_value = 20
        session = Search(c, budget, Limits(20, 2, 0, 0, 1.5, 2), Mock(), None,
                         ("off", 0, "strict"))
        compact, expanded = object(), object()
        session.frontier.unrouted = [object(), object(), object()]
        session.frontier.shortlist = [SimpleNamespace(
            metrics=dict(crossings=9, bends=7), pose=SimpleNamespace(family="columns"),
            detail={}, score=200)]
        with patch.object(Frontier, "explore"), patch.object(Frontier, "prioritize_blocks"), patch(
                "netlist2schematic.synthesis.engine.pressure", return_value=["crowding"]), patch(
                "netlist2schematic.synthesis.engine.open_channels", return_value=False), patch(
                "netlist2schematic.synthesis.engine.relax", side_effect=[compact, expanded]), patch.object(
                session, "confirm", return_value=None), patch.object(
                session, "detail", side_effect=[None, "verified"]) as detail:
            self.assertEqual(session.solve(1, 20, None, True), "verified")
        self.assertEqual([call.args[0] for call in detail.call_args_list], [compact, expanded])

    def test_cleanup_budget_is_shared_even_after_rejection(self):
        clean = CleanupBudget()
        with patch("netlist2schematic.synthesis.delivery.perf_counter",
                   side_effect=[0., .25, 4., 4.75, 5., 5.]), patch(
                "netlist2schematic.synthesis.delivery._clean_primary_results") as run:
            for cap in (.25, 5., 5.):
                clean(None, None, None, [], [], None, "safe", 1., "strict", budget_limit=cap)
        self.assertEqual([call.kwargs["budget_limit"] for call in run.call_args_list],
                         [.25, .75, 0.])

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
        self.assertIsInstance(result.metadata["pure_node_modules"], dict)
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

    def test_replacing_one_long_return_cannot_export_a_worse_perimeter(self):
        def mark(cost, over, side=0, rails=0, length=600, bends=3, cross=2):
            return SimpleNamespace(score=cost,
                detail=dict(over=over, side=side, blocked_rails=rails),
                metrics=dict(wirelength=length, bends=bends, crossings=cross))

        base = mark(1200, 320)
        self.assertTrue(_prefer(base, mark(1000, 0, cross=3), 12))
        for case in (mark(900, 0, 215), mark(900, 50, rails=1), mark(1100, 299),
                     mark(1100, 0, length=730), mark(1100, 0, bends=7), mark(850, 0, cross=5)):
            self.assertFalse(_prefer(base, case, 12))

    def test_label_reservations_exclude_fixed_leads_other_slots_and_guides(self):
        line = ((10, 10), (100, 10))
        scene = SimpleNamespace(fixed_segments={"a": [((10, 10), (28, 10))]},
                                pins={"a": [0, 1]})
        ink = [("a", [line])]
        a, b = (4, 0, 19, 22), (50, 0, 75, 22)
        end = perf_counter() + 3
        self.assertEqual(_sites({"p": [a]}, scene, ink, set(), end), [])
        self.assertEqual(_sites({"p": [b]}, scene, ink, {"a"}, end), [])
        self.assertEqual(_sites({"p": [b], "q": [b]}, scene, ink, set(), end), [])
        self.assertEqual(_sites({"p": [a, b]}, scene, ink, set(), end), [({"a"}, (b,))])

    def test_failed_label_feedback_is_limited_to_actual_wire_obstacles(self):
        name = "R519"
        box = (0, 0, 28, 28)
        records = [dict(kind="component", component=name, text=name, owner_box=box,
                        anchor=(14, 14), candidates=[])]
        ink = [((-200, y), (200, y)) for y in range(-140, 141, 5)]
        def labels(wires, obstacles):
            return nearby_labels.assign(records, {name: box}, obstacles, wires,
                                        formal_svg.text_bounds, formal_svg._extended_candidates,
                                        font_size=formal_svg.FONT_SIZE)
        with self.assertRaises(nearby_labels.LabelAssignmentError) as error:
            labels(ink, [box])
        blocked = error.exception.wire_slots[name]
        self.assertLessEqual(len(blocked), 96)
        self.assertTrue(blocked)
        for rect in blocked:
            self.assertTrue(any(_wire_in_box(a, b, rect, 2) for a, b in ink))
        with self.assertRaises(nearby_labels.LabelAssignmentError) as error:
            labels([], [(-200, -200, 200, 200)])
        self.assertFalse(getattr(error.exception, "wire_slots", None))
        self.assertTrue(labels([], [box])[0])

    def test_reclaiming_name_space_moves_only_the_intersecting_wire(self):
        self.path.write_text(DIFF, encoding="utf8")
        circuit = self.circuit()
        plan = Frontier(circuit)
        end = perf_counter() + 10
        plan.explore(end)
        draft = plan.shortlist[0]
        routed = verify(circuit, draft, end)
        row = package(circuit, context(circuit, draft.pose), routed)
        before = dict(routed[0])
        original = repr(routed[0])
        # Pick the middle of a free horizontal tail segment, without
        # depending on left/right order or absolute layout coordinates.
        spans = [(abs(a[0] - b[0]), (a[0] + b[0]) / 2, a[1])
                 for a, b in before["common"] if a[1] == b[1]]
        length, x, y = max(spans)
        self.assertGreater(length, 40)
        box = (x-13, y-10, x+13, y+10)
        slots = {"name": [box]}
        note = {}
        got = next(reserve(circuit, row, slots, end, note))
        self.assertTrue(got[2]["valid"])
        self.assertEqual(note["nets"], ["common"])
        self.assertEqual(set(before), set(dict(got[0])))
        for name, lines in got[0]:
            if name != "common":
                self.assertEqual(set(lines), set(before[name]))
            self.assertFalse(any(_wire_in_box(a, b, box, 2) for a, b in lines))
        self.assertFalse(list(reserve(circuit, row, slots, perf_counter()-1, {})))
        self.assertEqual(original, repr(routed[0]))

    def test_failed_label_expansion_keeps_partial_tree_bound_to_its_frame(self):
        circuit = self.circuit()
        budget = Mock()
        budget.allocate.side_effect = lambda phase, seconds, **opts: seconds
        session = Search(circuit, budget, Limits(20, 3, 4, 5, 1.5, 2), Mock(), None,
                         ("off", 0, "strict"))
        session.complete_frame = object()
        pose, other = object(), object()
        witness = {"completed": {"wire-a": [], "wire-b": []}}
        session.witnesses = [(other, {"completed": {"wire-z": []}}), (pose, witness)]
        with patch.object(session, "_open", return_value=None) as spacing, patch.object(
                run_flow, "_try_local_rescue", return_value=None) as rescue:
            self.assertIsNone(session.rescue())
        spacing.assert_called_once_with(session.complete_frame)
        self.assertIs(rescue.call_args.args[0], pose)
        self.assertIs(rescue.call_args.args[1], witness)
        self.assertEqual(session.history[-1]["outcome"], "rejected")
        self.assertEqual(rescue.call_count, 1)

    def test_channel_reopening_requires_unrouted_projection_and_no_complete_guide(self):
        self.path.write_text(DIFF, encoding="utf8")
        c = self.circuit()
        projections = Frontier(c)
        projections.explore(perf_counter()+6)
        self.assertTrue(c.incidence)
        example = projections.shortlist[0]
        for projected, solved, relaxed, expected in (
                (False, False, True, False), (True, False, False, False),
                (True, True, True, False), (True, False, True, True)):
            with self.subTest(projected=projected, solved=solved, relaxed=relaxed):
                search = Frontier(c)
                if projected:
                    search.unrouted.append(example.pose)
                if solved:
                    search.shortlist.append(example)
                with patch("netlist2schematic.synthesis.search.sketch", return_value=None) as check:
                    search.offer(example.pose, perf_counter()+1, relaxed=relaxed)
                self.assertIs(check.call_args.kwargs["reopen"], expected)


class LocalGroupTests(unittest.TestCase):
    def frontier(self, *, parent=False, confidence="high", offset=0, mirror=1):
        members = ["upper", "lower"]
        records = [dict(kind="differential_pair", id="pair", confidence=confidence,
                        devices=members, roles=dict(left="upper", right="lower"))]
        if parent:
            records[0]["parent"] = "core"
            records.append(dict(id="core", kind="latch", devices=members + ["other"]))
        c = SimpleNamespace(structures=records, comps=[],
                            index=dict(upper=0, lower=1, other=2))
        plan = Frontier(c)

        def sketch(points, score):
            pos = [(offset + mirror*x, y) for x, y in points]
            pose = SimpleNamespace(placement=SimpleNamespace(pos_of=pos.__getitem__))
            return SimpleNamespace(pose=pose, metrics=dict(wirelength=900, crossings=1, bends=6),
                                   score=score)

        plan.shortlist = [sketch([(0, 0), (240, 0), (120, 0)], 1600),
                          sketch([(0, 0), (120, 0), (240, 0)], 1650)]
        return plan

    def test_related_arms_win_without_creating_another_sketch(self):
        for offset, sign in [(0, 1), (180, 1), (840, -1)]:
            plan = self.frontier(offset=offset, mirror=sign)
            lead, adjacent = plan.shortlist
            adjacent.metrics.update(crossings=2)
            plan.prioritize_blocks(perf_counter()+1)
            self.assertEqual([adjacent, lead], plan.shortlist)
            self.assertEqual([1, 0], plan.stats["block_priority"]["intrusions"])

    def test_wire_and_structural_guards_survive_local_group_gain(self):
        for changes in (dict(wirelength=1045, bends=0), dict(bends=9),
                        dict(crossings=3, wirelength=400), dict(crossings=2, bends=7)):
            plan = self.frontier()
            before = list(plan.shortlist)
            plan.shortlist[1].metrics.update(changes)
            plan.prioritize_blocks(perf_counter()+1)
            self.assertEqual(before, plan.shortlist)
        for cfg in [dict(parent=True), dict(confidence="relation")]:
            plan = self.frontier(**cfg)
            before = list(plan.shortlist)
            plan.prioritize_blocks(perf_counter()+1)
            self.assertEqual(before, plan.shortlist)

    def test_more_wire_needs_both_tracing_gains_and_enough_saved_cost(self):
        for extension, crosses, bends, should_prefer in (
                (196, 1, 4, True),    # saved exactly twice the extension
                (197, 1, 4, False),   # remaining savings too small
                (200, 0, 3, True),    # ten percent limit
                (201, 0, 3, False),
                (160, 3, 0, False),   # bends alone cannot buy extra length
                (160, 0, 6, False)):  # nor can crossings alone
            with self.subTest(extension=extension, crosses=crosses, bends=bends):
                plan = self.frontier()
                lead, nearby = plan.shortlist
                lead.metrics.update(wirelength=2000, crossings=3, bends=6)
                nearby.metrics.update(wirelength=2000 + extension, crossings=crosses, bends=bends)
                plan.prioritize_blocks(perf_counter()+1)
                self.assertIs(plan.shortlist[0], nearby if should_prefer else lead)

    def test_cannot_trade_an_axis_or_an_unfinished_scan_for_closer_blocks(self):
        plan = self.frontier()
        before = list(plan.shortlist)
        plan.shortlist[1].pose.placement.pos_of = [(0, 0), (120, 40), (240, 0)].__getitem__
        plan.prioritize_blocks(perf_counter()+1)
        self.assertEqual(before, plan.shortlist)
        plan = self.frontier()
        before = list(plan.shortlist)
        with patch("netlist2schematic.synthesis.search.check_deadline",
                   side_effect=RoutingFailure("stop", {"reason": "quality_time_budget"})):
            plan.prioritize_blocks(perf_counter()+1)
        self.assertEqual(before, plan.shortlist)
        self.assertEqual("expired", plan.stats["block_priority"]["status"])


class TestAttachmentWorkBudget(unittest.TestCase):
    def request(self, end, trials):
        from netlist2schematic.plugins.passive_skeleton import bay_channels, normal_choice
        incumbent = object()
        log = dict(trials=trials, max_trials=64)
        with patch.object(bay_channels, "perf_counter", return_value=10.), \
             patch.object(normal_choice, "refine_modules", return_value=(incumbent, log)) as refine, \
             patch.object(bay_channels, "reserve_channel",
                          return_value=(incumbent, dict(trials=1))) as channel:
            result, _, recorded = bay_channels.refine_with_channel(
                *([None] * 7), module_seconds=3.2, deadline=end)
        self.assertIs(result, incumbent)
        return refine.call_args.kwargs, channel, recorded

    def test_larger_work_window_never_extends_parent_or_bay_time(self):
        for end, work_deadline, bay_deadline in [(15., 13.2, 11.), (10.3, 10.3, 10.3)]:
            work, bay, recorded = self.request(end, 46)
            self.assertEqual(work_deadline, work["deadline"])
            self.assertEqual(3.2, work["seconds"])
            self.assertEqual(bay_deadline, bay.call_args.kwargs["deadline"])
            self.assertEqual(47, recorded["shared_trials"])

    def test_exhausting_trials_cannot_grant_more_channel_work(self):
        _, bay, recorded = self.request(20., 64)
        bay.assert_not_called()
        self.assertEqual(64, recorded["shared_trials"])

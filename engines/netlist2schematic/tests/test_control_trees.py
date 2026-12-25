"""Grow alternate spanning trees with the real A* search and independent validation."""
from copy import deepcopy
from time import perf_counter
from unittest import TestCase
from unittest.mock import Mock, patch

from netlist2schematic.routing import routing_rules as rules
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis import control_trees as trees, delivery
from netlist2schematic.synthesis.search import FAILURES
from tests.test_trace_lanes import tee


class Trunks(TestCase):
    def test_detour_savings_have_absolute_and_relative_floors(self):
        self.assertFalse(trees._gain(150, 134, 0, 0, 12))
        self.assertFalse(trees._gain(1200, 1130, 0, 0, 12))
        self.assertTrue(trees._gain(600, 540, 0, 0, 12))
        self.assertFalse(trees._gain(300, 120, 2, -1, 12))
        self.assertFalse(trees._gain(300, 120, -1, 2, 12))
        self.assertTrue(trees._gain(300, 302, 1, 0, 12))
        self.assertFalse(trees._gain(300, 340, 1, 0, 12))

    def test_saving_length_cannot_pay_for_turns_or_crossings(self):
        old = dict(wirelength=1024, crossings=4, bends=6)
        for crossings, bends, expected in [(4, 6, True), (3, 7, False), (5, 2, False),
                                           (3, 6, True), (4, 5, True)]:
            new = dict(wirelength=256, crossings=crossings, bends=bends)
            self.assertEqual(trees._saves_step(old, new), expected)

    def test_branch_order_is_geometric_and_bounded(self):
        pins = [rules.Pin("ctrl", i, "p", (x, 0), (x, 16), (0, 1))
                for i, x in enumerate((10, 130, 210, 305, 380))]
        orders = list(trees._orders(pins))
        self.assertEqual(orders, list(trees._orders(pins[::-1])))
        self.assertGreater(sum(far for _, _, far in orders), 0)
        self.assertLessEqual(len(orders), 9)
        self.assertFalse(any(far for _, _, far in trees._orders(pins[:3])))
        for far, expected in [(False, pins[2]), (True, pins[-1])]:
            board = Mock()
            board.join.return_value = []
            trees._grow(board, None, pins, pins[0], pins[1], perf_counter()+1, far)
            self.assertEqual(board.join.call_args_list[1].args[0], expected)

    def test_different_seeds_after_reversal(self):
        c, pl, before = tee()
        scene = rules.build_scene(c.par, c.nets, pl, c.index, c.options)
        pins = scene.pins[before[0][0][0]]
        starts = list(trees._starts(pins))
        self.assertEqual(starts, list(trees._starts(pins[::-1])))
        self.assertGreaterEqual(len(starts), 3)
        self.assertEqual(len(starts), len({(p.point, q.point) for p, q in starts}))

    def test_local_return_is_locked_across_a_branch(self):
        g = rules.Pin("n", 0, "G", (50, 100), (32, 100), (-1, 0))
        d = rules.Pin("n", 0, "D", (80, 78), (80, 60), (0, -1))
        b = rules.Pin("n", 1, "G", (160, 30), (142, 30), (-1, 0))
        pins = [g, d, b]
        line = [(50, 100), (32, 100), (32, 42), (80, 42), (80, 78)]
        traced = list(zip(line, line[1:])) + [((80, 42), (130, 42)),
                                             ((130, 42), (130, 30)), ((130, 30), b.point)]
        old = rules.canonical_topology(traced, [p.point for p in pins])
        locked = set(trees._local_paths(pins, old))
        self.assertEqual(locked, {tuple(sorted(seg)) for seg in traced[:4]})
        self.assertEqual(locked, set(trees._local_paths(pins[::-1], old)))
        cut, = trees._cuts(pins, old, locked)
        self.assertEqual(cut[2], b)
        self.assertEqual(set(cut[3]), locked)

    def test_readability_margin_around_junctions_and_supply(self):
        def tree(y, gap):
            return rules.canonical_topology([((0, y), (180, y)), ((60, y), (60, 108)),
                                             ((60+gap, y), (60+gap, 108))])

        caps = [("supply", (0, 10, 20, 22))]
        original = tree(50, 48)
        self.assertFalse(trees._distinct(original, tree(23, 50), caps, 12))
        self.assertFalse(trees._distinct(original, tree(50, 12), caps, 12))
        self.assertTrue(trees._distinct(original, tree(34, 24), caps, 12))
        tight = tree(25, 12)
        self.assertTrue(trees._distinct(tight, tight, caps, 12))

    def test_replanting_preserves_undisturbed_branch(self):
        c, pl, old = tee()
        scene = rules.build_scene(c.par, c.nets, pl, c.index, c.options)
        name, segments = old[0][0]
        taps = scene.pins[name]
        topology = rules.canonical_topology(segments, scene.all_pins[name])
        board = trees.Tracks(scene, landings=True)
        mask = board.masks(name, {})
        with patch.object(trees, "_orders", return_value=[]):
            proposed = list(trees._alternatives(board, mask, taps, topology, set(), perf_counter()+1))
        self.assertTrue(proposed)
        for candidate in proposed:
            self.assertTrue(trees._covers_fixed(scene, name, candidate))
            self.assertIn(((200, 160), (200, 220)), candidate)
        self.assertFalse(list(trees._cuts(taps, topology, set(topology["segments"]))))

    def test_hub_and_farthest_both_reach_true_taps(self):
        for flip in (True, False):
            c, pl, old = tee(flip)
            snapshot = deepcopy((old, c.options))
            name, route = list(trees.refine(c, pl, old, perf_counter()+1))[-1]
            self.assertEqual((old, c.options), snapshot)
            paths, metrics, proof = validate_final_routes(
                c.par, c.nets, pl, c.index, route[0], c.options)
            scene = rules.build_scene(c.par, c.nets, pl, c.index, c.options)
            self.assertTrue(trees._covers_fixed(scene, name, dict(paths)[name]))
            self.assertEqual(metrics["crossings"], 0)
            self.assertLess(metrics["bends"], old[1]["bends"])
            self.assertTrue(proof["valid"])
            self.assertFalse(list(trees.refine(c, pl, route, perf_counter()+1)))

    def test_failure_in_second_pass_cannot_modify_the_first(self):
        c, pl, before = tee()
        snapshot = deepcopy(before)
        budget = Mock()
        budget.remaining.return_value = 2
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), before)
        with patch.object(trees.Tracks, "join", return_value=None):
            self.assertIsNone(delivery._rebuild_trunks(c, row, None, budget, 0, {}))
        def risk(_):
            return dict(status="valid", assignment=dict(ambiguous=1))
        self.assertIsNone(delivery._rebuild_trunks(c, row, risk, budget, 0, {}))
        revised = delivery._rebuild_trunks(c, row, None, budget, 0, {})
        self.assertEqual(revised[5]["trunk_plan"]["nets"], ["sig"])
        self.assertNotIn("trunk_plan", row[5])
        self.assertEqual(snapshot, before)

    def test_timeout_and_module_guides(self):
        c, pl, old = tee()
        saved = deepcopy(old)
        with self.assertRaises(FAILURES):
            list(trees.refine(c, pl, old, perf_counter()-1))
        pl.passive_module_guides = {1: {"routes": dict(old[0])}}
        self.assertFalse(list(trees.refine(c, pl, old, perf_counter()+1)))
        self.assertEqual(saved, old)

    def test_partial_guide_allows_growth_only_around_the_protected_arc(self):
        c, pl, old = tee()
        fixed = ((200, 220), (200, 164))
        name = old[0][0][0]
        pl.passive_module_guides = {1: {"routes": dict(old[0]), "internal_routes": {name: [fixed]}}}
        net, after = list(trees.refine(c, pl, old, perf_counter()+1))[-1]
        self.assertEqual(net, name)
        self.assertTrue(trees._covered(fixed, rules.canonical_topology(dict(after[0])[net])["runs"]))
        self.assertLess(after[1]["bends"], old[1]["bends"])
        for protected in [((200, 160), (220, 160)), ((100, 0), (190, 0))]:
            pl.passive_module_guides[1]["internal_routes"][name] = [protected]
            self.assertFalse(list(trees.refine(c, pl, old, perf_counter()+1)))

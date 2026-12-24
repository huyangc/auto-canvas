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
    def test_different_seeds_after_reversal(self):
        c, pl, before = tee()
        scene = rules.build_scene(c.par, c.nets, pl, c.index, c.options)
        pins = scene.pins[before[0][0][0]]
        starts = list(trees._starts(pins))
        self.assertEqual(starts, list(trees._starts(pins[::-1])))
        self.assertGreaterEqual(len(starts), 3)
        self.assertEqual(len(starts), len({(p.point, q.point) for p, q in starts}))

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

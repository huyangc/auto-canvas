"""Compare broad-phase rejection with exhaustive geometry, including illegal wires."""

import unittest
from random import Random
from unittest.mock import patch

from netlist2schematic.routing import routing_rules as rules


class BroadPhase(unittest.TestCase):
    def compare(self, scene, routes):
        actual = rules.analyze_routes(routes, scene)
        with patch.object(rules, "_within_wire_box", return_value=True):
            exhaustive = rules.analyze_routes(routes, scene)
        self.assertEqual(exhaustive, actual)
        return actual

    def test_closed_boundary(self):
        for k in [0, 1]:
            pt = lambda x, y: (x, y) if k else (y, x)
            self.assertTrue(rules._within_wire_box(pt(0, 0), pt(8, 0), pt(20, -1), pt(20, 3), 12))
            self.assertFalse(
                rules._within_wire_box(pt(0, 0), pt(8, 0), pt(20.1, -1), pt(20.1, 3), 12)
            )
            self.assertTrue(rules._within_wire_box(pt(0, 0), pt(0, 0), pt(-3, 12), pt(9, 12), 12))

    def test_clearance_and_reversed_supply(self):
        for radius in [5, 12, 34]:
            for delta in [-0.01, 0, 0.01, 10]:
                fixed = ((70, 0), (0, 0))
                scene = rules.Scene(
                    options=rules.RoutingOptions(cross_clearance=radius),
                    all_pins={"p": [(35, 0)], "a": [(35, 70)]},
                    power_nets={"p"},
                    fixed_segments={"p": [fixed]},
                )
                out = self.compare(scene, {"a": [((35, 70), (35, radius + delta))]})
                if delta < 0:
                    self.assertIn("structure_clearance", {d["kind"] for d in out["violations"]})

    def test_subdivided_overlaps_and_true_crossings(self):
        rnd = Random(67)
        for _ in range(40):

            def line():
                x, y = (rnd.randrange(-30, 30) * 3.25 for _ in range(2))
                amount = rnd.randint(-45, 45)
                return ((x, y), (x + amount, y) if rnd.randrange(2) else (x, y + amount))

            routes = {str(k): [line() for _ in range(4)] for k in range(5)}
            fixed = {k: [(b, a) for a, b in spans[:2]] for k, spans in routes.items()}
            routes["bar"] = [((30, 0), (0, 0)), ((0, 0), (-30, 0))]
            routes["link"] = [((0, -30), (0, 30))]
            scene = rules.Scene(
                options=rules.RoutingOptions(
                    cross_clearance=rnd.randrange(3, 25), edge_clearance=rnd.randrange(1, 18)
                ),
                fixed_segments=fixed,
            )
            self.assertGreater(self.compare(scene, routes)["crossings"], 0)

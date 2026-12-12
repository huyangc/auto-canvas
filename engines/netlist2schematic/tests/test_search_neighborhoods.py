"""The broad phase must preserve even the exact blocker sets of the oracle."""
from random import Random
import os
import unittest
from unittest.mock import patch

from netlist2schematic.routing import search_neighborhoods as local
from netlist2schematic.routing.orthogonal_router import route_scene
from netlist2schematic.routing.routing_rules import Pin, RoutingOptions, Scene, analyze_routes


class SearchNeighborhoodTests(unittest.TestCase):
    def scene(self, **kwargs):
        with patch.dict(os.environ, {local.FLAG: local.MODE}):
            return Scene(**kwargs)

    def test_reference_agreement_with_custom_spacing_and_negative_tiles(self):
        rng = Random(4781)
        for quiet in (5., 12., 39.5):
            scene = self.scene(options=RoutingOptions(cross_clearance=quiet, edge_clearance=15.),
                power_nets={'supply'}, marker_rects=[('supply', (-15, -19, 0, -8))],
                body_rects=[(3, (-141, -12, -33, 34)), (5, (35, 20, 99, 50))],
                all_pins={'n': [(5, 12)], 'm': [(-32, 0), (32, 80)]},
                fixed_segments={'supply': [((0, -8), (0, 10))],
                                'm': [((32, 80), (45, 80))]})
            geometry = {'m': [((-32, 0), (120, 0)), ((0, 0), (0, 80))],
                        'n': [((40, 52), (40, -40)), ((40, 52), (69, 52))]}
            ref = scene.prepare_occupied(geometry)
            fast = scene.prepare_occupied(geometry)
            fast.prepare_search(scene)
            self.assertIsNotNone(fast.neighborhoods)
            for _ in range(900):
                a = (rng.randint(-180, 140), rng.randint(-100, 100))
                step = rng.choice((0, -32, 32, 1, -19.5, 45, -150))
                b = (a[0]+step, a[1]) if rng.randrange(2) else (a[0], a[1]+step)
                net = rng.choice(('n', 'test', 'supply', 'm'))
                self.assertEqual(scene.edge_check(net, a, b, ref), scene.edge_check(net, a, b, fast))
                self.assertEqual(scene.vertex_check(net, a, ref), scene.vertex_check(net, a, fast))

    def test_x_has_directional_cost_and_junction_stays_protected(self):
        scene = self.scene()
        occ = scene.prepare_occupied({'other': [((-100, 0), (100, 0)), ((-32, 0), (-32, 80))]})
        occ.prepare_search(scene)
        for a, b, cost in [((32, -12), (32, 0), 1), ((32, 0), (32, -12), 0)]:
            self.assertEqual(scene.edge_check('n', a, b, occ), (True, cost, set()))
        self.assertEqual(scene.edge_check('n', (-60, -11), (-32, -11), occ), (False, 0, {'other'}))
        self.assertFalse(scene.vertex_check('n', (0, 10), occ)[0])
        self.assertTrue(scene.vertex_check('n', (0, 12), occ)[0])

    def test_new_snapshot_for_ripup_or_long_geometry(self):
        scene = self.scene()
        for end, allowed in [(80, False), (10**10, False), (None, True)]:
            occ = scene.prepare_occupied({} if end is None else {'b': [((0, 0), (end, 0))]})
            occ.prepare_search(scene)
            if end == 10**10:
                self.assertIsNone(occ.neighborhoods)
            self.assertEqual(scene.edge_check('a', (12, 0), (18, 0), occ)[0], allowed)

    def test_same_paths_and_expansion_order_with_opt_out(self):
        results = []
        for flag in ('off', local.MODE):
            with patch.dict(os.environ, {local.FLAG: flag}):
                scene = Scene(body_rects=[(2, (36, 0, 64, 60))], pins={
                    'a': [Pin('a', 0, '1', (0, 30), (0, 30), (1, 0)),
                          Pin('a', 1, '1', (96, 30), (96, 30), (-1, 0))]})
                routes, info = route_scene(scene)
                self.assertEqual([], analyze_routes(routes, scene)['violations'])
                results.append((routes, info['expanded_states']))
        self.assertEqual(results[0], results[1])

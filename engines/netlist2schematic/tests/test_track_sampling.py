"""Adaptive first-margin A* never substitutes a coarse miss for a closed port."""
import os
import unittest
from unittest.mock import patch
from time import perf_counter

from netlist2schematic.routing import orthogonal_router as router, track_sampling
from netlist2schematic.routing.routing_rules import RoutingOptions, Scene


class TrackTests(unittest.TestCase):
    def test_protect_actual_start_tree_and_extension_points(self):
        axes = [list(range(31)), list(range(-30, 0))]
        x, y = track_sampling.thin_axes(axes, (1, -29), [[(2, -28), (5, -28)]], [(6, -27)], 12)
        self.assertTrue({1, 2, 5, 6} <= set(x))
        self.assertTrue({-29, -28, -27} <= set(y))
        self.assertTrue(set(x) < set(axes[0]) and set(y) < set(axes[1]))

    def test_sparse_axes_or_over_budget_are_not_reduced(self):
        dense = [range(200), range(200)]
        self.assertIsNotNone(track_sampling.policy(Scene(), dense))
        self.assertIsNone(track_sampling.policy(Scene(), [range(10), range(30)]))
        self.assertIsNone(track_sampling.policy(Scene(), [range(0, 4000, 20)]*2))
        self.assertIsNone(track_sampling.policy(Scene(RoutingOptions(max_nodes=30000)), dense))

    def route(self, scene, margin=150., deadline=None):
        stats = dict(attempts=0, graph_nodes=0, expanded_states=0,
                     track_sampling=dict(pitch=12., searches=0, dense_retries=0,
                                         dense_recoveries=0, broad_misses=0))
        # Only y=6 reaches the gap. The coarse graph contains y=0 and 12.
        with patch.object(router, '_axes', return_value=([0, 6, 12], [0, 6, 12])):
            path, _ = router._find_path(scene, 'n', (0, 0), [((12, 0), (12, 0))],
                                         {}, margin, [], stats, deadline=deadline, precheck_goals=True)
        return path, stats

    def test_missing_thin_channel_retries_full_grid_without_piercing_body(self):
        scene = Scene(body_rects=[(1, (4, -3, 8, 4)), (2, (4, 8, 8, 15))])
        path, stats = self.route(scene)
        self.assertEqual(1, stats['track_sampling']['dense_recoveries'])
        self.assertIsNotNone(path)
        self.assertTrue(all(scene.edge_check('n', a, b, {})[0] for a,b in path))
        again, later = self.route(scene, 300.)
        self.assertEqual(path, again)
        self.assertEqual(0, later['track_sampling']['searches'])

    def test_real_obstruction_budget_and_original_deadline_apply_to_both_graphs(self):
        scene = Scene(body_rects=[(1, (4, -3, 8, 15))])
        self.assertIsNone(self.route(scene)[0])
        with self.assertRaises(router.RoutingFailure):
            self.route(scene, deadline=perf_counter()-1)
        with self.assertRaises(router.RoutingFailure) as caught:
            self.route(Scene(options=RoutingOptions(max_nodes=5)))
        self.assertEqual('graph_node_budget', caught.exception.diagnostics['reason'])

    def test_opt_out_does_not_build_or_mutate_the_scene(self):
        scene = Scene()
        with patch.dict(os.environ, {track_sampling.FLAG:'off'}), patch.object(
                track_sampling,'policy',side_effect=AssertionError('disabled')):
            self.assertNotIn('track_sampling', router.route_scene(scene)[1])
        self.assertFalse(hasattr(scene, 'branch_routing'))

"""Adaptive first-margin A* never substitutes a coarse miss for a closed port."""
from collections import Counter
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

    def test_tight_expansion_limit_preserves_original_search(self):
        axes = [range(200), range(202)]
        scene = Scene(RoutingOptions(max_expansions=600))
        self.assertIsNone(track_sampling.policy(scene, axes))
        self.assertIsNotNone(track_sampling.policy(Scene(), axes))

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

    def test_wide_free_area_cannot_hide_a_narrow_channel(self):
        # The coarse search can explore a large open area yet miss the
        # only passage through the wall, y=54. This is not a trapped pin.
        wall = [(1, (58, -200, 62, 52)), (2, (58, 56, 62, 300))]
        scene = Scene(body_rects=wall)
        axes = [list(range(0, 121, 6))] * 2
        stats = dict(attempts=0, graph_nodes=0, expanded_states=0,
                     track_sampling=dict(pitch=12., searches=0, dense_retries=0,
                                         dense_recoveries=0, broad_misses=0))
        with patch.object(router, '_axes', return_value=axes):
            path, _ = router._find_path(scene, 'n', (120, 0), [((0, 0), (0, 0))],
                                         {}, 150, [], stats, precheck_goals=True)
        self.assertEqual(1, stats['track_sampling']['broad_misses'])
        self.assertIsNotNone(path)
        self.assertEqual(1, stats['track_sampling']['dense_recoveries'])
        self.assertTrue(any(a[1] == b[1] == 54 and a[0] >= 62 and b[0] <= 58 for a, b in path))
        self.assertTrue(all(scene.edge_check('n', a, b, {})[0] for a, b in path))

    def test_broad_miss_does_not_reset_the_expansion_budget(self):
        scene = Scene(options=RoutingOptions(max_expansions=100))
        stats = dict(expanded_states=7, track_sampling=dict(
            pitch=12., searches=0, dense_retries=0, dense_recoveries=0, broad_misses=0))
        limits = []
        def probe(*args, **kwargs):
            limits.append(args[-1])
            stats['expanded_states'] += 80 if len(limits) == 1 else 20
            return None, {}
        with patch.object(router, '_search_axes', side_effect=probe):
            path, _ = router._find_path(scene, 'n', (0, 0), [((1, 1), (1, 1))],
                                         {}, 150, [], stats)
        self.assertIsNone(path)
        self.assertEqual([100, 20], limits)
        self.assertEqual(107, stats['expanded_states'])

    def test_only_a_live_removable_blocker_can_defer_the_full_search(self):
        for removable, expected in (({'wire'}, 1), ({'other'}, 2), (set(), 2)):
            with self.subTest(removable=removable):
                scene = Scene()
                scene._ripup_candidates = removable
                stats = dict(expanded_states=0, track_sampling=dict(
                    pitch=12., searches=0, dense_retries=0, dense_recoveries=0, broad_misses=0))
                def blocked(*args, rejected=None):
                    stats['expanded_states'] += 200
                    if rejected is not None and 'wire' in removable:
                        rejected.append(((0, 0), (10, 0)))
                    return None, Counter({'wire': 1})
                with patch.object(router, '_search_axes', side_effect=blocked) as search:
                    _, blockers = router._find_path(scene, 'n', (0, 0), [((1, 1), (1, 1))],
                        {'wire': [((0, 0), (10, 0))]}, 150, [], stats)
                self.assertEqual(expected, search.call_count)
                self.assertEqual({'wire': 1}, blockers)

    def test_fixed_stub_or_pin_on_otherwise_movable_net_cannot_defer(self):
        stub = ((0, 0), (24, 0))
        scene = Scene(fixed_segments={'a': [stub]}, all_pins={'a': [(0, 0)]})
        scene._ripup_candidates = {'a'}
        occupied = {'a': [stub, ((24, 0), (80, 0))]}
        for trial in [((2, 2), (12, 2)), ((18, 1), None), ((-5, -2), None)]:
            self.assertFalse(track_sampling.removable_blocker(scene, 'b', occupied, [trial], None))
        for trial in [((60, 2), (70, 2)), ((64, 1), None)]:
            self.assertTrue(track_sampling.removable_blocker(scene, 'b', occupied, [trial], None))
        with self.assertRaises(router.RoutingFailure):
            track_sampling.removable_blocker(scene, 'b', occupied, [trial], perf_counter()-1)

    @patch.dict(os.environ, {track_sampling.FLAG: 'adaptive'})
    def test_no_deferral_for_fixed_seeds_last_round_or_shared_scene(self):
        from netlist2schematic.routing.routing_rules import Pin
        for rounds in (0, 1):
            scene = Scene(options=RoutingOptions(max_rounds=rounds),
                          pins={'a': [Pin('a', 0, '1', (0, 0), (0, 0), (1, 0)),
                                      Pin('a', 1, '1', (96, 0), (96, 0), (-1, 0))],
                                'b': [Pin('b', 2, '1', (0, 80), (0, 80), (1, 0))],
                                'c': [Pin('c', 3, '1', (0, 120), (0, 120), (1, 0))]})
            seen = {}
            route = router._route_net
            def capture(trial, net, *args, **kwargs):
                seen[net] = getattr(trial, '_ripup_candidates', set())
                return route(trial, net, *args, **kwargs)
            with patch.object(track_sampling, 'policy', return_value=track_sampling.policy(scene, [range(200)]*2)), \
                    patch.object(router, '_route_net', side_effect=capture):
                router.route_scene(scene, initial_routes={'fixed': [((50, 50), (60, 50))]})
            self.assertEqual({'a': set(), 'b': {'a'} if rounds else set(),
                              'c': {'a'} if rounds else set()}, seen)
            self.assertFalse(hasattr(scene, '_ripup_candidates'))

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

    def test_dense_index_is_private_to_qualifying_searches(self):
        from netlist2schematic.routing import search_neighborhoods as local
        from netlist2schematic.routing.routing_rules import Pin
        for mode,dense,expected in [('dense',False,False),('dense',True,True),
                                    ('local',False,True),('off',True,False)]:
            with self.subTest(mode=mode,dense=dense),patch.dict(os.environ,
                     {track_sampling.FLAG:'adaptive', local.FLAG:mode}):
                scene=Scene(pins={'a':[Pin('a',0,'1',(0,0),(0,0),(1,0)),
                                       Pin('a',1,'1',(96,0),(96,0),(-1,0))]})
                scene.branch_routing=dict(active=False, ownership={})
                sample=track_sampling.policy(scene,[range(200)]*2) if dense else None
                with patch.object(track_sampling,'policy',return_value=sample), \
                     patch.object(local,'build',wraps=local.build) as build:
                    routes,_=router.route_scene(scene)
                self.assertTrue(routes)
                self.assertEqual(expected,build.called)
                self.assertEqual(mode=='local',scene._search_index)

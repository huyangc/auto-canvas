"""Differential checks against the unchanged reference geometry contract."""
from copy import deepcopy
import itertools
import math
import os
import random
import unittest
from unittest.mock import patch

from netlist2schematic.common.retained_strategies import DEFAULTS_FLAG
from netlist2schematic.routing import clearance_math as fast
from netlist2schematic.routing import routing_rules as reference
from netlist2schematic.routing.orthogonal_router import RoutingFailure, route_scene
from tests.test_orthogonal_router import simple_scene


def scene_pair(**kwargs):
    with patch.dict(os.environ, {fast.FLAG: 'off'}):
        old = reference.Scene(**kwargs)
    with patch.dict(os.environ, {fast.FLAG: fast.MODE}):
        new = reference.Scene(**deepcopy(kwargs))
    return old, new


class ClearanceMathTests(unittest.TestCase):
    def check_distances(self, a, b, c, d):
        self.assertEqual(reference.point_segment_distance(c, a, b), fast.point_segment_distance(c, a, b))
        self.assertEqual(reference.segment_distance(a, b, c, d), fast.segment_distance(a, b, c, d))

    def test_finite_rectangular_bounds_match_reference_exactly(self):
        rng = random.Random(90127)
        for _ in range(10000):
            points = [tuple(rng.uniform(-2000,2000) for _ in range(2)) for _ in range(4)]
            self.check_distances(*points)

    def test_epsilon_boundaries_zero_length_reversal_and_extreme_values(self):
        distances = [0., -0., 10., 12., 24., 1e-300, 1e300]
        distances += [v + n*reference.EPS for v in (10.,12.,24.) for n in (-2,-1,1,2)]
        distances += [math.nextafter(v, direction) for v in (10.,12.) for direction in (0.,math.inf)]
        for gap, swap_axes, reverse_first, reverse_second in itertools.product(distances,range(2),range(2),range(2)):
            a,b,c,d = (0.,0.),(100.,0.),(0.,gap),(100.,gap)
            if swap_axes:
                a,b,c,d = (p[::-1] for p in (a,b,c,d))
            if reverse_first:
                a,b = b,a
            if reverse_second:
                c,d = d,c
            self.check_distances(a,b,c,d)
            self.check_distances(a,a,c,d)
            self.check_distances(a,b,c,c)

    def test_full_scene_edge_blockers_and_crossing_counts_are_identical(self):
        options = reference.RoutingOptions(cross_clearance=18, edge_clearance=8, grid_step=3)
        pin = reference.Pin('a',0,'P',(0,0),(24,0),(1,0))
        old,new = scene_pair(options=options, body_rects=[(0,(-20,-20,20,20)),(1,(80,40,100,60))],
            pins={'a':[pin]}, fixed_segments={'a':[pin.stub],'b':[((60,60),(80,60))],
                'vdd':[((100,-20),(100,0))]}, power_nets={'vdd'},
            marker_rects=[('vdd',(90,-40,110,-20))], all_pins={'a':[(0,0)],'b':[(60,60)]})
        occupied={'a':[((24,0),(50,0))],
                  'b':[((-40,80),(120,80)),((0,80),(0,120)),((120,80),(120,120))],
                  'c':[((-40,-60),(-40,40)),((-40,-60),(100,-60))]}
        prepared = [s.prepare_occupied(occupied) for s in (old,new)]
        rng = random.Random(90128)
        for _ in range(2500):
            a = (rng.randint(-80,160), rng.randint(-80,160))
            b = (a[0],rng.randint(-80,160)) if rng.randrange(2) else (rng.randint(-80,160),a[1])
            net = rng.choice(('a','b','vdd','new'))
            self.assertEqual(old.edge_check(net,a,b,prepared[0]), new.edge_check(net,a,b,prepared[1]))
            self.assertEqual(old.vertex_check(net,a,prepared[0]), new.vertex_check(net,a,prepared[1]))

    def test_policy_is_per_scene_and_can_be_disabled_without_changing_options(self):
        with patch.dict(os.environ, {DEFAULTS_FLAG:'off'}, clear=True):
            old = reference.Scene()
            with patch.dict(os.environ, {fast.FLAG:fast.MODE}):
                new = reference.Scene()
            self.assertFalse(old._direct_clearance)
            self.assertTrue(new._direct_clearance)
            self.assertTrue(deepcopy(new)._direct_clearance)
            self.assertEqual(old.options,new.options)
            with patch.dict(os.environ, {fast.FLAG:'unsupported'}):
                self.assertFalse(reference.Scene()._direct_clearance)

    def test_full_astar_without_wall_cutoffs_has_identical_routes_and_state_counts(self):
        outputs=[]
        for mode in ('off',fast.MODE):
            with patch.dict(os.environ, {fast.FLAG:mode}):
                scene=simple_scene({'a':[(0,0),(100,0),(100,100)]},
                    [(20,-10,40,30),(60,-30,80,10)])
                routes,stats=route_scene(scene)
            self.assertEqual([],reference.analyze_routes(routes,scene)['violations'])
            outputs.append((routes,{k:stats[k] for k in ('expanded_states','attempts','reroute_rounds','graph_nodes')}))
        self.assertEqual(*outputs)

    def test_search_budget_failure_is_unchanged(self):
        for mode in ('off',fast.MODE):
            with patch.dict(os.environ, {fast.FLAG:mode}):
                scene=simple_scene({'a':[(0,0),(100,0)]},options=reference.RoutingOptions(max_nodes=1))
            with self.assertRaises(RoutingFailure) as caught:
                route_scene(scene)
            self.assertEqual(caught.exception.diagnostics['reason'],'graph_node_budget')

    def test_fast_search_does_not_replace_the_final_geometry_oracle(self):
        with patch.dict(os.environ, {fast.FLAG:fast.MODE}):
            scene=reference.Scene()
        with (patch.object(fast,'segment_distance',side_effect=AssertionError('Final analysis uses the reference')),
              patch.object(fast,'point_segment_distance',side_effect=AssertionError('Final analysis uses the reference'))):
            analysis=reference.analyze_routes([('a',[((0,0),(40,0))]),
                                               ('b',[((20,0),(60,0))])],scene)
        self.assertIn('overlap',{v['kind'] for v in analysis['violations']})


if __name__ == '__main__':
    unittest.main()

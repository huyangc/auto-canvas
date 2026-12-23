"""Geometric checks for optional shared-signal trunk search."""
import unittest
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import patch

from netlist2schematic.routing.routing_rules import Pin, Scene, analyze_routes
from netlist2schematic.plugins.composition.tracks import Tracks
from netlist2schematic.synthesis import span_tree as span


def branch(sign=1, offset=0, net="signal"):
    def point(x, y):
        return (sign*x + offset, y + 44)
    pins = [
        Pin(net, 0, "D", point(0, 0), point(0, 18), (0, 1)),
        Pin(net, 1, "D", point(160, 0), point(160, 18), (0, 1)),
        Pin(net, 2, "G", point(90, 100), point(90, 82), (0, -1)),
    ]
    origin = min(p.point[0] for p in pins)
    scene = Scene(pins={net: pins}, all_pins={net: [p.point for p in pins]},
                  bounds=(origin, 0, origin+160, 160),
                  fixed_segments={net: [p.stub for p in pins]})
    return scene, pins


class SpanTreeTests(unittest.TestCase):
    def test_span_and_tap_are_a_connected_tree_after_reordering(self):
        for sign, shift, name in [(1, 0, "x"), (-1, -120, "renamed")]:
            scene, pins = branch(sign, shift, name)
            starts = list(span._starts(pins))
            self.assertEqual(starts, list(span._starts(pins[::-1])))
            u, v = starts[0]
            self.assertEqual({u.component, v.component}, {0, 1})
            board = Tracks(scene)
            tree = span._tree(board, pins, board.masks(name, {}), u, v, perf_counter()+1)
            self.assertEqual(1, len(tree['junction_points']))
            self.assertEqual(set(p.point for p in pins), tree['pin_points'])
            self.assertEqual(len(tree['adjacency']) - 1, len(tree['segments']))
            self.assertFalse(analyze_routes([(name, tree['segments'])], scene)['violations'])

    def test_blocked_seed_and_timeout_never_modify_input(self):
        scene, pins = branch()
        board = Tracks(scene)
        before = repr(pins)
        masks = board.masks('signal', {})
        for plane in masks[0]:
            plane[:] = b'\1' * board.n
        self.assertIsNone(span._tree(board, pins, masks, pins[0], pins[1], perf_counter()+1))
        self.assertEqual(before, repr(pins))
        draft = SimpleNamespace(pose=SimpleNamespace(scene=scene))
        self.assertIs(span.reroot(None, draft, perf_counter()-1, {}), draft)

    def test_guide_is_not_replaced(self):
        scene, pins = branch()
        draft = SimpleNamespace(pose=SimpleNamespace(
            scene=scene, placement=SimpleNamespace(passive_module_guides=True)),
            paths=[("signal", [p.stub for p in pins])], metrics={"bends": 4})
        c = SimpleNamespace(par=None, nets=None, index=None)
        with patch("netlist2schematic.plugins.passive_skeleton.module_connections.complete_routes",
                   return_value=dict(draft.paths)), patch.object(span, 'Tracks') as factory:
            self.assertIs(span.reroot(c, draft, perf_counter()+1, {}), draft)
            factory.assert_not_called()

    def test_gain_must_survive_length_and_supply_checks(self):
        def plan(cost, length, crossings=2, bends=8, over=0, blocked=0):
            return SimpleNamespace(score=cost, detail=dict(over=over, blocked_rails=blocked),
                                   metrics=dict(wirelength=length, crossings=crossings, bends=bends))
        base = plan(1200, 1000)
        self.assertTrue(span._prefer(base, plan(1100, 1004, bends=6)))
        for trial in (plan(900, 1052, bends=5), plan(900, 865, crossings=3),
                      plan(850, 945, over=24), plan(700, 850, blocked=1),
                      plan(1000, 995), plan(1201, 920)):
            self.assertFalse(span._prefer(base, trial))

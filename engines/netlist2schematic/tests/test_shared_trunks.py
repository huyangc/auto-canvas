"""Exercise the independent shared-tree sketches using synthetic contacts."""
from dataclasses import replace
from time import perf_counter
from unittest import TestCase
from unittest.mock import patch

from netlist2schematic.routing.routing_rules import Pin, Scene, canonical_topology
from netlist2schematic.synthesis import trunks


def contacts():
    return [Pin('n', 0, 'A', (0, 0), (20, 0), (1, 0)),
            Pin('n', 1, 'B', (260, 0), (240, 0), (-1, 0)),
            Pin('n', 2, 'C', (110, 80), (110, 60), (0, -1))]


class SharedTrunk(TestCase):
    def test_roots_stable_after_relabel_and_reorder(self):
        pins = contacts()
        other = [replace(p, component=9-i, net="signal") for i, p in enumerate(pins[::-1])]

        def plans(ps):
            return [tuple(pin.point for pin in pair) for pair in trunks.plans(ps)]

        self.assertEqual(plans(pins), plans(other))
        self.assertEqual(plans(pins)[0], ((0, 0), (260, 0)))
        self.assertEqual(len(set(plans(pins[:2]))), 2)
        self.assertEqual(len(plans(pins)), len(set(plans(pins))))

    def test_t_connection_with_existing_tracks(self):
        pins = contacts()
        scene = Scene(pins={'n': pins}, all_pins={'n': [p.point for p in pins]},
                      bounds=(0, 0, 260, 80), fixed_segments={'n': [p.stub for p in pins]})
        board = trunks.Tracks(scene, landings=True)
        t = trunks.grow(board, pins[:2], pins, board.masks('n', {}), perf_counter()+1)
        self.assertEqual(trunks.length(t['runs']), 340)
        self.assertEqual(trunks.turns(t), 0)
        self.assertEqual(len(t["adjacency"][110, 0]), 3)
        self.assertEqual(set(t['pin_points']), {p.point for p in pins})

    def test_dead_end_cycle_and_spur_are_rejected(self):
        pins = contacts()[:2]
        main = [((20, 0), (240, 0))]
        extra = [((30, 0), (30, 20)), ((30, 20), (40, 20)), ((40, 20), (40, 0))]
        for lines in (None, main + extra, main + extra[:1]):
            with patch.object(trunks.Tracks, "join", return_value=lines):
                self.assertIsNone(trunks.grow(trunks.Tracks, pins, pins, None, perf_counter()+1))

    def test_change_must_pay_for_crossing_and_stay_inside_corridor(self):
        a, b = (0, 0), (260, 0)

        def route(h):
            via = [a, (0, h), (260, h), b]
            return canonical_topology(list(zip(via, via[1:])), [a, b])

        new = canonical_topology([(a, b)], [a, b])
        base, trial = (700, 0, 0, 0), (410, 1, 0, 0)
        self.assertTrue(trunks.worthwhile(base, trial, route(100), new))
        self.assertFalse(trunks.worthwhile(base, trial, route(50), new))
        self.assertFalse(trunks.worthwhile(base, (410, 2, 0, 0), route(100), new))
        self.assertFalse(trunks.worthwhile(base, (410, 0, 100, 0), route(100), new))

    def test_time_cap_shared_and_partial_sketch_rolled_back(self):
        draft = object()
        log = {}
        with patch.object(trunks, '_choices', side_effect=lambda *a: trunks.check_deadline(0)):
            self.assertIs(trunks.refine(None, draft, perf_counter()+1, log), draft)
        self.assertEqual(log['shared_trunks'][0]['reason'], 'quality_time_budget')
        log['shared_trunks'][0]['seconds'] = .49
        with patch.object(trunks, '_choices') as pick:
            self.assertIs(trunks.refine(None, draft, perf_counter()+1, log), draft)
            self.assertIs(trunks.refine(None, draft, 0, {}), draft)
            pick.assert_not_called()

    def test_trial_may_not_move_other_nets_to_release_a_name(self):
        from unittest.mock import Mock
        from netlist2schematic.synthesis import engine

        search = Mock(complete_frame=None, cleanup=())
        state = object()
        signal = ([], {}, {"router": "fake"})

        def failed(*args, **kwargs):
            args[6].update(occupied=True)

        with patch.object(engine, "polish", side_effect=failed), \
                patch.object(engine, "package"), patch.object(engine, "reserve", return_value=[]) as repair:
            stamp = {}
            self.assertIsNone(engine.Search.finish(search, state, signal, stamp, local_tree=True))
            self.assertEqual(stamp["outcome"], "trunk_label_conflict")
            self.assertIsNone(search.complete_frame)
            repair.assert_not_called()
            search.budget.remaining.return_value = 5
            engine.Search.finish(search, state, signal, {})
            repair.assert_called_once()
            self.assertIs(search.complete_frame, state)

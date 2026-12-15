"""Version seven must keep its support fixed and distinguish long local detours."""

import unittest

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.axis_reading import reading
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.passages import (
    dual_commands,
    feedback_pairs,
    receivers,
    shared_feeds,
)
from netlist2schematic.plugins.composition.topology import compile_model


class CorridorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def circuit(self, items):
        parts = [
            dict(
                id=str(i),
                symbol=t,
                nodes=dict(
                    zip(
                        ("C", "B", "E")
                        if t in ("pnp", "npn")
                        else ("D", "G", "S")
                        if len(pins) == 3
                        else ("1", "2"),
                        pins,
                    )
                ),
            )
            for i, (t, *pins) in enumerate(items)
        ]
        return compile_model(self.par, parts)

    def line(self, move=None):
        m = self.circuit(
            [
                ("pmos", "tap", "in", "vdd"),
                ("nmos", "tap", "b", "0"),
                ("pmos", "out", "load", "vdd"),
                ("nmos", "out", "tap", "0"),
                ("resistor", "tap", "a"),
                ("capacitor", "a", "out"),
            ]
        )
        from netlist2schematic.plugins.composition.geometry import direction

        def pose(i, x, y, o):
            return (x - self.par.pin_pos(m.types[i], o, "D")[0], y, o)

        slots = {
            0: pose(0, 0, 100, 0),
            1: pose(1, 0, 212, 1),
            2: pose(2, 210, 0, 1),
            3: pose(3, 210, 310, 0),
            4: (70, 156, direction(self.par, m.types[4], "1", "west")),
            5: (144, 156, direction(self.par, m.types[5], "1", "west")),
        }
        if move:
            move(slots)
        self.assertEqual(len(list(feedback_pairs(m))), 1)
        p = placement(self.par, m.comps, slots)
        return reading(m, p, correspondence(m))

    def test_grade_only_ordered_passages_with_two_true_contacts(self):
        reference = self.line()
        self.assertEqual(reference["raw"]["unused"], 0)
        self.assertEqual(reference["raw"]["passage"], 0)

        def swap(s):
            s[4], s[5] = (s[5][0], *s[4][1:]), (s[4][0], *s[5][1:])

        for move in [
            swap,
            lambda s: s.update({5: (144, 240, s[5][2])}),
            lambda s: s.update({2: (410, 0, 1)}),
            lambda s: s.update({4: (70, 156, 0)}),
        ]:
            with self.subTest(move=move):
                other = self.line(move)
                self.assertEqual(reference["support"], other["support"])
                self.assertGreater(other["raw"]["unused"], 1)
                self.assertEqual(other["raw"]["passage"], 1)

    def test_cannot_extend_credit_to_empty_unrelated_tiers(self):
        score = self.line(lambda s: s.update({3: (s[3][0], 650, 0)}))
        self.assertGreater(score["raw"]["unused"], 2.5)

    def test_compensation_is_not_tail_current(self):
        parts = [
            ("nmos", "a", "b", "p"),
            ("nmos", "b", "b", "p"),
            ("capacitor", "a", "p"),
            ("current-source", "p", "0"),
        ]
        m = self.circuit(parts)
        self.assertEqual(len(list(shared_feeds(m, correspondence(m)))), 1)
        m = self.circuit(parts + [("current-source", "p", "0")])
        self.assertEqual(list(shared_feeds(m, correspondence(m))), [])

    def test_complementary_command_needs_unbranched_path(self):
        parts = [("pmos", "a", "x", "vdd"), ("pmos", "b", "y", "a"), ("nmos", "b", "x", "0")]
        m = self.circuit(parts)
        self.assertEqual(list(dual_commands(m)), [(0, 2)])
        m = self.circuit(parts + [("nmos", "b", "z", "0")])
        self.assertEqual(list(dual_commands(m)), [])

    def test_matched_relay_uses_actual_control_destinations(self):
        parts = [
            ("pmos", "l", "b", "vdd"),
            ("pmos", "r", "b", "vdd"),
            ("nmos", "x", "l", "0"),
            ("nmos", "y", "r", "0"),
        ]
        self.assertEqual(list(receivers(self.circuit(parts))), [(2, 3)])
        self.assertEqual(list(receivers(self.circuit(parts + [("nmos", "z", "r", "0")]))), [])

    def test_two_bipolar_receivers_can_share_their_collector_supply(self):
        parts = [
            ("pmos", "l", "b", "vdd"),
            ("pmos", "r", "b", "vdd"),
            ("pnp", "0", "l", "a"),
            ("pnp", "0", "r", "b2"),
        ]
        m = self.circuit(parts)
        self.assertEqual(list(receivers(m)), [(2, 3)])

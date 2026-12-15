"""Parallel passive groups are measured on their actual end nets."""

import unittest
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.fanouts import fanouts, stars
from netlist2schematic.plugins.composition.topology import compile_model


class FanoutTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def circuit(self, items):
        parts = [
            dict(
                id=str(i),
                symbol=t,
                nodes=dict(zip(("+", "-") if t == "current-source" else ("1", "2"), pins)),
            )
            for i, (t, *pins) in enumerate(items)
        ]
        return compile_model(self.par, parts)

    @staticmethod
    def star(tap):
        return [
            ("resistor", "vdd", tap + "x"),
            ("inductor", tap + "x", tap),
            ("current-source", tap, "0"),
            ("capacitor", tap, "vdd"),
            ("capacitor", tap, "0"),
            ("resistor", tap, "0"),
        ]

    def test_unbroken_arms_and_reflected_hubs(self):
        m = self.circuit(self.star("a") + self.star("b"))
        self.assertEqual(len(stars(m)), 2)
        p = next(fanouts(self.par, m, perf_counter() + 2))
        self.assertEqual(len(p.comp_at), 12)

        def x(k):
            return p.pos_of(k)[0]

        self.assertTrue(max(map(x, range(6))) < min(map(x, range(6, 12))))
        self.assertEqual(x(0), x(1))
        self.assertEqual(x(6), x(7))
        self.assertEqual(p.pin_dir(2, "+"), "west")
        self.assertEqual(p.pin_dir(8, "+"), "east")
        self.assertEqual(list(fanouts(self.par, m, 0)), [])

    def test_no_partition_through_shared_signal_or_floating_loop(self):
        for extra in [
            [("resistor", "a", "b")],
            [("resistor", "w", "v"), ("capacitor", "v", "w")],
            [("resistor", "ax", "0")],
        ]:
            m = self.circuit(self.star("a") + self.star("b") + extra)
            self.assertFalse(stars(m))

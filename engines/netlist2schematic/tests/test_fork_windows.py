"""The width of real, paired side columns is not always unused space."""

import unittest
from copy import deepcopy

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.passages import fork_windows, interior_span
from netlist2schematic.plugins.composition.topology import compile_model


def fork():
    def device(name, top, g, bottom, pos=False):
        d, s = (bottom, top) if pos else (top, bottom)
        return dict(id=name, symbol="pmos" if pos else "nmos", nodes=dict(D=d, G=g, S=s))

    return [
        device("a", "inlet", "one", "tail"),
        device("b", "mate", "two", "tail"),
        device("feed", "tail", "bias", "0"),
        device("left", "vdd", "top", "inlet", True),
        device("right", "vdd", "top", "mate", True),
        device("lf", "inlet", "tap", "positive", True),
        device("rf", "mate", "tap", "negative", True),
        device("lt", "positive", "low", "0"),
        device("rt", "negative", "low", "0"),
    ]


class TestWindow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def windows(self, cs):
        m = compile_model(self.par, cs)
        return dict(fork_windows(m, correspondence(m)))

    def test_connected_columns(self):
        windows = self.windows(fork())
        self.assertIn(frozenset((3, 4)), windows)
        self.assertIn(frozenset((7, 8)), windows)
        for post in [(3, 4), (7, 8)]:
            window = windows[frozenset(post)]
            y = [120, 120, 210, 10, 10, 110, 110, 260, 260]
            for sign in [-1, 1]:
                x = [200 + sign * t for t in [-50, 50, 0, -140, 140, -140, 140, -140, 140]]
                self.assertGreater(interior_span(x, y, *post, window), 120)
                x[0] += 35
                self.assertEqual(interior_span(x, y, *post, window), 0)
                x[0] -= 35
                x[5] -= 28
                self.assertEqual(interior_span(x, y, *post, window), 0)

    def test_diode_and_non_pairs_get_no_allowance(self):
        cs = deepcopy(fork())
        for i in (3, 4):
            cs[i]["nodes"]["G"] = "inlet"
        self.assertNotIn(frozenset((3, 4)), self.windows(cs))
        self.assertEqual(interior_span([], [], 5, 6, None), 0)

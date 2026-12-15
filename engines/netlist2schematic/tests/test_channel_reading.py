"""Version six must keep its support fixed and distinguish long local detours."""

import unittest
from types import SimpleNamespace

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.axis_reading import reading
from netlist2schematic.plugins.composition.channel_reading import (
    controls,
    stages,
    traces,
)
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.topology import compile_model


class ChannelReadingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def circuit(self, items):
        parts = [
            dict(
                id=str(i),
                symbol=t,
                nodes=dict(zip(("D", "G", "S") if len(pins) == 3 else ("1", "2"), pins)),
            )
            for i, (t, *pins) in enumerate(items)
        ]
        return compile_model(self.par, parts)

    def test_gate_support_does_not_disappear_on_wide_layout(self):
        m = self.circuit(
            [
                ("pmos", "a", "a", "vdd"),
                ("pmos", "b", "a", "vdd"),
                ("resistor", "a", "0"),
                ("resistor", "b", "0"),
            ]
        )
        g = correspondence(m)

        def evaluate(w):
            p = placement(self.par, m.comps, {i: ((i % 2) * w, i // 2 * 100, 0) for i in range(4)})
            return reading(m, p, g)

        x, y = evaluate(120), evaluate(300)
        self.assertEqual(x["support"], y["support"])
        self.assertEqual(x["support"]["face"], 1)
        self.assertEqual(x["raw"]["face"], y["raw"]["face"])

    def test_shared_source_is_not_owned_by_either_control(self):
        parts = [("voltage-source", "a", "0"), ("nmos", "x", "a", "0"), ("resistor", "vdd", "x")]
        self.assertEqual(list(controls(self.circuit(parts))), [(1, 0, "1")])
        self.assertFalse(list(controls(self.circuit(parts + [("nmos", "out", "a", "0")]))))

    def test_compensation_requires_tap_and_driver_return(self):
        parts = [
            ("resistor", "vdd", "tap"),
            ("nmos", "tap", "in", "0"),
            ("pmos", "out", "tap", "vdd"),
            ("nmos", "out", "bias", "0"),
            ("capacitor", "out", "k"),
            ("resistor", "k", "tap"),
        ]
        x = stages(self.circuit(parts))
        self.assertEqual(set(x), {"out"})
        self.assertEqual(x["out"][0], ("tap", 2, ((5, "tap"), (4, "k"))))
        self.assertFalse(stages(self.circuit(parts + [("resistor", "k", "0")])))
        parts[2] = ("pmos", "out", "unrelated", "vdd")
        self.assertFalse(stages(self.circuit(parts)))

    def test_local_detour_hidden_inside_the_drawing_envelope(self):
        m = SimpleNamespace(comps=[1, 2, 3], taps={"n": [(0, "a"), (1, "b")]})
        spots = [(0, 0), (100, 0), (400, 400)]
        pl = SimpleNamespace(pos_of=spots.__getitem__, pin_world=lambda i, k: spots[i])

        def info(y):
            seq = [(0, 0), (0, y), (100, y), (100, 0)]
            return traces(m, pl, [("n", list(zip(seq, seq[1:])))])

        self.assertEqual(info(20)["worst"], 0)
        self.assertEqual(info(122)["exterior"], 0)
        self.assertGreater(info(122)["excursion"], 100)
        self.assertGreater(info(-122)["exterior"], 100)

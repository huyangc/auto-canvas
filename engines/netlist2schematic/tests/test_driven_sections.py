"""Ordered branch frames from conductive outputs driving other gates."""

import unittest
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.driven_sections import (
    directions,
    driven_sections,
)
from netlist2schematic.plugins.composition.topology import compile_model


def inverter(g, d, negative=False):
    return [
        dict(
            id=t + d,
            symbol=t,
            nodes={"C": d, "B": g, "E": s} if negative else {"D": d, "G": g, "S": s},
        )
        for t, s in (
            [("npn", "0"), ("pnp", "vdd")] if negative else [("nmos", "0"), ("pmos", "vdd")]
        )
    ]


class ByControls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def test_stage_column_order_independent_of_declaration(self):
        for rev in (False, True):
            for bjt in (False, True):
                nets = "zapt" if rev else "bcxd"
                cs = [item for u, v in zip(nets, nets[1:]) for item in inverter(u, v, bjt)]
                m = compile_model(self.par, cs[::-1] if rev else cs)
                g = correspondence(m)
                pl = next(driven_sections(self.par, m, g, perf_counter() + 1))
                xs = []
                for stage in nets[1:]:
                    pin = "C" if bjt else "D"
                    legs = [i for i in m.gates if m.nodes[i][pin] == stage]
                    points = [pl.pin_world(i, pin)[0] for i in legs]
                    self.assertEqual(len(set(points)), 1)
                    self.assertEqual(len(legs), 2)
                    for i in legs:
                        self.assertEqual(pl.orient[i], 0)
                    xs.append(points[0])
                self.assertEqual(sorted(set(xs)), xs)
                self.assertFalse(list(driven_sections(self.par, m, g, 0)))

    def test_mutual_feedback_and_shared_gate_are_not_stages(self):
        for cs in [
            inverter("c", "a") + inverter("a", "c"),
            inverter("start", "a") + inverter("start", "b"),
        ]:
            m = compile_model(self.par, cs)
            self.assertIsNone(directions(m, correspondence(m)))

    def test_two_sources_in_one_driver_block_do_not_infer_precedence(self):
        tapped = inverter("a", "c")
        tapped[1]["nodes"]["G"] = "b"
        cs = inverter("q", "a") + inverter("p", "b") + tapped + inverter("c", "r")
        m = compile_model(self.par, cs)
        self.assertIsNone(directions(m, correspondence(m)))

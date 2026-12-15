"""A two-sided mirror uses both branches, including under polarity reversal."""

import unittest
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.replicas import replicas, wrap
from netlist2schematic.plugins.composition.topology import compile_model


def amplifier(inv, with_accessory=True):
    a, b = ("vdd", "0") if inv else ("0", "vdd")
    cs = []

    def mos(d, g, s, high=False):
        cs.append(
            dict(
                id=str(len(cs)), symbol="pmos" if high != inv else "nmos", nodes=dict(D=d, G=g, S=s)
            )
        )

    for tap, pin, leg in [("u", "left", "bias"), ("v", "right", "signal")]:
        mos(tap, pin, "stem")
        mos(tap, tap, b, True)
        mos(leg, tap, b, True)
        mos(leg, "bias", a)
    mos("stem", "stemBias", a)
    if with_accessory:
        mos("stemBias", "stemBias", a)
        cs.append(dict(id="q", symbol="resistor", nodes={"1": b, "2": "stemBias"}))
    return cs


class PairedReturns(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def test_nested_axis_follows_ports_without_device_keys(self):
        for inv in [True, False]:
            for rev in [True, False]:
                for extra in [True, False]:
                    cs = amplifier(inv, extra)
                    if rev:
                        cs.reverse()
                        for i, v in enumerate(cs):
                            v["id"] = "z" + str(i)
                            v["nodes"] = {
                                p: n if n in ("0", "vdd") else "renamed" + n
                                for p, n in v["nodes"].items()
                            }
                    m = compile_model(self.par, cs)
                    g = correspondence(m)
                    ((paths, tail, end, sides),) = wrap(m, g)
                    pl = next(replicas(self.par, m, g, perf_counter() + 1))

                    def pin(k):
                        return pl.pin_world(k, "D")[0]

                    self.assertEqual(2 * pin(tail), sum(pin(q[0]) for q in paths))
                    self.assertEqual(len(cs), len(pl.comp_at))
                    for q, ref, repl, out in paths:
                        self.assertEqual(m.gates[ref], m.gates[repl])
                        self.assertEqual(pin(q), pin(ref))
                        self.assertEqual(pin(out), pin(repl))
                        self.assertGreater(abs(pin(out) - pin(tail)), abs(pin(q) - pin(tail)))
                        self.assertGreater((pin(q) - pin(tail)) * (pin(out) - pin(tail)), 0)
                        self.assertEqual(pl.pos_of(q)[1] > pl.pos_of(ref)[1], not inv)
                    self.assertFalse(list(replicas(self.par, m, g, 0)))

    def test_incomplete_or_ambiguous_side_abstains(self):
        for kind in ("missing", "ambiguous", "broken", "extra"):
            cs = amplifier(False)
            if kind == "missing":
                cs[1]["nodes"]["G"] = "other"
            if kind == "ambiguous":
                cs.append(dict(id="dup", symbol="pmos", nodes={"D": "also", "G": "u", "S": "vdd"}))
            if kind == "broken":
                cs[2]["nodes"]["G"] = "v"
            if kind == "extra":
                cs.append(dict(id="cap", symbol="capacitor", nodes={"1": "u", "2": "signal"}))
            m = compile_model(self.par, cs)
            self.assertFalse(list(replicas(self.par, m, correspondence(m), perf_counter() + 1)))

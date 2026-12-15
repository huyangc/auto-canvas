"""A shared source and a true compensation path must both be present."""

import unittest
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.bias_route import bias_parts, bias_route
from netlist2schematic.plugins.composition.topology import compile_model


def front(reverse=False, dual=False, link=False):
    def part(t, **pins):
        return dict(symbol=t, id="x" + str(len(parts)), nodes=pins)

    def mos(d, g, s, p=False):
        parts.append(part("pmos" if p != dual else "nmos", D=d, G=g, S=s))

    parts = []
    top, base = ("0", "vdd") if dual else ("vdd", "0")
    mos("b", "b", base)
    mos("drain", "b", base)
    mos("stem", "b", base)
    mos("r", "xa", "stem")
    mos("l", "xb", "stem")
    mos("r", "r", top, True)
    mos("l", "r", top, True)
    mos("drain", "l", top, True)
    parts.append(part("current-source", **{"+": top, "-": "b"}))
    if link:
        parts.append(part("resistor", **{"1": "gap", "2": "l"}))
    parts.append(part("capacitor", **{"1": "drain", "2": "gap" if link else "l"}))
    parts.append(part("capacitor", **{"1": "drain", "2": base}))
    return parts[::-1] if reverse else parts


class BiasSupport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def test_flips_polarity_and_uses_real_order_through_link(self):
        for reverse in (False, True):
            for dual in (False, True):
                for link in (False, True):
                    with self.subTest(reverse=reverse, dual=dual, link=link):
                        m = compile_model(self.par, front(reverse, dual, link))
                        g = correspondence(m)
                        branches, end, tail, sink, driver, path, src, ref, loads = bias_parts(m, g)
                        pl = next(bias_route(self.par, m, g, perf_counter() + 2))
                        self.assertEqual(len(pl.comp_at), len(m.names))
                        self.assertEqual(pl.pin_world(sink, "G")[1], pl.pin_world(ref, "G")[1])
                        self.assertEqual(pl.pin_world(sink, "D")[0], pl.pin_world(driver, "D")[0])
                        self.assertEqual(1 + int(link), len(path))
                        for i, j in branches:
                            self.assertEqual(pl.pin_world(i, "D")[0], pl.pin_world(j, "D")[0])
                            self.assertEqual(pl.pos_of(i)[1] > pl.pos_of(j)[1], not dual)
                        route = [branches[-1][0]] + [k for k, n in path] + [driver, loads[0]]
                        xs = [pl.pos_of(k)[0] for k in route]
                        self.assertEqual(xs, sorted(set(xs)))
                        self.assertEqual([], list(bias_route(self.par, m, g, 0)))

    def test_other_sinks_or_supplies_are_not_assumed_to_be_private(self):
        for pos, pin in [(0, "G"), (1, "G"), (8, "-")]:
            cs = front()
            cs[pos]["nodes"][pin] = "unrelated"
            m = compile_model(self.par, cs)
            self.assertIsNone(bias_parts(m, correspondence(m)))
        cs = front() + [dict(id="aux", symbol="nmos", nodes=dict(D="d", S="0", G="b"))]
        m = compile_model(self.par, cs)
        self.assertIsNone(bias_parts(m, correspondence(m)))

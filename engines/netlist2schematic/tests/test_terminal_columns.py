"""Physical routing room, complementary stacks and terminal mirrors."""

import unittest
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.alternatives import shortlist
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.cascades import cascades
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.perimeter import perimeter, relief
from netlist2schematic.plugins.composition.topology import compile_model


def fet(supply, i, top, signal, bottom):
    d, s = (bottom, top) if supply else (top, bottom)
    return dict(id=i, symbol="pmos" if supply else "nmos", nodes=dict(D=d, G=signal, S=s))


def stack(a, b, c, d, command, output):
    return [
        fet(True, a, "vdd", command, a),
        fet(True, b, a, "enable", output),
        fet(False, c, output, "other", c),
        fet(False, d, c, command, "0"),
    ]


class TestTerminalColumns(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def test_spare_slot(self):
        rows = [(i, None, None, int(i != 16)) for i in range(18)]
        order = shortlist(list(reversed(rows)))
        self.assertEqual([z[0] for z in order[:3]], [0, 16, 1])
        self.assertCountEqual(order, rows)
        self.assertEqual(shortlist([]), [])
        self.assertEqual(shortlist(rows[:6]), rows[:6])
        self.assertEqual(shortlist(rows[16:]), rows[16:])

    def test_two_controlled_columns(self):
        cs = stack("a", "b", "c", "d", "first", "second") + stack(
            "e", "f", "g", "h", "second", "out"
        )
        for view in [cs, cs[::-1]]:
            m = compile_model(self.par, view)
            g = correspondence(m)
            self.assertFalse(list(cascades(self.par, m, g, perf_counter() - 1)))
            p = next(cascades(self.par, m, g, perf_counter() + 1))
            for port in ["first", "second"]:
                ids = [i for i, n in m.gates.items() if n == port]
                self.assertEqual(len(ids), 2)
                self.assertEqual(len({p.pin_world(i, "D")[0] for i in ids}), 1)
                self.assertEqual(len({p.pin_dir(i, "G") for i in ids}), 1)
            self.assertLess(p.pos_of(m.names.index("a"))[0], p.pos_of(m.names.index("e"))[0])
            self.assertEqual(len(p.comp_at), len(cs))

    def test_shared_clock_is_not_an_endpoint_pair(self):
        cs = stack("a", "b", "c", "d", "first", "z") + stack("e", "f", "g", "h", "second", "x")
        cs[3]["nodes"]["G"] = "other_control"
        cs[7]["nodes"]["G"] = "reset"
        m = compile_model(self.par, cs)
        self.assertFalse(list(cascades(self.par, m, correspondence(m), perf_counter() + 1)))

    def test_mirror_room(self):
        cs = [
            fet(False, "a", "signal", "signal", "0"),
            fet(False, "b", "output", "signal", "0"),
            fet(False, "c", "tap", "other", "0"),
        ]
        m = compile_model(self.par, cs)
        pl = placement(self.par, cs, {i: (j, 100, 0) for i, j in enumerate([0, 240, 120])})
        choices = list(relief(self.par, m, [((1, 0), "gate")], pl))
        self.assertTrue(choices)
        for p in choices:
            self.assertEqual(p.pos_of(0)[1], p.pos_of(1)[1])
            self.assertGreater(p.pos_of(0)[1], p.pos_of(2)[1] + 60)
            self.assertEqual(p.pos_of(2), pl.pos_of(2))
            for i in (0, 1):
                self.assertEqual(p.pin_world(i, "D")[0], pl.pin_world(i, "D")[0])
            self.assertEqual([p.pin_dir(i, "G") for i in (0, 1)], ["east", "west"])
        self.assertEqual(pl.pos_of(1), (240, 100))

    def test_bias_without_reference_is_not_mirror(self):
        cs = [
            fet(False, "a", "a", "bias", "0"),
            fet(False, "b", "b", "bias", "0"),
            fet(False, "c", "tap", "other", "0"),
        ]
        m = compile_model(self.par, cs)
        self.assertFalse(list(perimeter(self.par, m, correspondence(m), perf_counter() + 1)))

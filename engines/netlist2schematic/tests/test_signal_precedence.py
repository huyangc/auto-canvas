"""Direction needs a real driver. One-sided visibility need not mean a specific side."""

import unittest

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.axis_reading import reading
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.passages import dual_commands
from netlist2schematic.plugins.composition.rank_projection import (
    concern,
    describe_projection,
)
from netlist2schematic.plugins.composition.signal_order import commanded, unilateral
from netlist2schematic.plugins.composition.topology import compile_model


def atom(name, d, g, s, t="nmos"):
    return dict(id=name, symbol=t, nodes={"D": d, "S": s, "G": g})


def pair(root, n):
    return [atom(n + "a", n, root, "vdd", "pmos"), atom(n + "b", n, root, "0")]


class StageEdges(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def mark(self, m, slots):
        xy = {
            i: (dx - self.par.pin_pos(m.types[i], o, "D")[0], dy, o)
            for i, (dx, dy, o) in enumerate(slots)
        }
        return placement(self.par, m.comps, xy)

    def test_forward_uses_charge_contacts_across_true_legs(self):
        for reverse in (False, True):
            cs = pair("z", "a") + pair("a", "b")
            if reverse:
                cs.reverse()
            m = compile_model(self.par, cs)
            g = correspondence(m)
            paths = list(commanded(m, list(dual_commands(m))))
            self.assertEqual(1, len(paths))
            for sign, cost in [(1, 0), (-1, 1)]:
                xy = [
                    (100 + sign * (120 if n["D"] == "b" else 0), 260 if n["S"] == "0" else 130, 0)
                    for n in m.nodes
                ]
                pose = self.mark(m, xy)
                view = reading(m, pose, g)
                self.assertEqual(view["raw"]["direction"], cost)
                self.assertEqual(view["raw"]["control_axis"], 0)
                item = describe_projection(m, pose, dict(wirelength=500, crossings=2, bends=4), g)
                if sign == 1:
                    base = item
                else:
                    self.assertEqual(concern(base, item), "lost_stage_order")

    def test_cycle_unrelated_stage_and_shared_input_do_not_imply_order(self):
        for cs in [
            pair("b", "a") + pair("a", "b"),
            pair("z", "a") + pair("z", "b"),
            pair("d", "d") + pair("e", "e"),
        ]:
            m = compile_model(self.par, cs)
            self.assertFalse(list(commanded(m, list(dual_commands(m)))))

    def test_external_side_preserves_reflection(self):
        cs = [
            atom("diffpos", "x", "p", "tail"),
            atom("diffneg", "q", "q", "tail"),
            atom("end", "tail", "bias", "0"),
            atom("load", "x", "q", "vdd", "pmos"),
            atom("sense", "q", "q", "vdd", "pmos"),
            atom("other", "r", "g", "0"),
        ]
        m = compile_model(self.par, cs)
        g = correspondence(m)
        self.assertEqual(list(unilateral(m, g)), [(0, 1)])
        for blocked in [False, True]:
            for rev in [False, True]:
                xy = [
                    (0, 0, 0),
                    (130, 0, 1),
                    (65, 100, 0),
                    (0, -120, 1),
                    (130, -120, 0),
                    (-100 if blocked else 245, 0, 0),
                ]
                if rev:
                    xy = [(790 - x, y, 1 - o) for x, y, o in xy]
                v = reading(m, self.mark(m, xy), g)
                self.assertEqual(v["raw"]["entrance"] > 0, blocked)

    def test_inlet_is_unknown_for_two_port_pair(self):
        cs = [atom("a", "u", "p", "hub"), atom("b", "v", "n", "hub"), atom("c", "hub", "bb", "0")]
        m = compile_model(self.par, cs)
        self.assertFalse(list(unilateral(m, correspondence(m))))

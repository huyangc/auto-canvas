"""Port correspondence and drawing assessments share one independent inventory."""

import unittest
from copy import deepcopy

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence, links
from netlist2schematic.plugins.composition.axis_reading import reading
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.topology import compile_model


def active(name, top, control, bottom, kind="nmos"):
    d, g, s = ("D", "G", "S") if kind in ("nmos", "pmos") else ("C", "B", "E")
    if kind in ("pmos", "pnp"):
        top, bottom = bottom, top
    return dict(id=name, symbol=kind, nodes={d: top, g: control, s: bottom})


def load(name, top, bottom, kind="resistor"):
    return dict(id=name, symbol=kind, nodes={"1": top, "2": bottom})


def pair(kind="nmos"):
    return [
        active("left", "a", "u", "z", kind),
        active("right", "b", "v", "z", kind),
        load("upper-left", "vdd", "a"),
        load("upper-right", "vdd", "b"),
        active("tail", "z", "bias", "0", kind),
    ]


class ProjectionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def model(self, cs):
        m = compile_model(self.par, cs)
        self.assertIsNotNone(m)
        return m, correspondence(m)

    def test_real_ports_not_symbol_origins_or_display_side(self):
        for kind in ("nmos", "npn"):
            m, g = self.model(pair(kind))
            self.assertEqual({x.origin for x in g.arms}, {"attachment", "fork"})
            self.assertEqual(len(g.centers), 1)
            self.assertEqual([q.junction for q in g.joins], ["through"])
            origin = deepcopy(m.nodes)
            snapshots = []
            for mirror in (1, -1):
                slots = {}
                for k, (cx, cy, face) in enumerate(
                    ((0, 0, 0), (116, 0, 1), (0, -120, 0), (116, -120, 0), (58, 116, 0))
                ):
                    x = 602 + mirror * cx
                    if k in m.gates:
                        face = face if mirror == 1 else 1 - face
                        x -= self.par.pin_pos(kind, face, "D" if kind == "nmos" else "C")[0]
                    slots[k] = (x, 90 + mirror * 310 + cy, face)
                q = reading(m, placement(self.par, m.comps, slots), g)
                self.assertEqual(0, q["raw"]["service"])
                self.assertEqual(0, q["raw"]["axis"])
                self.assertEqual(0, q["raw"]["face"])
                snapshots.append(q)
            self.assertEqual(*snapshots)
            self.assertEqual(origin, m.nodes)

    def test_switching_load_order_is_observable_on_the_same_model(self):
        m, g = self.model(pair())
        slots = {
            0: (-10, 0, 0),
            1: (126, 0, 1),
            2: (0, -110, 0),
            3: (116, -110, 0),
            4: (48, 114, 0),
        }
        a = reading(m, placement(self.par, m.comps, slots), g)
        slots[2], slots[3] = slots[3], slots[2]
        b = reading(m, placement(self.par, m.comps, slots), g)
        self.assertEqual(a["support"], b["support"])
        self.assertEqual((a["raw"]["flip"], b["raw"]["flip"]), (0, 1))
        self.assertLess(a["penalty"], b["penalty"])

    def test_a_gate_pair_does_not_propagate_through_a_supply(self):
        cs = [
            active("d", "x", "u", "0"),
            active("e", "q", "v", "0"),
            load("a", "vdd", "x"),
            load("b", "vdd", "q"),
        ]
        m, g = self.model(cs)
        self.assertFalse(g.arms)
        cs[0]["nodes"]["G"] = "v"
        m, g = self.model(cs)
        self.assertEqual(len(g.arms), 2)
        self.assertEqual(len(g.centers), 0)
        self.assertEqual(len(list(links(m, g))), 1)

    def test_multiple_loads_refuse_arbitrary_identity(self):
        cs = pair() + [load("s1", "vdd", "a"), load("s2", "vdd", "b")]
        m, g = self.model(cs)
        self.assertEqual([a.origin for a in g.arms], ["fork"])
        cs += [active("spill", "c", "a", "0"), active("other", "d", "b", "0")]
        m, g = self.model(cs)
        self.assertEqual([a.origin for a in g.arms], ["fork", "receive"])
        self.assertEqual({v[-1] for v in links(m, g)}, {1})

    def test_polar_dual_and_rename_and_reorder(self):
        items = pair() + [active("l", "h", "a", "0"), active("r", "s", "b", "0")]
        orig = deepcopy(items)

        def abstract(devs):
            m, g = self.model(devs)
            return (
                sorted(a.origin for a in g.arms),
                sorted(j.junction for j in g.joins),
                len(g.centers),
            )

        sig = abstract(items)
        mapping = {"vdd": "0", "0": "vdd"}
        for c in items:
            if c["symbol"] == "nmos":
                c["symbol"] = "pmos"
            else:
                c["nodes"]["1"], c["nodes"]["2"] = c["nodes"]["2"], c["nodes"]["1"]
            c["id"] += "xx"
            c["nodes"] = {pin: mapping.get(n, "y" + n) for pin, n in c["nodes"].items()}
        self.assertEqual(abstract(items[::-1]), sig)
        self.assertEqual(abstract(orig[::-1]), sig)

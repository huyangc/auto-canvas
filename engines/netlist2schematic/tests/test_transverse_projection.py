"""General two-port projection contracts, independent of examples or net names."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.bridges import bridges
from netlist2schematic.plugins.composition.channel_reading import coupling_cost, stages
from netlist2schematic.plugins.composition.forests import forests
from netlist2schematic.plugins.composition.topology import compile_model
from netlist2schematic.plugins.composition.towers import towers
from netlist2schematic.plugins.composition.tracks import solve
from netlist2schematic.routing.routing_rules import (
    RoutingOptions,
    build_scene,
    static_shape_conflicts,
)

STAGE = """* Fully differential pole compensation
Ms0 t bias 0 0 nmos
Mia a va t 0 nmos
Mib b vb t 0 nmos
Mla a load vdd vdd pmos
Mlb b load vdd vdd pmos
Mua x siga vdd vdd pmos
Mub y siga vdd vdd pmos
Moa x a 0 0 nmos
Mob y b 0 0 nmos
Crx x pi 10p
Cry y ni 10p
Rrx pi a 1k
Rry ni b 1k
.end
"""


class ArchitectureTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")
        cls.parse = run_flow.load_local("parse_netlist", "parse-netlist.py")

    def circuit(self, text):
        with TemporaryDirectory() as parent:
            f = Path(parent) / "fresh.cir"
            f.write_text(text, encoding="utf8")
            doc = self.parse.parse(f)
        m = compile_model(self.par, doc["components"])
        g = correspondence(m)
        return m, g, doc["nets"], {k: i for i, k in enumerate(m.names)}

    def test_deadline_and_exact_membership(self):
        m, g, _, _ = self.circuit(STAGE)
        for family in (bridges, towers, forests):
            self.assertFalse(list(family(self.par, m, g, 0.0)))
            pl = next(family(self.par, m, g, perf_counter() + 1.0))
            self.assertEqual(len(pl.comp_at), len(m.names))
            for i, (u, v) in m.vertical.items():
                self.assertTrue(all(pl.pos_of(j)[1] > pl.pos_of(i)[1] for j in m.below[v]))
            for a in g.arms:
                self.assertEqual(len({pl.pos_of(i)[1] for i in a.members}), 1)

    def test_unique_groups_and_bridge_port_order_survive_permutation(self):
        rows = STAGE.splitlines()
        reverse = "\n".join([rows[0], *rows[-2:0:-1], rows[-1]])
        for data in [
            STAGE,
            reverse.replace("Moa", "Ms7").replace(" a ", " pa ").replace(" pi ", " nt "),
        ]:
            m, g, nets, index = self.circuit(data)
            self.assertEqual(len(stages(m)), 2)
            deadline = perf_counter() + 2
            drawn = False
            for pl in bridges(self.par, m, g, deadline):
                for node, paths in stages(m).items():
                    tap, driver, path = paths[0]
                    port = pl.pin_world(driver, "D")[0]
                    iq, ir = [i for i, k in path]
                    self.assertEqual(pl.pos_of(ir)[1], pl.pos_of(iq)[1])
                    self.assertLess(abs(pl.pos_of(ir)[0] - port), abs(pl.pos_of(iq)[0] - port))
                scene = build_scene(self.par, nets, pl, index, RoutingOptions(), deadline)
                if static_shape_conflicts(scene):
                    continue
                accepted = solve(self.par, nets, pl, index, scene, deadline)
                if accepted:
                    self.assertTrue(accepted[2]["valid"])
                    self.assertEqual(coupling_cost(m, pl)["channels"], 2)
                    drawn = True
                    break
            self.assertTrue(drawn)

    def test_ambiguous_return_and_disjoint_signals_do_not_make_channels(self):
        m, g, _, _ = self.circuit(
            STAGE.replace(" a 0 0 nmos", " unrelatedA 0 0 nmos").replace(
                " b 0 0 nmos", " unrelatedB 0 0 nmos"
            )
        )
        self.assertFalse(list(bridges(self.par, m, g, perf_counter() + 1.0)))
        m, g, _, _ = self.circuit(STAGE.replace(".end", "Me x a 0 0 nmos\n.end"))
        self.assertNotIn("x", stages(m))

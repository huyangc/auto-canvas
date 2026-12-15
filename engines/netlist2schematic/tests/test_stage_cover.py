"""An output drives a stage only via a real transistor control port."""

import random
import unittest
from time import perf_counter

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.stage_cover import (
    packets,
    stacks,
    stage_cover,
)
from netlist2schematic.plugins.composition.topology import compile_model


def add(cs, node, drive, pulse=None, other=None):
    for s, rail in (("p", "vdd"), ("n", "0")):
        inp = drive if not other or s == "p" else other
        for command in [inp] + ([pulse[s]] if pulse else []):
            i = str(len(cs))
            drain = node if not pulse or command == pulse[s] else "inside" + i
            cs.append(
                dict(id="x" + i, symbol=s + "mos", nodes={"D": drain, "G": command, "S": rail})
            )
            rail = drain


def cell():
    cs = []
    aan = {"p": "en", "n": "bar"}
    bb = {"n": "en", "p": "bar"}
    for u, v in [("A", "Z"), ("B", "Y")]:
        add(cs, u, "data", aan)
        add(cs, v, u)
        add(cs, u, v, bb)
    # A common driving node alone does not make a single coupled stage.
    add(cs, "readout", "Z", other="Y")
    return cs


class DriveOrder(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")

    def test_directed_chain_reorder_and_true_pin_alignment(self):
        cs = []
        add(cs, "z", "start")
        add(cs, "y", "z")
        add(cs, "x", "y")
        for seed in range(4):
            random.Random(seed).shuffle(cs)
            m = compile_model(self.par, cs)
            seq = packets(m)
            self.assertEqual([p[0][0] for x, layer, p in seq], ["z", "y", "x"])
            self.assertEqual(len(list(stage_cover(self.par, m, None, 0))), 0)
            pl = next(stage_cover(self.par, m, None, perf_counter() + 1))
            for k in ("x", "y", "z"):
                u, v = [i for i, pin in m.taps[k] if pin == "D"]
                self.assertEqual(pl.pin_world(u, "D")[0], pl.pin_world(v, "D")[0])

    def test_a_closed_stage_distinguishes_ingress_from_return(self):
        cs = cell()
        m = compile_model(self.par, cs)
        plan = packets(m)
        self.assertEqual([layer for _, layer, _ in plan], [0, 1, 2, 0, 1, 2, 1])
        self.assertEqual(plan[-1][2][0][0], "readout")
        pl = next(stage_cover(self.par, m, None, perf_counter() + 2))
        self.assertEqual(len(pl.comp_at), len(cs))
        for i, (a, b) in m.vertical.items():
            for j in m.below[b]:
                self.assertLess(pl.pos_of(i)[1], pl.pos_of(j)[1])
        self.assertEqual(0, len(list(stage_cover(self.par, m, None, 0))))

    def test_shared_control_does_not_join_disconnected_outputs(self):
        cs = []
        add(cs, "u", "d")
        add(cs, "v", "d")
        self.assertFalse(packets(compile_model(self.par, cs)))
        self.assertFalse(stacks(compile_model(self.par, cs[:-1])))

    def test_equivalent_parallel_paths_and_forked_midpoint_abstain(self):
        cs = []
        add(cs, "u", "d")
        add(cs, "u", "d")
        add(cs, "v", "u")
        self.assertFalse(packets(compile_model(self.par, cs)))
        cs = cell()
        add(cs, "port", cs[0]["nodes"]["D"])
        self.assertFalse(stacks(compile_model(self.par, cs)))

    def test_compact_estimate_cannot_hide_a_feasible_two_lane_assignment(self):
        from netlist2schematic.plugins.composition.alternatives import shortlist
        from netlist2schematic.plugins.composition.search import shape

        # Couple both return paths in a single SCC. A cross-wired second
        # driver changes row but never changes which drain drives the gate.
        cs = cell()
        for x in cs:
            if (
                x["nodes"]["G"] in ("Z", "Y")
                and x["nodes"]["S"] in ("vdd", "0")
                and x["symbol"] == "pmos"
            ):
                if x["nodes"]["D"] != "readout":
                    x["nodes"]["G"] = {"Z": "Y", "Y": "Z"}[x["nodes"]["G"]]
        m = compile_model(self.par, cs)
        alternatives = list(stage_cover(self.par, m, None, perf_counter() + 1))
        rows = [(-i, pl, None, 0) for i, pl in enumerate(alternatives)]
        waves = shortlist(rows)
        self.assertGreater(len(rows), 2)
        self.assertCountEqual([q[1].reserve_stage_phase for q in waves[:2]], [0, 1])
        self.assertNotEqual(shape(waves[0][1]), shape(waves[1][1]))
        self.assertCountEqual([id(q[1]) for q in rows], [id(q[1]) for q in waves])

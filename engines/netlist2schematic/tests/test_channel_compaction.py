"""Channel compaction keeps the terminal topology and type placement intact."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from types import SimpleNamespace

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.compaction import Slack, label_risk, tighten
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.topology import compile_model
from netlist2schematic.plugins.composition.tracks import solve
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions, build_scene
from netlist2schematic.routing.sa_routing import validate_final_routes


class ChannelCompactionTest(unittest.TestCase):
    def test_slack_propagates_both_directions_across_a_T(self):
        c = Slack(0)
        for k, x in enumerate([0, 10, 70, 70, 120]):
            c.values[k].append(x)
        c.tie(1, 0)
        c.tie(3, 2)
        c.allow(0, 2, 32)
        c.allow(3, 4, 8)
        d = c.solve(0.5)
        self.assertEqual(d[0], d[1])
        self.assertEqual(d[2], d[3])
        self.assertLessEqual(d[0] - d[2], 32)
        self.assertLessEqual(d[3] - d[4], 8)
        self.assertGreater(d[0], d[4])
        for k in c.values:
            c.values[k][0] += 220
        self.assertEqual(d, c.solve(0.5))

    def test_actual_badges_are_assigned_to_their_own_symbol(self):
        pl = SimpleNamespace(pos_of=((12, 20), (90, 20)).__getitem__)
        ids = {"r": 0, "s": 1}
        badges = [
            dict(kind="component", component="r", bounds=(35, 18, 45, 25)),
            dict(kind="component", component="s", bounds=(62, 8, 72, 21)),
            dict(kind="supply", component=None),
        ]
        self.assertEqual(label_risk(pl, ids, badges), dict(names=2, ambiguous=0, far=0))
        badges[1]["bounds"] = (5, 0, 11, 20)
        self.assertEqual(label_risk(pl, ids, badges), dict(names=2, ambiguous=1, far=1))
        self.assertIsNone(label_risk(pl, ids, badges[1:]))
        self.assertIsNone(label_risk(pl, ids, badges + badges))

    def test_revalidate_drawing_not_just_slack_bounds(self):
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        reader = run_flow.load_local("parse_netlist", "parse-netlist.py")
        with TemporaryDirectory() as root:
            path = Path(root) / "trial.cir"
            path.write_text(
                "* Leg with bypass\nR1 vdd a 2k\nR2 a 0 1k\nC3 a 0 3p\n.end\n", encoding="utf8"
            )
            doc = reader.parse(path)
        m = compile_model(par, doc["components"])
        idx = {name: i for i, name in enumerate(m.names)}
        nets = doc["nets"]
        grid = {"R1": (80, 20, 0), "R2": (80, 240, 0), "C3": (280, 240, 0)}
        orig = placement(par, m.comps, {i: grid[n] for i, n in enumerate(m.names)})
        opts = RoutingOptions()
        deadline = perf_counter() + 3
        world = build_scene(par, nets, orig, idx, opts, deadline)
        before = solve(par, nets, orig, idx, world, deadline)
        self.assertIsNotNone(before)

        def trials(t=deadline):
            return list(tighten(par, m, orig, nets, idx, before, opts, t))

        alternatives = trials()
        self.assertTrue(alternatives)
        for pl, (routes, metrics, _) in alternatives:
            reread = validate_final_routes(par, nets, pl, idx, routes, options=opts)
            self.assertTrue(reread[2]["valid"])
            self.assertLess(metrics["wirelength"], before[1]["wirelength"])
            self.assertEqual(pl.pos_of(idx["R1"])[0], pl.pos_of(idx["R2"])[0])
            self.assertEqual(pl.pos_of(idx["C3"])[1], pl.pos_of(idx["R2"])[1])
            self.assertEqual(pl.orient, orig.orient)
        with self.assertRaises(RoutingFailure):
            trials(perf_counter() - 1)
        self.assertEqual(orig.pos_of(idx["R1"]), grid["R1"][:2])
        m.comps[1]["fixed"] = True
        self.assertEqual(trials(), [])

"""Verify junction moves on a full three-port circuit, including real stubs."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import Mock

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.postprocess.simplify_routes import _covers_fixed
from netlist2schematic.routing import routing_rules as rules
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis import delivery, trace_lanes
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import FAILURES


def tee(flip=False):
    run_flow.configure_resources()
    par = run_flow.load_local("place_and_route", "place-and-route.py")
    net = "other" if flip else "sig"
    positions = {"Ra": (80, 120, 1), "Rb": (320, 120, 3), "Rc": (200, 240, 0)}
    with TemporaryDirectory() as tmp:
        source = Path(tmp) / "source.cir"
        parts = list(positions)
        if flip:
            parts.reverse()
        source.write_text("* tee\n"+"".join(f"{p} {net} 0 10k\n" for p in parts)+".end\n")
        c = Circuit.read(par, source, None, rules.RoutingOptions(protect_supply_caps=True))
    def point(a, b):
        return (440-a, b+40) if flip else (a, b)
    pose = placement(par, c.comps, {
        c.index[i]: (*point(x, y), (-o) % 4 if flip else o) for i, (x, y, o) in positions.items()})
    line = [point(*p) for p in ((100, 120), (118, 120), (118, 160), (282, 160),
                                (282, 120), (300, 120))]
    wires = list(zip(line, line[1:])) + [(point(200, 220), point(200, 160))]
    session = validate_final_routes(par, c.nets, pose, c.index, [(net, wires)], c.options)
    return c, pose, session


class Collectors(TestCase):
    def test_join_at_central_trunk_with_fixed_exits_and_renaming(self):
        for flip in (False, True):
            c, pl, old = tee(flip)
            original = deepcopy(old)
            values = list(trace_lanes.refine(c, pl, old, perf_counter()+1))
            net, result = values[-1]
            paths, metrics, proof = validate_final_routes(
                c.par, c.nets, pl, c.index, result[0], c.options)
            scene = rules.build_scene(c.par, c.nets, pl, c.index, c.options)
            self.assertTrue(_covers_fixed(scene, net, dict(paths)[net]))
            self.assertTrue(proof["valid"])
            self.assertEqual(metrics["crossings"], 0)
            self.assertEqual(metrics["bends"], 0)
            self.assertLess(metrics["wirelength"], old[1]["wirelength"])
            self.assertEqual(old, original)
            self.assertFalse(list(trace_lanes.refine(c, pl, result, perf_counter()+1)))

    def test_invalid_or_occluded_presentation_retains_original(self):
        c, pl, old = tee()
        budget = Mock()
        budget.remaining.return_value = 2
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), old)
        for result in (dict(status="failed"), dict(status="valid", assignment=dict(far=1))):
            self.assertIsNone(delivery._gather_branches(c, row, lambda r: result, budget, 0, {}))
        self.assertNotIn("branch_collectors", row[5])
        new = delivery._gather_branches(c, row, None, budget, 0, {})
        self.assertIs(new[1], pl)
        self.assertEqual(new[5]["branch_collectors"]["nets"], ["sig"])

    def test_deadline_and_guided_paths(self):
        c, pl, old = tee()
        before = deepcopy(old)
        with self.assertRaises(FAILURES):
            list(trace_lanes.refine(c, pl, old, perf_counter()-1))
        pl.passive_module_guides = {1: {"routes": dict(old[0])}}
        self.assertFalse(list(trace_lanes.refine(c, pl, old, perf_counter()+1)))
        self.assertEqual(old, before)

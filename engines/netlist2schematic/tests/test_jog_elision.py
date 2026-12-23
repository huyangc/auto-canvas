"""Pin-driven jog elision acts on verified serial legs, never on fixed devices."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions, build_scene
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis.delivery import _reduce_jogs, package
from netlist2schematic.synthesis.jog_elision import coalesce
from netlist2schematic.synthesis.plan import Circuit


class JogTests(TestCase):
    def leg(self, delta=20, reverse=False):
        run_flow.configure_resources()
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        names = ["Rup vdd n 10k", "Rdown n 0 1k", "C3 vdd 0 20p"]
        with TemporaryDirectory() as d:
            path = Path(d) / "demo.cir"
            path.write_text("* test\n" + "\n".join(names[::-1] if reverse else names)
                            + "\n.end\n", encoding="utf8")
            c = Circuit.read(par, path, None, RoutingOptions())
        positions = {"Rup": (110, 0, 0), "Rdown": (110 + delta, 220, 0),
                     "C3": (390, 0, 0)}
        pl = placement(c.par, c.comps, {c.index[k]: p for k, p in positions.items()})
        sc = build_scene(c.par, c.nets, pl, c.index, c.options)
        n = next(iter(sc.pins))
        a, b = sorted((p.point for p in sc.pins[n]), key=lambda p: p[1])
        points = [a, (a[0], 110), (b[0], 110), b]
        paths = [(n, list(zip(points, points[1:])))]
        result = validate_final_routes(c.par, c.nets, pl, c.index, paths, c.options)
        return c, pl, result

    def test_legs_align_without_rerouting_or_modifying_input(self):
        for delta in (-20, 20):
            for reverse in (True, False):
                c, pl, result = self.leg(delta, reverse)
                before = deepcopy((result, pl.column_x, pl.row_y, pl.orient))
                [(out, routed)] = coalesce(c, pl, result, perf_counter() + 2)
                self.assertEqual((result, pl.column_x, pl.row_y, pl.orient), before)
                self.assertEqual(out.orient, pl.orient)
                self.assertEqual(len(out.column_x), 2)
                self.assertEqual(routed[1]["bends"], 0)
                self.assertEqual(result[1]["wirelength"] - routed[1]["wirelength"], abs(delta))
                new = validate_final_routes(c.par, c.nets, out, c.index, routed[0], c.options)
                self.assertTrue(new[2]["valid"])

    def test_an_illegal_slide_is_retracted(self):
        c, pl, result = self.leg()
        from netlist2schematic.routing.sa_routing import RoutingValidationError
        with patch("netlist2schematic.synthesis.jog_elision.validate_final_routes",
                   side_effect=RoutingValidationError("blocked", {"reason": "blocked"})):
            self.assertFalse(list(coalesce(c, pl, result, perf_counter() + 2)))
        self.assertEqual(len(pl.column_x), 3)

    def test_fixed_guided_and_expired(self):
        c, pl, result = self.leg()
        with self.assertRaises(RoutingFailure):
            list(coalesce(c, pl, result, perf_counter() - 1))
        c.comps[0]["fixed"] = True
        self.assertFalse(list(coalesce(c, pl, result, perf_counter() + 1)))
        c.comps[0].pop("fixed")
        pl.passive_module_guides = {"a": 1}
        self.assertFalse(list(coalesce(c, pl, result, perf_counter() + 1)))

    def test_publishability_is_mandatory(self):
        class Time:
            def remaining(self, reserve):
                return 1

        c, pl, result = self.leg()
        base = package(c, (pl, c.comps, c.nets, c.index, c.facts()), result)
        log = {}
        for fake in ({"status": "failed"}, {"status": "valid", "assignment": {"far": 1}}):
            self.assertIsNone(_reduce_jogs(c, base, lambda r: fake, Time(), 0, log))
        new = _reduce_jogs(c, base, lambda r: {"status": "valid"}, Time(), 0, log)
        self.assertIn("coincident_tracks", new[5])
        self.assertNotIn("coincident_tracks", base[5])

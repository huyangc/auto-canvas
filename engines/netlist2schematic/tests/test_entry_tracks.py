"""Fabricated signal banks, never tied to an input filename or net name."""
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from netlist2schematic.routing.routing_rules import Pin, RoutingOptions, Scene
from netlist2schematic.routing.sa_routing import RoutingValidationError
from netlist2schematic.synthesis import entry_tracks as access


def bank(x, sign, y=0, net="data"):
    def p(i, row):
        return Pin(net, i, "G", (x, row), (x + sign * 18, row), (sign, 0))

    pins = [p(0, y), p(1, y + 242)]

    def lines(offset, first, last):
        column = x + sign * offset
        return [((x, first), (column, first)), ((column, first), (column, last)),
                ((column, last), (x, last))]

    paths = [(net, lines(86, y, y + 242)),
             ("other", lines(52, y - 48, y + 142)),
             ("third", lines(32, y - 100, y + 84))]
    return (net, pins, x, sign), paths


class AccessTests(unittest.TestCase):
    def test_clear_on_both_edges_and_in_translation(self):
        for x, sign, y, name in [(0, 1, 0, "data"), (-426, -1, 600, "other-input")]:
            group, paths = bank(x, sign, y, name)
            orig = repr(paths)
            boxes = access._seats(*group[1:])
            self.assertEqual(access._buried(paths, boxes), {name, "other"})
            new = access.reassign(paths, group, RoutingOptions())
            self.assertEqual(access._buried(new, boxes), set())
            self.assertEqual(repr(paths), orig)
            self.assertIsNone(access.reassign(new, group, RoutingOptions()))
            self.assertEqual(dict(new), dict(access.reassign(paths[::-1], group, RoutingOptions())))

    def test_no_generic_permission_to_move_an_internal_branch(self):
        group, paths = bank(0, -1)
        name, pins, *_ = group
        scene = Scene(pins={name: pins})
        self.assertFalse(list(access._banks(scene, {"unrelated"})))
        self.assertEqual(list(access._banks(scene, {name})), [group])
        scene.pins["outer"] = [Pin("outer", 2, "D", (-40, 0), (-40, 18), (0, 1))]
        self.assertFalse(list(access._banks(scene, {name})))
        self.assertIsNone(access.reassign(paths[:1], group, RoutingOptions()))

    def test_interior_overlap_falls_back_to_the_unchanged_tree(self):
        group, paths = bank(0, -1)
        name, pins, *_ = group
        pl = SimpleNamespace()
        c = SimpleNamespace(cell="core", source="mem", nets={}, index={}, comps=[],
                            par=None, options=RoutingOptions())
        hints = dict(named_ports=[dict(net=name, terminals=[{}, {}], source="formal")])
        with patch("netlist2schematic.rendering.presentation.prepare_presentation", return_value=hints), \
                patch.object(access, "build_scene", return_value=Scene(pins={name: pins})), \
                patch.object(access, "validate_final_routes",
                             side_effect=RoutingValidationError("blocked", {})) as validate:
            old = repr(paths)
            self.assertIsNone(access.improve(c, pl, (paths, {}, {}), None))
            self.assertEqual(validate.call_count, 1)
            self.assertEqual(repr(paths), old)

    def test_floating_and_guided_ports_untouched(self):
        self.assertIsNone(access.improve(SimpleNamespace(cell=None), None, None, None))
        self.assertIsNone(access.improve(SimpleNamespace(cell="cell"),
                                         SimpleNamespace(passive_module_guides=[1]), None, None))

class PublicationTests(unittest.TestCase):
    def test_checks_actual_published_pose_after_an_ineligible_compaction(self):
        from netlist2schematic.synthesis import delivery

        c = SimpleNamespace(cell="block", source=None, par=None, incidence=True,
                            options=None, nets={}, index={})
        budget = SimpleNamespace(remaining=lambda reserve: 5)
        original, compact = object(), object()
        row = (0, original, [], {}, {}, {}, ([], {}, {"valid": True}))
        small = (0, compact, [], {}, {}, {}, ([], {}, {"valid": True, "router": "small"}))
        marked = (0, original, [], {}, {}, {"entry_tracks": {}}, ([], {}, {"valid": True}))
        for reject in (True, False):
            calls = []
            log = {}

            def present(candidate):
                calls.append(candidate)
                failed = candidate is small or (candidate is marked and reject)
                return {"status": "failed" if failed else "valid"}

            with patch.object(delivery, "tighten", return_value=[(compact, small[6])]), \
                    patch.object(delivery, "package", side_effect=[small, marked]), \
                    patch.object(access, "improve", return_value=("input", (marked[6][0], {}, {"router": "alternate"}))) as improve:
                result = delivery.polish(
                    c, row, present, budget, 1, "safe", "auto", "strict", log,
                    cleaner=lambda *a, **kw: (a[3], {"polished": True}))
            self.assertEqual(calls, [small, row, marked])
            self.assertEqual(improve.call_count, 1)
            self.assertIs(improve.call_args.args[1], original)
            self.assertIs(result[0], row if reject else marked)
            self.assertNotIn("entry_tracks", row[5])


class FormalLeadTests(unittest.TestCase):
    def test_single_formal_landing_on_all_four_sides(self):
        for u, v in [(1, 0), (-1, 0), (0, -1), (0, 1)]:
            def pos(a, b=0):
                return 386+u*a-v*b, 190+v*a+u*b

            p = Pin("data", 0, "G", pos(0), pos(18), (u, v))
            x, y = pos(28)
            nearby = (x-4, y-4, x+4, y+4)
            scene = SimpleNamespace(pins={"data": [p]}, body_rects=[(1, nearby)])
            paths = [("data", [(pos(0), pos(18))]), ("other", [(pos(48, -10), pos(48, 10))])]
            check = access.single_terminal_obstacles
            self.assertEqual(check(scene, paths, {"data"}),
                             {("data", "part", 1), ("data", "wire", "other")})
            self.assertFalse(check(scene, paths, {"not_formal"}))
            scene.body_rects = [(0, nearby)]
            paths[1] = ("other", [(pos(48, 17), pos(48, 32))])
            self.assertFalse(check(scene, paths, {"data"}))

    def test_multi_contact_port_can_use_other_access_points(self):
        group, paths = bank(28, 1)
        scene = SimpleNamespace(pins={"data": group[1]}, body_rects=[])
        self.assertFalse(access.single_terminal_obstacles(scene, paths, {"data"}))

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

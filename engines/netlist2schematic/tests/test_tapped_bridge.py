"""Access corridors use real component terminals. Guest order is immaterial."""
from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.passive_skeleton.module_alternatives import _tapped_axis
from netlist2schematic.plugins.passive_skeleton.terminal_slots import _channels
from netlist2schematic.routing.interior import FLAG, MODE
from netlist2schematic.routing.routing_rules import Pin, RoutingOptions


class TappedBridgeTests(unittest.TestCase):
    @staticmethod
    def fixture(axis=0, along=1, across=1, reverse=False):
        def xy(x, y):
            return (x, y)[::1 if axis == 0 else -1]

        names = ['near', 'far'] if not reverse else ['u47', 'u86']
        index = {names[0]: 0, names[1]: 1}
        edges = ('sns', 'tap') if not reverse else ('a_', '$b')
        group = dict(ends=edges, anchors={n: [(name, 'E')] for name, n in zip(names, edges)})
        ports = [xy(-50 * along, -8), xy(50 * along, -8)]
        scene = SimpleNamespace(pins={}, options=RoutingOptions())
        for i, net in enumerate(edges):
            x = 30 + (2 * i - 1) * 120 * along
            y = -70 + across * 120
            pins = [
                Pin(net, i, 'E', xy(x, -70), xy(x, -70 + across * 24), xy(0, across)),
                Pin(net, i + 2, 'C', xy(x, y + across * 24), xy(x, y), xy(0, -across)),
                Pin(net, 4, str(i), xy(10, 10), xy(34, 10), xy(1, 0)),
            ]
            scene.pins[net] = list(reversed(pins)) if reverse else pins
        return group, ports, scene, index, {4}, axis

    def test_tap_coordinate_follows_both_directions_and_real_module_origin(self):
        for axis in (0, 1):
            for along in (-1, 1):
                for across in (-1, 1):
                    for reverse in (True, False):
                        args = self.fixture(axis, along, across, reverse)
                        self.assertEqual(_tapped_axis(*args), (-62 + across * 120, 30))

    def test_unique_facing_ports_with_space_for_the_whole_bridge_are_required(self):
        for change in (dict(direction=(0, 1)), dict(component=0), dict(escape=(-90, -80)),
                       dict(escape=(-90, 52)), dict(escape=(-50, 50))):
            args = self.fixture()
            pair = args[2].pins['sns']
            pair[1] = replace(pair[1], **change)
            self.assertIsNone(_tapped_axis(*args))
        args = self.fixture()
        args[1][1] = (200, -8)
        self.assertIsNone(_tapped_axis(*args))
        args = self.fixture()
        args[2].pins['tap'].append(replace(args[2].pins['tap'][1], component=9))
        self.assertIsNone(_tapped_axis(*args))
        args = self.fixture()
        args[0]['anchors']['tap'].append(('near', 'D'))
        self.assertIsNone(_tapped_axis(*args))

    def test_disallow_phantom_channels_only_for_immovable_foreign_stubs(self):
        core = [Pin('sig', 0, 'D', (0, 10), (24, 10), (1, 0)),
                Pin('sig', 1, 'D', (148, 10), (124, 10), (-1, 0))]
        lead = Pin('external', 2, 'B', (60, -9), (60, 15), (0, 1))
        scene = SimpleNamespace(pins={'sig': core, 'external': [lead]},
                                body_rects=[], options=RoutingOptions())
        channel = [('sig', (24, 10), (124, 10))]
        with patch.dict('os.environ', {FLAG: 'off'}):
            self.assertEqual(_channels(scene, set()), channel)
        with patch.dict('os.environ', {FLAG: MODE}):
            self.assertFalse(_channels(scene, set()))
            self.assertEqual(_channels(scene, {2}), channel)
            for y, expected in ((19, []), (20, channel)):
                scene.pins['external'] = [replace(lead, point=(60, y), escape=(60, y + 24))]
                self.assertEqual(_channels(scene, set()), expected)

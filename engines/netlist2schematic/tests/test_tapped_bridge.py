"""Access corridors use real component terminals. Guest order is immaterial."""
from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.passive_skeleton.module_alternatives import _tapped_axis
from netlist2schematic.plugins.passive_skeleton.terminal_slots import _channel_risk, _channels
from netlist2schematic.routing.interior import FLAG, MODE
from netlist2schematic.routing.routing_rules import Pin, RoutingOptions, Scene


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

    @staticmethod
    def facing(transpose=False, flip=1):
        def xy(x, y):
            return (y, flip*x) if transpose else (flip*x, y)

        def pin(i, x, y, step):
            return Pin('bus', i, 'D', xy(x, y-20*step), xy(x, y), xy(0, step))

        terminals = [pin(0, 0, 0, 1), pin(1, 120, 0, 1),
                     pin(2, 0, 48, -1), pin(3, 180, 48, -1)]
        fixed = [replace(pin(4, 60, 0, 1), net='other'),
                 replace(pin(5, 90, 48, -1), net='other')]
        scene = SimpleNamespace(pins={'other': fixed, 'bus': terminals[::-1]},
                                body_rects=[], options=RoutingOptions())
        return scene, ('bus', *sorted([xy(0, 24), xy(180, 24)]))

    @patch.dict('os.environ', {FLAG: MODE})
    def test_shared_middle_track_requires_clear_facing_approaches(self):
        for transpose in (False, True):
            for flip in (-1, 1):
                scene, trunk = self.facing(transpose, flip)
                self.assertIn(trunk, _channels(scene, set()))
                self.assertNotIn(trunk, _channels(scene, {1}))
                self.assertNotIn(trunk, _channels(scene, {5}))
                # The same apparent alignment does not count with an outward pin.
                first = scene.pins['bus'][0]
                scene.pins['bus'][0] = replace(first, direction=tuple(-x for x in first.direction))
                self.assertNotIn(trunk, _channels(scene, set()))

    @patch.dict('os.environ', {FLAG: MODE})
    def test_no_middle_track_through_occupied_gap_or_for_unrelated_spans(self):
        scene, trunk = self.facing()
        other = Pin('other', 6, 'G', (112, 24), (135, 24), (1, 0))
        scene.pins['other'].append(other)
        self.assertNotIn(trunk, _channels(scene, set()))
        self.assertIn(trunk, _channels(scene, {6}))
        scene.pins['other'].pop()
        scene.body_rects = [(7, (100, 22, 105, 26))]
        scene.body_allowed = lambda n, a, b, i, box: a[1] != 24
        self.assertNotIn(trunk, _channels(scene, set()))
        scene.body_rects = []
        scene.pins['bus'][1] = replace(scene.pins['bus'][1], point=(8, 68), escape=(8, 48))
        self.assertNotIn(trunk, _channels(scene, set()))

    @patch.dict('os.environ', {FLAG: 'off'})
    def test_legacy_slot_estimator_only_reserves_existing_levels(self):
        scene, trunk = self.facing()
        self.assertNotIn(trunk, _channels(scene, set()))


@patch.dict('os.environ', {FLAG: MODE})
class CrowdedFanoutTests(unittest.TestCase):
    @staticmethod
    def fixture(transpose=False, along=1, out=1, names=('long', 'short')):
        def xy(x, y):
            u, v = along*x, out*y
            return (v, u) if transpose else (u, v)

        def pin(net, i, x, y):
            return Pin(net, i, 'P', xy(x, y-20), xy(x, y), xy(0, 1))

        # Staggered exits. Each straight span hits a fixed tip of the other net.
        a, b = names
        scene = Scene(pins={
            a: [pin(a, 0, 0, 0), pin(a, 1, 220, 0), pin(a, 2, -80, -60)],
            b: [pin(b, 3, 120, 0), pin(b, 4, 280, 0), pin(b, 5, 380, -120)],
        })

        def shared(net, offset):
            return net, *sorted((xy(120, offset), xy(220, offset)))

        return scene, shared

    def test_only_protect_shared_run_and_use_physical_departures(self):
        for transpose in (True, False):
            for along in (-1, 1):
                for out in (-1, 1):
                    scene, shared = self.fixture(transpose, along, out, ('z', 'a'))
                    expected = sorted([shared('z', 12), shared('a', 24)])
                    self.assertEqual(_channels(scene, set()), expected)
                    scene.pins = {n: pins[::-1] for n, pins in reversed(list(scene.pins.items()))}
                    self.assertEqual(_channels(scene, set()), expected)
        scene, _ = self.fixture()
        channels = _channels(scene, set())
        for x, risk in ((40, 0), (170, 2), (240, 0)):
            self.assertEqual(_channel_risk(channels, [(x, 6, x+10, 38)], [], 12), risk)

    def test_ignore_ambiguous_demand_and_single_lane(self):
        scene, _ = self.fixture()
        self.assertEqual(_channels(scene, {2}), [])
        self.assertEqual(_channels(scene, {5}), [])
        scene.body_rects.append((6, (150, 18, 172, 30)))
        self.assertEqual(_channels(scene, set()), [])
        self.assertEqual(len(_channels(scene, {6})), 2)
        scene.body_rects.clear()
        scene.marker_rects.append(('supply', (150, 18, 172, 30)))
        self.assertEqual(_channels(scene, set()), [])
        scene.marker_rects.clear()
        scene.power_nets.add('supply')
        scene.fixed_segments['supply'] = [((174, 40), (174, 24))]
        self.assertEqual(_channels(scene, set()), [])
        scene.power_nets.clear()
        scene.pins['other'] = [Pin('other', 7, 'P', (174, 40), (174, 24), (0, -1))]
        self.assertEqual(_channels(scene, set()), [])
        scene.pins.pop('other')
        scene.pins['long'][0] = replace(scene.pins['long'][0], direction=(1, 0))
        self.assertEqual(_channels(scene, set()), [])

    def test_custom_pitch_and_rollback(self):
        scene, shared = self.fixture()
        scene.options = RoutingOptions(grid_step=4, cross_clearance=13)
        self.assertEqual(_channels(scene, set()), [shared('long', 16), shared('short', 32)])
        with patch.dict('os.environ', {FLAG: 'off'}):
            self.assertEqual(_channels(scene, set()), [
                ('long', (0, 0), (220, 0)), ('short', (120, 0), (280, 0))])

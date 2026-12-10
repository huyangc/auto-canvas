"""Passive forks create display precedence, never electrical contraction."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.recognition.device_leveling import compute_levels
from netlist2schematic.plugins.passive_skeleton.network_rows import (
    FLAG, MODE, compatible_orders, discover)
from netlist2schematic.plugins.layout_shared.branch_levels import plan_branch_rows
from tests.test_branch_levels import mos, bjt, passive, current


def fixture(*, cycle=True, kind='L', bipolar=False):
    devices = {
        'feed': mos('junction', 'vdd', 'bias', 'PMOS'),
        'left': mos('side_a', 'vss', 'side_b'),
        'right': mos('side_b', 'vss', 'side_a'),
        'arm_a': passive('junction', 'side_a', kind),
        'arm_b': passive('junction', 'side_b', kind),
    }
    if cycle:
        devices['bridge'] = passive('side_a', 'side_b', kind)
    if bipolar:
        devices['feed'] = bjt('junction', 'vdd', 'bias', 'PNP')
        devices['left'] = bjt('side_a', 'vss', 'side_b')
        devices['right'] = bjt('side_b', 'vss', 'side_a')
    return devices


def evidence(devices):
    return discover(devices, to_document(devices)['components'])


class PassiveNetworkRowTests(unittest.TestCase):
    def test_fork_and_passive_cycle_give_same_display_order_without_merging_nets(self):
        for cycle in (False, True):
            for kind in ('R', 'L'):
                for bipolar in (False, True):
                    with self.subTest(cycle=cycle, kind=kind, bipolar=bipolar):
                        devices = fixture(cycle=cycle, kind=kind, bipolar=bipolar)
                        old = deepcopy(devices)
                        report = evidence(devices)
                        self.assertEqual({(r['upper'], r['lower']) for r in report['orders']},
                                         {('feed', 'left'), ('feed', 'right')})
                        self.assertEqual(report['electrical_node_merges'], [])
                        self.assertEqual(devices, old)
                        self.assertEqual(len(report['domains'][0]['control_taps']), 2)

    def test_two_port_chain_and_capacitive_fork_do_not_expand_policy(self):
        for devices in (fixture(kind='C'),
                        {'upper': mos('a', 'b'), 'lower': mos('c', 'vss'),
                         'r': passive('b', 'middle'), 'l': passive('middle', 'c', 'L')}):
            self.assertFalse(evidence(devices)['orders'])

    def test_ambiguous_feeds_rails_and_untyped_boundaries_are_rejected(self):
        variants = []
        doubled = fixture()
        doubled['other_feed'] = mos('side_b', 'vdd', 'other', 'PMOS')
        variants.append(doubled)
        rail = fixture()
        rail['arm_a']['a'] = 'vdd'
        variants.append(rail)
        source = fixture()
        source['current'] = current('junction', 'vss')
        variants.append(source)
        capacitor = fixture()
        capacitor['tap'] = passive('side_a', 'remote', 'C')
        variants.append(capacitor)
        for devices in variants:
            with self.subTest(devices=tuple(devices)):
                self.assertFalse(evidence(devices)['orders'])
                self.assertTrue(evidence(devices)['skipped'])

    def test_shared_shortened_transistor_is_not_a_second_feed(self):
        devices = fixture()
        devices['varactor'] = mos('control', 'control', 'side_a')
        report = evidence(devices)
        self.assertEqual(len(report['orders']), 2)
        self.assertEqual(len(report['domains'][0]['control_taps']), 3)

    def test_visible_body_never_becomes_a_conduction_or_ignored_short_port(self):
        for shortened in (False, True):
            devices = fixture()
            devices['body_tap'] = mos('other', 'other' if shortened else 'vss', 'control')
            comps = to_document(devices)['components']
            next(c for c in comps if c['id'] == 'body_tap')['nodes']['B'] = 'side_a'
            report = discover(devices, comps)
            self.assertFalse(report['orders'])
            self.assertEqual(report['skipped'][0]['reason'], 'unknown_active_terminal')
            self.assertFalse(report['skipped'][0]['ignored_short_ports'])

    def test_short_conduction_ports_remain_neutral_but_control_role_is_retained(self):
        devices = fixture()
        devices['short_tap'] = mos('side_a', 'side_a', 'side_b')
        report = evidence(devices)
        self.assertEqual(len(report['orders']), 2)
        domain = report['domains'][0]
        self.assertEqual({p['pin'] for p in domain['ignored_short_ports']}, {'D', 'S'})
        self.assertTrue(any(p['device'] == 'short_tap' for p in domain['control_taps']))

    def test_all_rendered_supply_boundaries_skip_fork_orders(self):
        from netlist2schematic.layout.place_and_route import power_marker_sym
        for rail in ('vee', 'VEE!', 'vdd', 'VDD!', 'vcc', 'VCC!', 'vpwr!',
                     'avdd!', 'dvdd!', '0', 'gnd!', 'VSS', 'gnds!', 'agnd!', 'dgnd!'):
            for bipolar in (False, True):
                with self.subTest(rail=rail, bipolar=bipolar):
                    self.assertIsNotNone(power_marker_sym(rail))
                    devices = fixture(bipolar=bipolar)
                    devices = {n: {k: rail if v == 'junction' else v for k, v in d.items()}
                               for n, d in devices.items()}
                    report = evidence(devices)
                    self.assertFalse(report['orders'])
                    self.assertEqual(report['skipped'][0]['reason'], 'power_boundary')
                    self.assertEqual(report['electrical_node_merges'], [])

    def test_orders_cannot_reverse_existing_precedence_and_reject_whole_domain(self):
        devices = fixture()
        proposed = evidence(devices)['orders']
        accepted, rejected = compatible_orders(devices,
            [dict(upper='left', lower='feed', reason='conduction')], proposed)
        self.assertFalse(accepted)
        self.assertEqual(len(rejected), 2)
        self.assertEqual(proposed, evidence(devices)['orders'])

    def test_intrinsic_active_cycle_cannot_supply_an_order(self):
        devices = fixture()
        devices['return'] = mos('vss', 'side_a')
        proposed = evidence(fixture())['orders']
        accepted, rejected = compatible_orders(devices, [], proposed)
        self.assertFalse(accepted)
        self.assertEqual(len(rejected), 2)

    def test_duplicate_precedence_is_not_counted_twice(self):
        devices = fixture()
        proposed = evidence(devices)['orders']
        accepted, rejected = compatible_orders(devices, proposed, proposed)
        self.assertFalse(accepted)
        self.assertFalse(rejected)

    def test_row_planning_changes_display_only_and_keeps_same_row_correspondence(self):
        devices = fixture()
        levels = compute_levels(devices)
        before = deepcopy(levels)
        doc = to_document(devices)
        comps = doc['components']
        index = {c['id']: i for i, c in enumerate(comps)}
        relation = dict(id='pair', kind='cross_coupled', roles={},
                        layout=dict(same_row=[['left', 'right']]))
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* for display evidence')):
            rows, report = plan_branch_rows(devices, levels, [0]*len(comps),
                [relation], comps, index, display_orders=evidence(devices)['orders'])
        self.assertLess(rows[index['feed']], rows[index['left']])
        self.assertEqual(rows[index['left']], rows[index['right']])
        self.assertEqual(levels, before)
        self.assertEqual(report['original_device_levels'], before['device_levels'])
        self.assertEqual(report['rl_bridges'], [])

    def test_instance_net_renaming_and_line_order_preserve_roles(self):
        devices = fixture()
        id_map = {n: 'id_' + str(97-i) for i, n in enumerate(devices)}
        net_map = {n: 'node_' + str(71-i) for i, n in enumerate(
            ('junction', 'side_a', 'side_b', 'bias'))}
        changed = {id_map[n]: {k: net_map.get(v, v) for k, v in d.items()}
                   for n, d in reversed(list(devices.items()))}
        wanted = {(id_map[r['upper']], id_map[r['lower']]) for r in evidence(devices)['orders']}
        self.assertEqual({(r['upper'], r['lower']) for r in evidence(changed)['orders']}, wanted)

    def test_polarity_dual_with_two_feeds_is_conservatively_skipped(self):
        devices = fixture(cycle=False)
        # The dual domain has two feeds and therefore no unique feeder. It
        # must not reuse a nominal 'feed' ID to choose one of the two sides.
        for d in devices.values():
            if d['cls'] == 'MOS':
                d['type'] = 'PMOS' if d['type'] == 'NMOS' else 'NMOS'
        self.assertFalse(evidence(devices)['orders'])

    def test_correspondence_and_fixed_devices_cannot_undo_network_order(self):
        from tests.test_corresponding_branch_rows import run_plan
        devices = fixture()
        devices['reference'] = mos('side_b', 'vss', 'side_b')
        rows = {n: 0 for n in devices}
        rows.update(left=1, right=1)
        orders = evidence(fixture())['orders']
        after, report = run_plan(devices, rows, display_orders=orders, fixed=['left'])
        self.assertEqual(after['left'], rows['left'])
        self.assertLess(after['feed'], after['left'])
        self.assertLess(after['feed'], after['right'])
        self.assertTrue(any(r['reason'] == 'rl_network_display_order'
                            for r in report['strict_orders']))

    def test_expired_correspondence_does_not_modify_any_rows(self):
        from tests.test_corresponding_branch_rows import run_plan
        devices = fixture()
        rows = {n: 0 for n in devices}
        rows.update(left=1, right=1)
        after, report = run_plan(devices, rows, display_orders=evidence(devices)['orders'], deadline=0)
        self.assertEqual(after, rows)
        self.assertEqual(report['stop_reason'], 'deadline')

    def test_opt_out_skips_discovery_in_real_plan_compilation(self):
        from netlist2schematic.layout import structured_placement as sp
        from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
        devices = fixture()
        doc = to_document(devices)
        args = sp.par, devices, doc['components'], doc['nets'], []
        with patch.dict(os.environ, {FLAG: 'off'}), patch(
                'netlist2schematic.plugins.passive_skeleton.network_rows.discover',
                side_effect=AssertionError('Disabled policy must not execute')):
            off = compile_plan(*args)
        with patch.dict(os.environ, {FLAG: MODE}):
            enabled = compile_plan(*args)
        self.assertNotIn('network_display_rows', off)
        self.assertEqual(len(enabled['network_display_rows']['orders']), 2)
        enabled.pop('network_display_rows')
        self.assertEqual(enabled, off)


if __name__ == '__main__':
    unittest.main()

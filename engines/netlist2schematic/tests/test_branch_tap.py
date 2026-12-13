"""Junction sharing is local to a bridge, a unique host and an incident load."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

from tests.test_normal_module_choice import OPTIONS, PAR, final_route, incumbent, mos, resistor, run
from netlist2schematic.plugins.passive_skeleton.branch_tap import Tap, find_tap


FLAG = 'NETLIST2SCHEMATIC_RSI_BRANCH_TAP'


def fixture(end='gate'):
    devices = dict(MS=mos('out', 'input', 'vss'), RD=resistor('vdd', 'out'),
                   CF=resistor('out', end, 'C'), CL=resistor('out', 'vss', 'C'),
                   CG=resistor(end, 'vss', 'C'), MP=mos('far', 'gate', 'vss'))
    return incumbent(devices, dict(MS=(1, 2), MP=(1, 4)))


def find(args, frame, name, plan=None):
    plan = args[4] if plan is None else plan
    group = next(g for g in plan['groups'] if g['members'] == [name])
    return find_tap(PAR, frame, args[1], args[3], group, plan, OPTIONS)


class BranchTapTests(unittest.TestCase):
    def test_credit_only_uses_actual_forward_common_part(self):
        for x, y in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            origin = (126, 280)
            def at(d):
                return origin[0] + d*x, origin[1] + d*y
            tap = Tap('wire', 0, at(-18), origin, (x, y), at(38))
            for d, credit in ((-3, 0), (0, 0), (20, 20), (38, 38), (64, 38)):
                self.assertEqual(tap.shared([(origin, at(d))]), credit)
            self.assertEqual(tap.shared([(at(-18), origin), (at(2), at(38))]), 0)
            elbow = (at(20)[0]+y, at(20)[1]+x)
            self.assertEqual(tap.shared([(at(20), at(8)), (origin, at(8)), (at(20), elbow)]), 20)
            self.assertEqual(tap.shared([(elbow, at(20))]), 0)

    @patch.dict(os.environ, {FLAG: 'shared'})
    def test_off_axis_incumbent_receives_credit_before_its_first_bend(self):
        args = fixture()
        tap = find(args, args[0], 'CG')
        group = next(g for g in args[4]['groups'] if g['members'] == ['CG'])
        guide = args[0].passive_module_guides[group['id']]
        port = guide['ports'][tap.end]
        self.assertNotEqual(port[1], tap.exit[1])
        _, report = run(args)
        before = next(m['before'] for m in report['modules'] if m['members'] == ['CG'])
        self.assertEqual(before['shared_approach'], 26)
        self.assertEqual(before['shared_span'], 26)
        self.assertEqual(before['estimated_cost'], before['standalone_cost'] - 52)
        # An aligned terminal without a connecting guide proves no reuse.
        guide['ports'][tap.end] = tap.point
        guide['routes'][tap.net] = []
        _, score = tap.estimate(args[0], group, (100,), dict(estimated_cost=100))
        self.assertEqual(score['estimated_cost'], 100)

    @patch.dict(os.environ, {FLAG: 'shared'})
    def test_selected_load_and_bridge_meet_at_the_projected_gate_junction(self):
        devices = dict(M1=mos('d', 'g', 'vss'), RF=resistor('d', 'g'),
                       RG=resistor('g', 'vss'))
        args = incumbent(devices, dict(M1=(1, 2)))
        _, _, nets, index, _ = args
        with patch.dict(os.environ, {FLAG: 'off'}):
            legacy, _ = run(args)
        frame, report = run(args)
        load = next(m for m in report['modules'] if m['members'] == ['RG'])
        self.assertTrue(load['accepted'])
        self.assertEqual(load['after']['tap_error'], 0)
        gate = frame.pin_world(index['M1'], 'G')
        self.assertNotEqual(legacy.pin_world(index['RG'], '1')[1], gate[1])
        self.assertEqual(frame.pin_world(index['RG'], '1')[1], gate[1])
        tap = find(args, frame, 'RG')
        self.assertEqual(load['shared_tap']['point'], tap.point)
        routes, _, validation = final_route(PAR, nets, frame, index)
        self.assertTrue(validation['valid'])
        # Both arms on the gate axis and the branch to RF meet at the tap.
        arms = [b if a == tap.point else a for a, b in dict(routes)['g']
                if tap.point in (a, b)]
        self.assertEqual(len(arms), 3)
        self.assertEqual(sum(y == gate[1] for _, y in arms), 2)

    @patch.dict(os.environ, {FLAG: 'shared'})
    def test_gate_and_channel_use_the_same_bounded_normal_window(self):
        for end, load in (('gate', 'CG'), ('far', 'RD')):
            args = fixture(end)
            f, _, nets, index, _ = args
            saved = deepcopy(f.passive_module_guides)
            with patch('netlist2schematic.routing.orthogonal_router._find_path',
                       side_effect=AssertionError('no route during placement')):
                after, report = run(args)
            self.assertEqual(f.passive_module_guides, saved)
            self.assertEqual(after.row_y, f.row_y)
            self.assertEqual(after.column_x, f.column_x)
            for name in ('MS', 'MP'):
                i = index[name]
                self.assertEqual(after.pos_of(i), f.pos_of(i))
                self.assertEqual(after.orient[i], f.orient[i])
            record = next(m for m in report['modules'] if m['members'] == [load])
            self.assertIn('shared_tap', record)
            self.assertLessEqual(record['after']['estimated_cost'], record['before']['estimated_cost'])
            self.assertLessEqual(report['trials'], 64)
            self.assertLessEqual(record['legal_alternatives'], 4)
            self.assertTrue(final_route(PAR, nets, after, index)[2]['valid'])

    @patch.dict(os.environ, {FLAG: 'shared'})
    def test_ambiguity_broken_approach_and_opposite_rail_are_excluded(self):
        args = fixture('far')
        frame, _ = run(args)
        self.assertIsNotNone(find(args, frame, 'RD'))
        self.assertIsNone(find(args, frame, 'CL'))
        plan = deepcopy(args[4])
        bridge = next(g for g in plan['groups'] if g['role'] == 'bridge')
        plan['groups'].append(deepcopy(bridge))
        self.assertIsNone(find(args, frame, 'RD', plan))
        plan['groups'].pop()
        bridge['anchors']['out'].append(('MP', 'G'))
        self.assertIsNone(find(args, frame, 'RD', plan))
        frame.passive_module_guides[bridge['id']]['routes']['out'] = []
        self.assertIsNone(find(args, frame, 'RD'))

    @patch.dict(os.environ, {FLAG: 'shared'})
    def test_fixed_load_and_expired_deadline_keep_incumbent(self):
        args = fixture()
        f, _, _, idx, _ = args
        f.fixed = {idx['CG']}
        after, report = run(args)
        self.assertEqual(f.pos_of(idx['CG']), after.pos_of(idx['CG']))
        self.assertTrue(any(g['reason'] == 'fixed_guest' for g in report['skipped']))
        for kwargs in ({'seconds': 0}, {'max_trials': 0}):
            after, report = run(args, **kwargs)
            self.assertFalse(report['applied'])
            self.assertEqual(0, report['trials'])
            self.assertEqual(f.passive_module_guides, after.passive_module_guides)

    def test_disabling_never_consults_the_extension(self):
        with patch.dict(os.environ, {FLAG: 'off'}), patch(
                'netlist2schematic.plugins.passive_skeleton.branch_tap.find_tap',
                side_effect=AssertionError('opt out')):
            _, report = run(fixture())
            self.assertFalse(any('shared_tap' in m for m in report['modules']))

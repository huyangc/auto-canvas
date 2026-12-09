"""Local arms retain their own host access instead of forcing a geometric hub."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

from tests import test_junction_modules as legacy
from tests.test_junction_modules import fixture, run
from tests.test_series_alignment import PAR
from netlist2schematic.plugins.passive_skeleton import junction_modules as joint
from netlist2schematic.plugins.passive_skeleton import junction_local
from netlist2schematic.routing.sa_routing import final_route
from netlist2schematic.routing.orthogonal_router import RoutingFailure

FLAG = 'NETLIST2SCHEMATIC_RSI_JOINT_ACCESS'


@patch.dict(os.environ, {FLAG: 'host-local'})
class LocalJunctionTests(unittest.TestCase):
    def check(self, args):
        snapshot = deepcopy(args[0].__dict__)
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* during placement')):
            after, report = run(args)
        self.assertTrue(report['applied'], report)
        action = report['actions'][0]
        self.assertLess(action['organization_after']['host_access_distance'],
                        action['organization_before']['host_access_distance'])
        self.assertEqual(action['organization_after']['common_lane_error'], 0)
        legacy.JunctionModuleTests.assert_frame(self, args, after)
        self.assertEqual(args[0].passive_local_offsets, snapshot['passive_local_offsets'])
        # Distinct real common ports remain connected by ordinary wire guides.
        relation = report['relations'][0]
        groups = {g['id']: g for g in args[4]['groups']}
        ports = [after.passive_module_guides[a['group']]['ports'][
            groups[a['group']]['ends'].index(relation['net'])] for a in relation['arms']]
        self.assertNotEqual(ports[0], ports[1])
        self.assertTrue(final_route(PAR, args[2], after, args[3])[2]['valid'])
        return after, report

    def test_real_local_arms_preserve_full_connectivity_and_frame(self):
        self.check(fixture()[0])

    def test_port_roles_not_polarity_or_instance_names(self):
        for kwargs in (dict(kind='PMOS'), dict(kind='NPN'), dict(kind='PNP'),
                       dict(renamed=True), dict(mirrored=True), dict(shift=(200, 400))):
            with self.subTest(**kwargs):
                self.check(fixture(**kwargs)[0])

    def test_reordering_and_translation_preserve_the_same_placement(self):
        original, _ = fixture()
        placed, _ = run(original)
        for kwargs in (dict(renamed=True), dict(shift=(200, 400))):
            args, names = fixture(**kwargs)
            result, report = run(args)
            self.assertTrue(report['applied'])
            delta = kwargs.get('shift', (0, 0))
            for name, mapped in names.items():
                self.assertEqual(result.pos_of(args[3][mapped]),
                    tuple(placed.pos_of(original[3][name])[k]+delta[k] for k in (0, 1)))

    def test_fixed_and_ambiguous_relations_are_not_moved(self):
        args, _ = fixture()
        args[0].fixed = {args[3]['A']}
        result, report = run(args)
        self.assertIs(result, args[0])
        self.assertFalse(report['applied'])
        for group in args[4]['groups']:
            group['anchors']['control'].append(['THIRD', 'G'])
        args[1].append(dict(id='THIRD', symbol='nmos'))
        self.assertFalse(joint.discover(args[4], args[1])[0])

    def test_unsafe_and_unfinished_trial_retains_incumbent(self):
        args, _ = fixture()
        actual = joint._joint_score
        count = 0
        def unfinished(*a, **kw):
            nonlocal count
            count += 1
            if count > 1:
                raise RoutingFailure('deadline', dict(reason='quality_time_budget'))
            return actual(*a, **kw)
        with patch.object(joint, '_joint_score', side_effect=unfinished):
            result, report = run(args)
        self.assertIs(result, args[0])
        self.assertFalse(report['applied'])
        with patch('netlist2schematic.plugins.preflight.placement_preflight._static_faults',
                   return_value=dict(count=1, hard={'body_overlap'}, violations=[])):
            result, report = run(args)
        self.assertIs(result, args[0])
        self.assertFalse(report['applied'])

    def test_no_extra_quota_and_no_work_after_expiry(self):
        args, _ = fixture()
        for kw in (dict(max_trials=0), dict(deadline=0), dict(max_trials=1)):
            result, report = run(args, **kw)
            self.assertLessEqual(report['trials'], kw.get('max_trials', 0))
            if report['trials'] == 0:
                self.assertIs(result, args[0])

    def test_off_never_calls_new_proposal_or_measurement(self):
        args, _ = fixture()
        with patch.dict(os.environ, {FLAG: 'off'}), \
                patch.object(junction_local, 'proposals', side_effect=AssertionError('off')), \
                patch.object(junction_local, 'organization', side_effect=AssertionError('off')):
            result, report = run(args)
        self.assertTrue(report['applied'])
        self.assertNotIn('policy', report)
        self.assertEqual(report['actions'][0]['after_error'], 0)


if __name__ == '__main__':
    unittest.main()

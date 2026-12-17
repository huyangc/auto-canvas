"""Formal common rails must remain physical wires in the native plan."""
from copy import deepcopy
import unittest
from engine_export import _apply_verified_rails


class RailExportTests(unittest.TestCase):
    def setUp(self):
        self.wire = dict(power=[
            dict(component_id=name, pin='S', net=net, symbol=glyph)
            for name, net, glyph in (
                ('left', 'vss', 'ground'), ('right', 'vss', 'ground'),
                ('device', '0', 'ground'))])
        self.group = dict(net='vss', side='bottom', ports=[['left','S'],['right','S']],
                          anchor=[100,260], segments=[[[40,220],[160,220]],
                          [[40,200],[40,220]], [[160,200],[160,220]], [[100,220],[100,260]]])
        self.profile = dict(markers=[dict(net_id='low')],net_names=dict(low='vss'))

    def apply(self):
        _apply_verified_rails(self.profile,self.wire,[self.group],[0,20])

    def test_rotated_symbol_lands_on_actual_pin_with_every_tap(self):
        self.apply()
        shared, independent = self.wire['power']
        self.assertEqual(shared['origin'],[100,280])
        self.assertEqual(shared['anchor'],[100,260])
        self.assertEqual(shared['segments'],self.group['segments'])
        self.assertEqual(shared['rail_taps'], [dict(component_id=name, pin='S')
                                              for name in ('left', 'right')])
        self.assertNotIn('rail_taps', independent)
        self.assertEqual(independent['net'],'0')

    def test_authored_markers_are_never_orphaned(self):
        self.profile['markers'].append(dict(net_id='low'))
        before=deepcopy(self.wire)
        self.apply()
        self.assertEqual(before,self.wire)

    def test_same_glyph_cannot_conflate_ground_and_negative_supply(self):
        self.group['ports'][1][0]='device'
        with self.assertRaisesRegex(ValueError,'native inputs'):
            self.apply()

    def test_mixed_export_rechecks_restored_taps_before_mutation(self):
        # Two markers may directly touch the first two taps on the same net.
        # The spare third seat cannot substitute for either contact.
        self.profile['net_names']['high'] = 'vdd'
        self.profile['markers'].extend([dict(net_id='high'), dict(net_id='high')])
        self.wire['power'].extend(dict(component_id=name, pin='S', net='vdd', symbol='vdd-port')
                                  for name in ('third', 'fourth', 'spare'))
        second = dict(self.group, net='vdd', side='top', ports=[['third', 'S'], ['fourth', 'S']])
        original = deepcopy(self.wire)
        checked = []

        def reject(subset):
            self.assertEqual(original, self.wire)
            checked.append(subset)
            raise ValueError('Shared supply symbol overlaps an independent supply lead')

        params = self.profile, self.wire, [self.group, second], [0, 20]
        _apply_verified_rails(*params, check_subset=reject)
        self.assertEqual(original, self.wire)
        self.assertEqual(checked, [[self.group]])
        _apply_verified_rails(*params, check_subset=checked.append)
        self.assertEqual(checked, [[self.group], [self.group]])
        self.assertEqual([x['component_id'] for x in self.wire['power']],
                         ['left', 'device', 'third', 'fourth', 'spare'])
        self.assertEqual(self.wire['power'][0]['segments'], self.group['segments'])

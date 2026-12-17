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

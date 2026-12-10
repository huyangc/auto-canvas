"""Do not count rigid drawing transforms or orientation-only edits as layout."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_layout_changes import describe


class LayoutChangeTests(unittest.TestCase):
    def fixture(self):
        return dict(layout_grid=dict(column_x=[20,120,220], row_y=[30,130]),
                    placement={n:dict(row=r,col=c,orient=0) for n,r,c in [('a',0,0),('b',0,1),('c',1,2)]})

    def test_rigid_translation_reflection_and_orientation_are_not_reorganization(self):
        a=self.fixture();b=deepcopy(a)
        b['layout_grid']['column_x']=[450-x for x in a['layout_grid']['column_x']]
        b['layout_grid']['row_y']=[y+200 for y in a['layout_grid']['row_y']]
        b['placement']['a']['orient']=4
        self.assertEqual(describe(a,b)['changed_count'],0)

    def test_inserted_offset_and_alignment_shift_are_counted(self):
        a=self.fixture();b=deepcopy(a)
        b['placement']['a']['local_offset']=[35,-10]
        b['placement']['a']['dx']=6
        value=describe(a,b)
        self.assertEqual(value['relative_position_changes'],{'a':[41,-10]})
        self.assertIsNone(value['material_layout_improvement'])

    def test_wrong_device_set_remains_unknown(self):
        a=self.fixture();b=deepcopy(a);del b['placement']['a']
        self.assertEqual(describe(a,b)['state'],'unknown')

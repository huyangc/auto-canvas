"""Bridge display axes follow real ports without becoming conduction rules."""
from copy import deepcopy
from unittest.mock import patch
import unittest

from tests.test_terminal_slots import incumbent, OPTIONS
from tests.test_passive_placement import mos, resistor
from tests.test_series_alignment import PAR
from netlist2schematic.plugins.passive_skeleton.bridge_reservation import FLAG, direction
from netlist2schematic.plugins.passive_skeleton.placement import _anchor_geometry
from netlist2schematic.routing.sa_routing import final_route


class BridgeReservationTests(unittest.TestCase):
    def fixture(self):
        devices=dict(A=mos('out','in'), B=mos('sink','feed'), R=resistor('out','feed'))
        return devices, dict(A=(0,2),B=(2,2))

    def test_vertical_feedback_is_inserted_without_changing_logical_active_rows(self):
        devices,cells=self.fixture()
        with patch.dict('os.environ',{FLAG:'port-span'}):
            frame,comps,nets,index,plan=incumbent(devices,cells)
            vector,first,second,live=_anchor_geometry(PAR,frame,comps,index,plan['groups'][0],OPTIONS)
        self.assertEqual(vector[0],0)
        self.assertEqual({n:frame.cell_of[index[n]] for n in cells},cells)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_off_retains_horizontal_bridge_proposal(self):
        devices,cells=self.fixture()
        with patch.dict('os.environ',{FLAG:'off'}):
            frame,comps,nets,index,plan=incumbent(devices,cells)
            vector,*_=_anchor_geometry(PAR,frame,comps,index,plan['groups'][0],OPTIONS)
        self.assertEqual(vector[1],0)

    def test_fitting_span_does_not_expand_an_already_sufficient_side_corridor(self):
        devices,cells=self.fixture();cells['B']=(1,2)
        with patch.dict('os.environ',{FLAG:'fitting-span'}):
            frame,comps,nets,index,plan=incumbent(devices,cells)
        self.assertEqual(frame.pos_of(index['B'])[1]-frame.pos_of(index['A'])[1],126)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_whole_chain_must_fit_before_switching_the_reserved_axis(self):
        devices,cells=self.fixture();cells['B']=(1,2)
        devices['R']=resistor('out','internal');devices['C']=resistor('internal','feed','C')
        with patch.dict('os.environ',{FLAG:'fitting-span'}):
            frame,comps,nets,index,plan=incumbent(devices,cells)
            vector,*_=_anchor_geometry(PAR,frame,comps,index,plan['groups'][0],OPTIONS)
        self.assertEqual(vector[1],0)

    def test_bounded_gap_uses_only_missing_port_clearance(self):
        devices,cells=self.fixture();cells['B']=(1,2)
        devices['A'].update(type='PMOS',model='PMOS',s='vdd',bulk='vdd')
        with patch.dict('os.environ',{FLAG:'bounded-span'}):
            frame,comps,nets,index,plan=incumbent(devices,cells)
            vector,*_=_anchor_geometry(PAR,frame,comps,index,plan['groups'][0],OPTIONS)
        self.assertEqual(vector[0],0)
        distance=frame.pos_of(index['B'])[1]-frame.pos_of(index['A'])[1]
        # Same column, distinct rows: the missing 16 units must actually be
        # reserved, not merely allowed when choosing the longitudinal axis.
        self.assertEqual(distance,142)
        self.assertLessEqual(distance,126+2*OPTIONS.cross_clearance)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_typed_roles_do_not_change_and_translation_cannot_change_axis(self):
        devices,cells=self.fixture()
        frame,comps,nets,index,plan=incumbent(devices,cells)
        group=plan['groups'][0]
        with patch.dict('os.environ',{FLAG:'port-span'}):
            original=direction(PAR,frame,index,group,('A','D'),('B','G'),OPTIONS,(1,0))
            moved=deepcopy(frame)
            moved.column_x=[x+138 for x in frame.column_x]
            moved.row_y=[y-74 for y in frame.row_y]
            self.assertEqual(direction(PAR,moved,index,group,('A','D'),('B','G'),OPTIONS,(1,0)),original)
            for role in ('conduction_inline','source_inline','terminal_bank'):
                other=dict(group,role=role)
                self.assertEqual(direction(PAR,frame,index,other,('A','D'),('B','G'),OPTIONS,(1,0)),(1,0))

    def test_fixed_suffix_retains_routable_horizontal_proposal(self):
        from tests.test_terminal_slots import base_placement
        devices,cells=self.fixture();cells['B']=(1,2)
        devices['A'].update(type='PMOS',model='PMOS',s='vdd',bulk='vdd')
        def fixed_core(*args,**kwargs):
            result=base_placement(*args,**kwargs)
            core=result[0]
            core.fixed={i for i,c in enumerate(core.comps) if c['id']=='B'}
            return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}), patch(
                'tests.test_terminal_slots.base_placement',side_effect=fixed_core):
            frame,comps,nets,index,plan=incumbent(devices,cells)
            vector,*_=_anchor_geometry(PAR,frame,comps,index,plan['groups'][0],OPTIONS)
        self.assertEqual(vector[1],0)
        self.assertEqual(frame.pos_of(index['B'])[1],190)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_renaming_and_reordering_preserve_the_rule_and_connections(self):
        devices,cells=self.fixture();cells['B']=(1,2)
        devices['A'].update(type='PMOS',model='PMOS',s='vdd',bulk='vdd')
        rename={'A':'right_device','B':'left_device','R':'bridge_part',
                'out':'z_terminal','feed':'a_terminal','in':'control_one','sink':'output_two'}
        renamed={rename[name]:{k:rename.get(v,v) if isinstance(v,str) and k not in ('type','model','value') else v for k,v in dev.items()}
                 for name,dev in reversed(list(devices.items()))}
        cells={rename[name]:cell for name,cell in cells.items()}
        with patch.dict('os.environ',{FLAG:'bounded-span'}), patch(
                'netlist2schematic.routing.sa_routing.final_route',side_effect=AssertionError('No A* during insertion')):
            frame,comps,nets,index,plan=incumbent(renamed,cells)
            vector,*_=_anchor_geometry(PAR,frame,comps,index,plan['groups'][0],OPTIONS)
        self.assertEqual(vector[0],0)
        self.assertEqual({name:frame.cell_of[index[name]] for name in cells},cells)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])


if __name__=='__main__':
    unittest.main()

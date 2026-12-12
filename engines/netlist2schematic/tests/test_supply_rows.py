"""A conflicting supply halo belongs to its active row, not to a parked guest."""
import os
from time import perf_counter
import unittest
from unittest.mock import patch

from tests.test_passive_placement import base_placement, mos, resistor
from tests.test_series_alignment import PAR
from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.plugins.passive_skeleton.placement import make_frame
from netlist2schematic.plugins.passive_skeleton.supply_rows import FLAG, reserve_supply_rows
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions, build_scene, static_shape_conflicts


def fixture(spacing=106, offset=64):
    cells = {'first':(0,1), 'second':(1,1), 'third':(2,1)}
    parts = {name:mos('d'+name,'g'+name) for name in cells}
    core, *_ = base_placement(parts,cells)
    core.row_y = [offset+spacing*i for i in range(len(core.row_y))]
    doc = to_document(dict(**parts, R=resistor('dsecond','0')))
    comps = doc['components']
    index = {c['id']:i for i,c in enumerate(comps)}
    options = RoutingOptions()
    return make_frame(PAR,core,comps,index,options), doc['nets'], index, options


@patch.dict(os.environ, {FLAG:'channel'})
class SupplyRowsTests(unittest.TestCase):
    def test_two_seams_one_change_each_preserves_columns_and_real_geometry(self):
        for offset in (-131,64):
            frame,nets,index,options=fixture(offset=offset)
            original=list(frame.row_y)
            self.assertEqual(len(static_shape_conflicts(build_scene(PAR,nets,frame,index))),2)
            result,changes=reserve_supply_rows(PAR,frame,nets,index,options,set(),None)
            self.assertEqual([change['added'] for change in changes],[16,16])
            self.assertEqual(frame.row_y, original)
            self.assertEqual(result.column_x,frame.column_x)
            self.assertEqual(result.cell_of,frame.cell_of)
            self.assertEqual(result.orient,frame.orient)
            self.assertEqual(static_shape_conflicts(build_scene(PAR,nets,result,index)),[])
            for i in range(len(frame.comps)):
                self.assertEqual(frame.pos_of(i)[0],result.pos_of(i)[0])

    def test_rollback_with_fixed_lower_row_deadline_and_opt_out(self):
        frame,nets,index,options=fixture()
        original=list(frame.row_y)
        args=PAR,frame,nets,index,options
        self.assertIs(reserve_supply_rows(*args,{index['third']},None)[0],frame)
        with patch.dict(os.environ,{FLAG:'off'}):
            self.assertIs(reserve_supply_rows(*args,set(),None)[0],frame)
        with self.assertRaises(RoutingFailure):
            reserve_supply_rows(*args,set(),perf_counter()-1)
        self.assertEqual(frame.row_y,original)
        frame.passive_module_guides={'existing':{}}
        self.assertIs(reserve_supply_rows(*args,set(),None)[0],frame)

    def test_adequate_spacing_does_not_grow(self):
        frame,nets,index,options=fixture(130)
        result,changes=reserve_supply_rows(PAR,frame,nets,index,options,set(),None)
        self.assertIs(result,frame)
        self.assertEqual(changes,[])

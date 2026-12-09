"""Port-facing poses cannot move a host, erase a branch or seed a fake wire."""
from copy import deepcopy
import os
import time
import unittest
from unittest.mock import patch

from tests.test_passive_placement import base_placement, mos, resistor, structured
from netlist2schematic.plugins.passive_skeleton.multiport_arms import discover, refine, FLAG
from netlist2schematic.plugins.passive_skeleton.modules import build_modules
from netlist2schematic.routing.routing_rules import RoutingOptions


def fixture():
    devices = dict(M=mos('drain','gate'), L=resistor('gate','hub','L'),
        R=resistor('hub','internal'), C=resistor('internal','drain','C'),
        bias=resistor('hub','bias'))
    pl, comps, nets, index = base_placement(devices,
        dict(M=(2,3),L=(0,2),R=(0,0),C=(1,0),bias=(1,1)))
    return pl, comps, nets, index, build_modules(structured.par,comps,nets)


class MultiportArmTests(unittest.TestCase):
    def test_only_unique_path_before_junction_is_recognized(self):
        pl, comps, nets, index, plan = fixture()
        groups, skipped = discover(plan,comps,nets)
        self.assertEqual([g['members'] for g in groups],[['L']])
        self.assertEqual(groups[0]['junction'],'hub')
        self.assertEqual(groups[0]['host'],['M','G'])
        self.assertEqual(groups[0]['module']['ends'],['gate','hub'])
        self.assertEqual(len(nets['hub']),3)
        extra = dict(id='another',symbol='nmos',nodes=dict(G='gate',D='other',S='0'))
        self.assertEqual(discover(plan,comps+[extra],{**nets,'gate':nets['gate']+[('another','G')]})[0],[])

    def test_real_geometry_transaction_preserves_host_and_other_parts(self):
        pl, comps, nets, index, plan = fixture()
        original = deepcopy((pl.cell_of,pl.orient,pl.column_x,pl.row_y,nets))
        with patch.dict(os.environ,{FLAG:'port-arms'}), patch(
                'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A*')):
            new, report = refine(structured.par,pl,comps,nets,index,plan,RoutingOptions(),deadline=time.perf_counter()+2)
        self.assertTrue(report['applied'],report)
        self.assertEqual(original,(pl.cell_of,pl.orient,pl.column_x,pl.row_y,nets))
        for name in index.keys()-{'L'}:
            self.assertEqual(new.pos_of(index[name]),pl.pos_of(index[name]))
            self.assertEqual(new.orient[index[name]],pl.orient[index[name]])
        self.assertEqual(report['actions'][0]['after_error'],0)
        self.assertLessEqual(report['actions'][0]['after_estimate'],report['actions'][0]['before_estimate'])
        self.assertFalse(new.passive_module_guides)

    def test_off_fixed_and_deadline_leave_no_partial_mutation(self):
        for off, fixed, expired in ((True,False,False),(False,True,False),(False,False,True)):
            pl, comps, nets, index, plan = fixture()
            if fixed: pl.fixed={index['L']}
            with patch.dict(os.environ,{FLAG:'off' if off else 'port-arms'}):
                new, report = refine(structured.par,pl,comps,nets,index,plan,RoutingOptions(),
                    deadline=time.perf_counter()-1 if expired else time.perf_counter()+2)
            self.assertIs(new,pl)
            if expired: self.assertEqual(report['stop_reason'],'time_budget')

    def test_rename_reorder_mirror_translation_and_bipolar(self):
        pl, comps, nets, index, plan = fixture()
        renames={n:'part'+str(k) for k,n in enumerate(index)}
        cc=[dict(c,id=renames[c['id']],nodes={p:'wire_'+n if n!='0' else n for p,n in c['nodes'].items()})
            for c in reversed(comps)]
        nn={'wire_'+n if n!='0' else n:[(renames[name],p) for name,p in ts] for n,ts in reversed(list(nets.items()))}
        pp=build_modules(structured.par,cc,nn)
        self.assertEqual(discover(pp,cc,nn)[0][0]['members'],[renames['L']])
        for mirror in (False,True):
            shifted=deepcopy(pl)
            shifted.column_x=[x+500 for x in pl.column_x]
            shifted.row_y=[y+200 for y in pl.row_y]
            if mirror:
                shifted.cell_of=[(r,pl.cols-1-c) for r,c in pl.cell_of]
                shifted.orient[index['M']]=1
                shifted.set_state(shifted.cell_of,shifted.orient)
            with patch.dict(os.environ,{FLAG:'port-arms'}):
                new, report=refine(structured.par,shifted,comps,nets,index,plan,RoutingOptions(),deadline=time.perf_counter()+2)
            self.assertTrue(report['applied'],report)
            self.assertEqual(report['actions'][0]['after_error'],0)
        bipolar=deepcopy(comps)
        bipolar[index['M']].update(symbol='npn',nodes=dict(C='drain',B='gate',E='0'))
        bn={n:[(name,{'D':'C','G':'B','S':'E'}.get(p,p) if name=='M' else p) for name,p in ts] for n,ts in nets.items()}
        self.assertEqual(discover(plan,bipolar,bn)[0][0]['host'],['M','B'])


if __name__=='__main__':unittest.main()

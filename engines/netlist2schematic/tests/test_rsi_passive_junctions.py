"""Atomic star-arm organization retains branch nodes and the active frame."""
from copy import deepcopy
import os
import time
import unittest
from unittest.mock import patch

from tests.test_rsi_multiport_arms import fixture
from tests.test_passive_placement import structured
from netlist2schematic.plugins.passive_skeleton.passive_junctions import discover, refine
from netlist2schematic.plugins.passive_skeleton.modules import build_modules
from netlist2schematic.routing.routing_rules import RoutingOptions


class PassiveJunctionTests(unittest.TestCase):
    def test_whole_island_transaction_keeps_host_and_real_branch(self):
        pl,cc,nn,ii,plan=fixture();before=deepcopy((pl.cell_of,pl.orient,nn))
        relations,skipped=discover(structured.par,plan,cc,nn)
        self.assertEqual(len(relations),1)
        self.assertEqual({a['kind'] for a in relations[0]['arms']},{'channel','control','open'})
        with patch.dict(os.environ,NETLIST2SCHEMATIC_RSI_ATTACHMENTS='junction-arms'),patch(
                'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A*')):
            new,report=refine(structured.par,pl,cc,nn,ii,plan,RoutingOptions(),deadline=time.perf_counter()+2)
        self.assertTrue(report['applied'],report)
        self.assertEqual(before,(pl.cell_of,pl.orient,nn))
        self.assertEqual(new.pos_of(ii['M']),pl.pos_of(ii['M']))
        self.assertEqual(new.orient[ii['M']],pl.orient[ii['M']])
        self.assertEqual(new.cell_of,pl.cell_of)
        self.assertEqual(new.column_x,pl.column_x);self.assertEqual(new.row_y,pl.row_y)
        self.assertEqual(len(nn['hub']),3)
        self.assertFalse(new.passive_module_guides)
        self.assertLess(report['actions'][0]['after_estimate'],report['actions'][0]['before_estimate'])

    def test_cycles_shared_hosts_and_extra_junctions_do_not_gain_roles(self):
        pl,cc,nn,ii,plan=fixture()
        extra=dict(id='M2',symbol='nmos',nodes=dict(D='drain2',G='gate',S='0'))
        nn2={**nn,'gate':nn['gate']+[('M2','G')],'drain2':[('M2','D')],'0':nn['0']+[('M2','S')]}
        plan2=build_modules(structured.par,cc+[extra],nn2)
        self.assertEqual(discover(structured.par,plan2,cc+[extra],nn2)[0],[])

    def test_passive_taps_do_not_hide_a_unique_actual_channel_host(self):
        pl,cc,nn,ii,plan=fixture()
        extra=dict(id='load',symbol='capacitor',nodes={'1':'drain','2':'0'})
        wires={**nn,'drain':nn['drain']+[('load','1')],'0':nn['0']+[('load','2')]}
        relations,_=discover(structured.par,plan,cc+[extra],wires)
        self.assertEqual(len(relations),1)
        arm=next(a for a in relations[0]['arms'] if a['kind']=='channel')
        self.assertEqual(arm['host'],['M','D'])
        self.assertEqual(arm['anchors']['drain'],[['M','D'],['load','1']])
        extra=dict(id='branch',symbol='capacitor',nodes={'1':'internal','2':'outer'})
        nn2={**nn,'internal':nn['internal']+[('branch','1')],'outer':[('branch','2')]}
        plan2=build_modules(structured.par,cc+[extra],nn2)
        self.assertEqual(discover(structured.par,plan2,cc+[extra],nn2)[0],[])

    def test_timeout_and_static_rejection_leave_original_unchanged(self):
        for mode in ('expired','geometry','fixed','off'):
            pl,cc,nn,ii,plan=fixture()
            if mode=='fixed':pl.fixed={ii['R']}
            from contextlib import nullcontext
            ctx=(patch('netlist2schematic.plugins.passive_skeleton.passive_junctions._static_faults',
                       return_value=dict(count=1,hard=1)) if mode=='geometry' else nullcontext())
            with patch.dict(os.environ,NETLIST2SCHEMATIC_RSI_ATTACHMENTS='off' if mode=='off' else 'junction-arms'),ctx:
                new,report=refine(structured.par,pl,cc,nn,ii,plan,RoutingOptions(),
                    deadline=time.perf_counter()-1 if mode=='expired' else time.perf_counter()+2)
            self.assertIs(new,pl)

    def test_rename_reorder_translation_mirror_equivalence(self):
        pl,cc,nn,ii,plan=fixture()
        names={n:'part'+str(i) for n,i in ii.items()}
        renamed=[dict(c,id=names[c['id']]) for c in reversed(cc)]
        wires={n:[(names[name],p) for name,p in ts] for n,ts in reversed(list(nn.items()))}
        other=discover(structured.par,build_modules(structured.par,renamed,wires),renamed,wires)[0]
        self.assertEqual(set(other[0]['members']),{names[n] for n in ('L','R','C','bias')})
        for mirror in (False,True):
            shifted=deepcopy(pl);shifted.column_x=[x+200 for x in pl.column_x];shifted.row_y=[y+100 for y in pl.row_y]
            if mirror:
                shifted.set_state([(r,pl.cols-1-c) for r,c in pl.cell_of],pl.orient)
                shifted.orient[ii['M']]=1
            with patch.dict(os.environ,NETLIST2SCHEMATIC_RSI_ATTACHMENTS='junction-arms'):
                new,report=refine(structured.par,shifted,cc,nn,ii,plan,RoutingOptions(),deadline=time.perf_counter()+2)
            self.assertTrue(report['applied'],report)


if __name__=='__main__':unittest.main()

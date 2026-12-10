"""Correspondence may stretch display columns; electrical order is immutable."""
from copy import deepcopy
import os
from time import perf_counter
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.columns.display_domains import coordinate, FLAG
from tests.test_corresponding_branch_rows import run_plan
from tests.test_branch_levels import mos
from netlist2schematic.recognition.device_leveling import compute_levels


def relation(a,b,kind='current_mirror'):
    return dict(a=a,b=b,kind=kind,kinds=[kind])


class DisplayDomainTests(unittest.TestCase):
    def test_supply_lock_does_not_hide_an_original_self_cycle(self):
        devices = dict(reference=mos('vdd', 'vdd', 'vdd', 'PMOS'),
                       output=mos('out', 'vdd', 'vdd', 'PMOS'))
        rows = dict(reference=0, output=1)
        with patch.dict(os.environ, {FLAG: 'coordinate'}):
            result, report = run_plan(devices, rows)
        self.assertEqual(result, rows)
        self.assertTrue(any(c['locked_reason'] == 'supply_connected_column' for c in report['columns']))
        self.assertEqual(report['display_domains']['stop_reason'], 'fixed_or_cyclic_member')

    def test_real_planner_keeps_fixed_member_but_supply_is_not_a_fixed_row(self):
        from tests.test_corresponding_branch_rows import mirror
        devices, rows = mirror()
        devices['reference']['d'] = devices['reference']['g'] = 'vdd'
        devices['output']['g'] = 'vdd'
        with patch.dict(os.environ, {FLAG: 'coordinate'}):
            fixed, _ = run_plan(devices, rows, fixed=('reference',))
            coordinated, report = run_plan(devices, rows)
        self.assertEqual(fixed, rows)
        self.assertEqual(coordinated['reference'], coordinated['output'])
        self.assertEqual(report['electrical_edges_added'], [])
        self.assertTrue(all(coordinated[e['upper']] < coordinated[e['lower']]
                            for e in report['strict_orders']))

    def test_real_planner_propagates_side_branch_instead_of_breaking_conduction(self):
        from tests.test_corresponding_branch_rows import stacks
        devices, rows = stacks()
        devices['lower']['s'] = 'main_last'
        devices['ref_lower']['s'] = 'ref_last'
        devices.update(bottom=mos('main_last', '0', 'control_c'),
                       ref_bottom=mos('ref_last', '0', 'control_c'),
                       side=mos('ref_join', '0', 'side_control'))
        rows.update(bottom=3, ref_bottom=2, side=1)
        with patch.dict(os.environ, {FLAG: 'off'}):
            original, _ = run_plan(devices, rows)
        with patch.dict(os.environ, {FLAG: 'coordinate'}):
            coordinated, report = run_plan(devices, rows)
        self.assertEqual(original, rows)
        self.assertEqual(coordinated['upper'], coordinated['ref_upper'])
        self.assertEqual(coordinated['lower'], coordinated['ref_lower'])
        self.assertGreater(coordinated['side'], coordinated['ref_upper'])
        self.assertEqual(max(coordinated.values()), max(rows.values()))
        self.assertTrue(all(coordinated[e['upper']] < coordinated[e['lower']]
                            for e in report['strict_orders']))

    def test_mirror_endpoints_share_row_without_extending_drawing(self):
        rows=dict(a=0,ref=1,b=0,out=2,c=0,out2=2)
        orders=[dict(upper=a,lower=b) for a,b in [('a','ref'),('b','out'),('c','out2')]]
        current,report=coordinate(rows,rows,[relation('ref','out'),relation('ref','out2')],orders)
        self.assertEqual(current,dict(a=0,ref=2,b=0,out=2,c=0,out2=2))
        self.assertTrue(report['applied']);self.assertFalse(report['row_expansion'])
        self.assertEqual(rows['ref'],1)

    def test_multioutput_mirror_does_not_override_different_branch_contexts(self):
        rows=dict(ref=0,tail=3,load=1,inputA=1,inputB=2)
        rels=[relation('ref','tail'),relation('ref','load'),
              relation('inputA','inputB','differential_pair')]
        out,report=coordinate(rows,rows,rels,[])
        self.assertEqual({n:out[n] for n in ('ref','tail','load')},
                         {n:rows[n] for n in ('ref','tail','load')})
        self.assertEqual(out['inputA'],out['inputB'])
        self.assertEqual(report['skipped'][0]['reference'],'ref')

    def test_pair_alignment_propagates_strict_order(self):
        rows=dict(loadA=0,a=1,loadB=0,cascode=1,b=2,tail=3)
        edges=[('loadA','a'),('loadB','cascode'),('cascode','b'),('a','tail'),('b','tail')]
        out,report=coordinate(rows,rows,[relation('a','b','differential_pair')],
                              [dict(upper=a,lower=b) for a,b in edges])
        self.assertEqual(out['a'],2);self.assertEqual(out['b'],2)
        self.assertTrue(all(out[a]<out[b] for a,b in edges))

    def test_cycle_or_fixed_or_new_tier_is_transactionally_rejected(self):
        for rows,rels,edges,fixed,reason in [
            ({'a':0,'b':1},[relation('a','b')],[('a','b')],(), 'correspondence_conflicts_with_conduction'),
            ({'a':0,'b':1,'c':2},[relation('a','b')],[],('a',),'fixed_or_cyclic_member'),
            ({'a':0,'b':1,'c':1},[relation('a','b')],[('a','c')],(),'requires_additional_active_tiers')]:
            original=deepcopy(rows)
            out,report=coordinate(rows,rows,rels,[dict(upper=a,lower=b) for a,b in edges],fixed=fixed)
            self.assertEqual(out,original);self.assertEqual(rows,original)
            self.assertEqual(report['stop_reason'],reason)

    def test_deadline_and_no_correspondence_do_not_rearrange(self):
        rows=dict(a=0,b=1)
        self.assertEqual(coordinate(rows,rows,[relation('a','b')],[],deadline=perf_counter()-1)[0],rows)
        self.assertEqual(coordinate(rows,rows,[],[])[0],rows)

    def test_rename_and_order_invariance(self):
        rows=dict(a=0,b=1,c=2);rels=[relation('a','b'),relation('b','c')]
        expected,_=coordinate(rows,rows,rels,[])
        names={'a':'z','b':'x','c':'y'}
        moved={names[n]:r+5 for n,r in reversed(list(rows.items()))}
        actual,_=coordinate(moved,moved,[relation(names[r['a']],names[r['b']]) for r in reversed(rels)],[])
        self.assertEqual({n:actual[names[n]]-5 for n in rows},expected)

    def test_real_planner_keeps_models_netlist_and_electrical_levels(self):
        dev=dict(ref=mos('bias','0','bias'),o1=mos('out1','0','bias'),
                 o2=mos('out2','0','bias'),u1=mos('vdd','out1','ctrl'),
                 u2=mos('vdd','mid','ctrl2'),mid=mos('mid','out2','ctrl3'))
        rows=dict(ref=0,o1=1,o2=2,u1=0,u2=0,mid=1)
        before=deepcopy(dev);levels=compute_levels(dev)
        with patch.dict(os.environ,{FLAG:'off'}):old,record=run_plan(dev,rows)
        with patch.dict(os.environ,{FLAG:'coordinate'}), patch(
                'netlist2schematic.routing.orthogonal_router.route_scene',side_effect=AssertionError('A*')):
            new,report=run_plan(dev,rows)
        self.assertNotIn('display_domains',record)
        self.assertEqual(new,old)
        self.assertEqual(report['display_domains']['stop_reason'],'already_coordinated')
        self.assertEqual(dev,before);self.assertEqual(compute_levels(dev),levels)
        self.assertEqual(report['electrical_edges_added'],[])
        self.assertTrue(all(new[e['upper']]<new[e['lower']] for e in report['strict_orders']))

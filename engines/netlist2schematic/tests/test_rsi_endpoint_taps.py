"""Capacitive taps may expose a unique display path, never erase real ports."""
from copy import deepcopy
import contextlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tests.test_passive_placement import mos,resistor,source
from tests.test_rsi_partial_modules import planned
from netlist2schematic.layout.structured_placement import create_candidates

FLAG='NETLIST2SCHEMATIC_RSI_INLINE'


def circuit():
    return dict(upper=mos('out','g1','mid'),lower=mos('below','g2'),
        join=resistor('mid','below','L'),shunt=resistor('mid','0','C'),
        feedback=resistor('below','g1','C'))


def plan(devices,on):
    with patch.dict(os.environ,{FLAG:'capacitive-taps' if on else 'off'}):
        return planned(devices,'known-modules')


def new_bridges(value):
    return [g['conduction'] for g in value['groups'] if g.get('conduction',{}).get('capacitive_taps')]


class EndpointTapTests(unittest.TestCase):
    def test_real_host_ports_are_preserved_and_only_display_role_changes(self):
        devices=circuit();before=deepcopy(devices)
        old=plan(devices,False);new=plan(devices,True)
        self.assertEqual(new_bridges(old),[])
        bridges=new_bridges(new);self.assertEqual(len(bridges),1)
        self.assertEqual(bridges[0]['conduction_ports'],{'mid':['upper','S'],'below':['lower','D']})
        self.assertEqual(bridges[0]['members'],['join'])
        self.assertEqual(new['guest_ids'],old['guest_ids'])
        self.assertEqual(new['electrical_node_merges'],[])
        for a,b in zip(new['groups'],old['groups']):
            for field in ('anchors','boundary_ports','electrical_edges'):self.assertEqual(a[field],b[field])
        self.assertEqual(devices,before)

    def test_ambiguous_noncapacitive_taps_and_parallel_paths_do_not_gain_order(self):
        for extra in (dict(branch=resistor('mid','other')),
                      dict(branch=mos('mid','other')),
                      dict(branch=resistor('mid','below','L'))):
            self.assertEqual(new_bridges(plan({**circuit(),**extra},True)),[])
        devices=circuit();devices['join']=resistor('mid','internal')
        devices['join2']=resistor('internal','below','L')
        devices['tap']=resistor('internal','0','C')
        self.assertEqual(new_bridges(plan(devices,True)),[])

    def test_rename_reorder_and_polarity_dual_preserve_relation(self):
        original=circuit();names={n:'renamed_'+str(i) for i,n in enumerate(original)}
        renamed={names[n]:{k:('wire_'+v if k in ('d','g','s','a','b') and v!='0' else v)
            for k,v in device.items()} for n,device in reversed(list(original.items()))}
        a=new_bridges(plan(original,True))[0];b=new_bridges(plan(renamed,True))[0]
        self.assertEqual({names[n] for n in a['members']},set(b['members']))
        self.assertEqual({(names[n],p) for n,p in a['conduction_ports'].values()},
                         {tuple(t) for t in b['conduction_ports'].values()})
        dual=deepcopy(original)
        for device in dual.values():
            if device['type']=='NMOS':device['type']='PMOS'
        c=new_bridges(plan(dual,True))[0]
        self.assertEqual(c['start'],a['end']);self.assertEqual(c['end'],a['start'])

    def test_cycles_are_rejected_and_bjt_uses_collector_emitter_ports(self):
        devices=circuit();devices['lower']['s']='out'
        value=plan(devices,True)
        self.assertEqual(new_bridges(value),[])
        self.assertTrue(any(r['reason']=='bridge_would_create_conduction_cycle' for r in value['rl_skipped']))
        devices=circuit()
        for name in ('upper','lower'):
            d=devices[name]
            devices[name]=dict(cls='BJT',type='NPN',c=d['d'],b=d['g'],e=d['s'],model='NPN')
        self.assertEqual(new_bridges(plan(devices,True))[0]['conduction_ports'],
            {'mid':['upper','E'],'below':['lower','C']})

    def test_existing_capacitor_and_source_order_precedes_optional_tap_evidence(self):
        for kind in ('C','ISRC','VSRC'):
            for bipolar in (False,True):
                with self.subTest(kind=kind,bipolar=bipolar):
                    devices=circuit();devices['lower']['s']='return'
                    devices['feedback']=(resistor('return','out','C') if kind=='C'
                                         else source(kind,'return','out'))
                    if bipolar:
                        for name in ('upper','lower'):
                            d=devices[name]
                            devices[name]=dict(cls='BJT',type='NPN',c=d['d'],b=d['g'],e=d['s'],model='NPN')
                    before=deepcopy(devices);old=plan(devices,False);new=plan(devices,True)
                    expected='capacitive_inline' if kind=='C' else 'source_inline'
                    roles={tuple(g['members']):g['role'] for g in old['groups']}
                    self.assertEqual(roles[('feedback',)],expected)
                    self.assertEqual(roles,{tuple(g['members']):g['role'] for g in new['groups']})
                    self.assertEqual(new_bridges(new),[])
                    self.assertTrue(any(r.get('capacitive_taps') and 'cycle' in r['reason']
                                        for r in new['rl_skipped']))
                    self.assertEqual(devices,before)
                    self.assertEqual(old['groups'],new['groups'])

    def test_public_candidate_orders_hosts_without_losing_taps_or_calling_astar(self):
        source='''Mu out g1 mid 0 NMOS
Ml below g2 0 0 NMOS
Lx mid below 1n
Cs mid 0 1p
Cf below g1 1p
.end
'''
        with tempfile.TemporaryDirectory() as temporary:
            path=Path(temporary)/'input.cir';path.write_text(source,encoding='utf-8')
            with patch.dict(os.environ,{FLAG:'capacitive-taps','NETLIST2SCHEMATIC_RSI_PARTIAL':'known-modules',
                    'NETLIST2SCHEMATIC_RSI_BRIDGE':'two-ended','NETLIST2SCHEMATIC_RSI_POWER':'directional'}),contextlib.redirect_stdout(io.StringIO()),patch(
                    'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('A* during layout')):
                row=list(create_candidates(path,iterations=0,seed=17,passive_skeleton='auto',candidate_ids=[2]))[0]
        pl,comps,nets,index,metadata=row
        self.assertIsNotNone(pl,metadata)
        self.assertLess(pl.cell_of[index['Mu']][0],pl.cell_of[index['Ml']][0])
        self.assertEqual(set(nets['mid']),{('Mu','S'),('Lx','1'),('Cs','1')})
        self.assertEqual(set(nets['below']),{('Ml','D'),('Lx','2'),('Cf','1')})
        self.assertEqual(len(set(pl.cell_of)),len(comps))


if __name__=='__main__':unittest.main()

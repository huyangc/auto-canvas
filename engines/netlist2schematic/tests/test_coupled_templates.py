"""GT-free core matching, whole-module geometry, and transactional fallback."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

from tests.test_passive_placement import base_placement, mos, resistor, source
from tests.test_series_alignment import PAR
from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
from netlist2schematic.plugins.passive_skeleton import placement
from netlist2schematic.plugins.passive_skeleton.coupled_templates import FLAG, identify, prepare
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import final_route, validate_final_routes


def fixture(*, kind='NMOS', mirror=False, remote=True, parallel=False, rename=False):
    device=mos('out','control')
    if kind=='PMOS':device.update(type='PMOS',s='vdd',bulk='vdd')
    if kind in ('NPN','PNP'):
        device=dict(cls='BJT',type=kind,c='out',b='control',e='vdd' if kind=='PNP' else '0',model=kind)
    devices={'host':device,'r':resistor('control','mid'),'c':resistor('mid','out','C')}
    if parallel:devices['l']=resistor('control','mid','L')
    if remote:devices['remote']=mos('control','bias')
    mapping={n:'part'+str(k) for k,n in enumerate(devices)} if rename else {n:n for n in devices}
    if rename:
        def net(v):return v if v in ('0','vdd') else 'signal_'+v
        devices={mapping[n]:{k:net(v) if k in ('a','b','c','d','e','g','s','p','n') else v for k,v in d.items()}
                 for n,d in reversed(list(devices.items()))}
    active={n:d for n,d in devices.items() if d['cls'] in ('MOS','BJT')}
    cells={mapping['host']:(1,3)}
    if remote:cells[mapping['remote']]=(1,0)
    core,*_=base_placement(active,cells,{mapping['host']:int(mirror)})
    doc=to_document(devices);cs,ns=doc['components'],doc['nets'];ix={c['id']:i for i,c in enumerate(cs)}
    plan=compile_plan(PAR,devices,cs,ns,[])
    return core,cs,ns,ix,plan,mapping


class CoupledTemplateTests(unittest.TestCase):
    def test_remote_channel_does_not_hide_unique_local_control_return(self):
        core,cs,ns,ix,plan,names=fixture()
        before=deepcopy(plan);new=prepare(plan,cs,ix)
        self.assertEqual(plan,before)
        g=new['groups'][0];self.assertEqual(g['coupling']['owner'],'host')
        self.assertEqual(g['coupling']['all_hosts'],g['anchors'])
        self.assertIn(['remote','D'],g['anchors']['control'])
        self.assertEqual(g['boundary_ports'],before['groups'][0]['boundary_ports'])

    def test_shared_owner_ambiguity_and_inline_tail_are_unchanged(self):
        _,cs,_,ix,plan,_=fixture()
        g=deepcopy(plan['groups'][0]);g['anchors']['out'].append(['remote','G'])
        self.assertEqual(identify(g,cs,ix)['status'],'ambiguous')
        for role in ('conduction_inline','capacitive_inline','source_inline','rail_attachment','port_extension'):
            g['role']=role
            self.assertEqual(identify(g,cs,ix)['status'],'not_applicable')

    def test_control_tied_to_own_channel_does_not_get_false_local_template(self):
        _,cs,_,ix,plan,_=fixture()
        g=deepcopy(plan['groups'][0]);g['anchors']['control'].append(['host','S'])
        self.assertEqual(identify(g,cs,ix)['status'],'not_applicable')

    def test_polars_bjt_mirrors_and_nested_module_keep_core_and_route(self):
        for kind,mirror,parallel in [('NMOS',False,False),('NMOS',True,True),('PMOS',False,False),('NPN',False,False),('PNP',True,False)]:
            with self.subTest(kind=kind,mirror=mirror),patch.dict(os.environ,{FLAG:'local-return'}):
                core,cs,ns,ix,plan,names=fixture(kind=kind,mirror=mirror,parallel=parallel,remote=False)
                before=deepcopy(core.__dict__)
                with patch('netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A* in packing')):
                    pl,report=placement.pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),refine_terminal_placements=False)
                self.assertIsNotNone(pl,report)
                self.assertEqual(report['coupled_templates']['selected'],'local-return')
                for name in ('host',):
                    self.assertEqual(pl.pos_of(ix[name]),core.pos_of(0))
                    self.assertEqual(pl.orient[ix[name]],core.orient[0])
                self.assertEqual(core.cell_of,before['cell_of']);self.assertEqual(core.column_x,before['column_x'])
                self.assertEqual(check_guides(PAR,pl,ns,ix,RoutingOptions()),[])
                routes,_,valid=final_route(PAR,ns,pl,ix)
                self.assertTrue(valid['valid'])
                self.assertTrue(validate_final_routes(PAR,ns,pl,ix,routes)[2]['valid'])

    def test_rename_reorder_translation_keeps_relative_placement(self):
        seen=[]
        for renamed in (False,True):
            with patch.dict(os.environ,{FLAG:'local-return'}):
                core,cs,ns,ix,plan,names=fixture(rename=renamed,remote=False)
                core.column_x=[x+80 for x in core.column_x];core.row_y=[y-120 for y in core.row_y]
                pl,report=placement.pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),refine_terminal_placements=False)
                self.assertIsNotNone(pl,report)
                host=pl.pos_of(ix[names['host']])
                seen.append([(tuple(pl.pos_of(ix[names[n]])[k]-host[k] for k in (0,1)),pl.orient[ix[names[n]]]) for n in ('r','c')])
        self.assertEqual(*seen)

    def test_finishing_preserves_coupled_owner_and_relative_shape(self):
        from netlist2schematic.plugins.passive_skeleton.normal_choice import refine_modules
        with patch.dict(os.environ,{FLAG:'local-return'}):
            core,cs,ns,ix,plan,_=fixture(remote=True)
            pl,report=placement.pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),refine_terminal_placements=False)
            self.assertIsNotNone(pl,report)
            self.assertEqual(report['coupled_templates']['selected'],'local-return')
            refined,details=refine_modules(PAR,pl,cs,ns,ix,plan,RoutingOptions())
            saved=refined.passive_module_guides[plan['groups'][0]['id']]['spacing']['coupling']
            self.assertEqual(saved['owner'],'host')
            self.assertIn(saved['variant'],saved['variants'])
            self.assertEqual(check_guides(PAR,refined,ns,ix,RoutingOptions()),[])
            for i,c in enumerate(cs):
                if c['symbol']=='nmos':self.assertEqual((refined.pos_of(i),refined.orient[i]),(pl.pos_of(i),pl.orient[i]))

    def test_failed_coupled_attempt_returns_to_original_plan_with_shared_quota(self):
        core,cs,ns,ix,plan,_=fixture(remote=False)
        original=placement._pack_once;calls=[]
        def once(par,frame,comps,nets,index,attempt,*args,**kwargs):
            calls.append((deepcopy(attempt),kwargs['seconds'],kwargs['max_trials']))
            if 'coupled_templates' in attempt:
                return None,placement.PackingReport(applied=False,trials=3,elapsed_seconds=0,stop_reason='no_legal_slot')
            return original(par,frame,comps,nets,index,attempt,*args,**kwargs)
        with patch.dict(os.environ,{FLAG:'local-return'}),patch.object(placement,'_pack_once',side_effect=once):
            pl,report=placement.pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),seconds=2,max_trials=64,refine_terminal_placements=False)
        self.assertIsNotNone(pl,report)
        self.assertEqual(report['coupled_templates']['selected'],'legacy')
        self.assertNotIn('coupled_templates',calls[1][0])
        self.assertEqual(calls[1][0]['groups'][0]['anchors'],plan['groups'][0]['anchors'])
        self.assertLessEqual(report['trials'],64)
        self.assertLessEqual(calls[0][1],1)
        self.assertLessEqual(calls[1][2],61)

    def test_off_and_unmatched_keep_same_positions_and_random_stream(self):
        from tests.test_passive_skeleton import banks
        _,core,cs,ns,ix,plan=banks();before=core.rng.getstate();positions=[]
        for mode in ('off','local-return'):
            with patch.dict(os.environ,{FLAG:mode}):
                pl,report=placement.pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),refine_terminal_placements=False)
                self.assertIsNotNone(pl,report)
                positions.append([(pl.pos_of(i),pl.orient[i]) for i in range(len(cs))])
        self.assertEqual(*positions);self.assertEqual(before,core.rng.getstate())

    def test_zero_budget_cannot_commit_a_template(self):
        core,cs,ns,ix,plan,_=fixture()
        with patch.dict(os.environ,{FLAG:'local-return'}):
            pl,report=placement.pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),seconds=0)
        self.assertIsNone(pl);self.assertFalse(report['applied'])
        self.assertEqual(report['trials'],0)

    def test_single_return_keeps_existing_choices(self):
        _,cs,_,ix,plan,_=fixture()
        g=deepcopy(plan['groups'][0]);g['members']=['r']
        self.assertEqual(identify(g,cs,ix)['reason'],'preserve_single_part_local_choices')

    def test_corridor_reservation_preserves_grid_identity_and_fixed_devices(self):
        from netlist2schematic.plugins.passive_skeleton.coupled_templates import reserve_space
        devices=dict(host=mos('out','control'),upper=mos('hi','ga'),left=mos('u','gb'),
                     r=resistor('control','mid'),c=resistor('mid','out','C'))
        active={n:d for n,d in devices.items() if d['cls']=='MOS'}
        core,*_=base_placement(active,dict(host=(1,2),upper=(0,2),left=(1,1)))
        core.column_x=[80+i*100 for i in range(8)];core.row_y=[60+i*100 for i in range(3)]
        doc=to_document(devices);cs,ns=doc['components'],doc['nets'];ix={c['id']:i for i,c in enumerate(cs)}
        plan=prepare(compile_plan(PAR,devices,cs,ns,[]),cs,ix);frame=placement.make_frame(PAR,core,cs,ix,RoutingOptions())
        before=deepcopy(frame);actions=[]
        self.assertTrue(reserve_space(PAR,frame,cs,ns,ix,plan['groups'],RoutingOptions(),set(),actions))
        self.assertTrue(actions)
        self.assertEqual(frame.cell_of,before.cell_of);self.assertEqual(frame.orient,before.orient)
        self.assertLessEqual(len(actions),3)
        frozen=deepcopy(before);old=(list(frozen.column_x),list(frozen.row_y))
        self.assertFalse(reserve_space(PAR,frozen,cs,ns,ix,plan['groups'],RoutingOptions(),{ix['host']},[]))
        self.assertEqual((frozen.column_x,frozen.row_y),old)


if __name__=='__main__':unittest.main()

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

    def test_blocked_vertical_slot_retains_original_axis_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.placement import pack
        devices=dict(A=mos('out','in'),B=mos('sink','feed'),C=mos('aux','ctrl'),
                     L=resistor('out','feed','L'))
        cells=dict(A=(0,2),B=(1,2),C=(0,1));directions=dict(A=1,B=0,C=0)
        captured=[]
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);captured.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,plan=incumbent(devices,cells,orientations=directions)
        report=captured[-1];attempts=report['module_spacing']['attempts']
        self.assertEqual(attempts[0]['stop_reason'],'packed')
        self.assertEqual(attempts[0]['bridge_axis_phase'],'incumbent')
        self.assertEqual(attempts[-1]['stop_reason'],'no_legal_slot')
        self.assertTrue(report['bridge_axis_search']['retained_incumbent'])
        self.assertEqual(report['trials'],sum(a['trials'] for a in attempts))
        self.assertLessEqual(attempts[-1]['allocated_trials'],128-attempts[0]['trials'])
        self.assertLessEqual(report['trials'],128)
        self.assertLessEqual(attempts[-1]['allocated_seconds'],attempts[0]['allocated_seconds'])
        with patch.dict('os.environ',{FLAG:'off'}):
            old,*_=incumbent(devices,cells,orientations=directions)
        self.assertEqual(frame.cell_of,old.cell_of)
        self.assertEqual(frame.row_y,old.row_y)
        self.assertEqual(frame.column_x,old.column_x)
        self.assertEqual([frame.pos_of(i) for i in range(len(comps))],
                         [old.pos_of(i) for i in range(len(comps))])
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

        captured.clear()
        def limited(*args,**kwargs):
            kwargs['max_trials']=attempts[0]['trials']
            result=pack(*args,**kwargs);captured.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'tests.test_terminal_slots.pack',side_effect=limited):
            limited_frame,*_=incumbent(devices,cells,orientations=directions)
        self.assertEqual(len(captured[-1]['module_spacing']['attempts']),1)
        self.assertEqual(captured[-1]['stop_reason'],'packed')
        self.assertEqual(limited_frame.cell_of,old.cell_of)

    def test_retained_horizontal_guide_keeps_ordinary_corridor_refinement(self):
        from netlist2schematic.plugins.passive_skeleton.normal_choice import _proposals
        from time import perf_counter
        devices=dict(A=mos('out','in'),B=mos('sink','feed'),C=mos('aux','ctrl'),
                     L=resistor('out','feed','L'))
        cells=dict(A=(0,2),B=(1,2),C=(0,1));directions=dict(A=1,B=0,C=0)
        with patch.dict('os.environ',{FLAG:'bounded-span'}):
            frame,comps,nets,index,plan=incumbent(devices,cells,orientations=directions)
        group=plan['groups'][0]
        def poses():
            return [tuple((p.pos_of(i),p.orient[i]) for i in range(len(comps)))
                for p in _proposals(PAR,frame,comps,nets,index,group,OPTIONS,None,None,perf_counter()+5)]
        with patch.dict('os.environ',{FLAG:'off'}):expected=poses()
        self.assertTrue(expected)
        with patch.dict('os.environ',{FLAG:'bounded-span'}), patch(
                'netlist2schematic.plugins.passive_skeleton.bridge_reservation.direction',
                side_effect=AssertionError('Finishing must not repeat the axis probe')):
            self.assertEqual(poses(),expected)
            # Old saved guides must retain the same direction without needing
            # a newly added field or a fresh packing pass.
            frame.passive_module_guides[group['id']].pop('direction')
            self.assertEqual(poses(),expected)

    def test_pose_alternatives_use_hosts_without_rebuilding_the_reserved_axis(self):
        from time import perf_counter
        from netlist2schematic.plugins.passive_skeleton.module_alternatives import alternatives
        from netlist2schematic.plugins.passive_skeleton.terminal_slots import _channels
        from netlist2schematic.routing.routing_rules import build_scene
        devices,cells=self.fixture()
        frame,comps,nets,index,plan=incumbent(devices,cells)
        scene=build_scene(PAR,nets,frame,index,options=OPTIONS)
        channels=_channels(scene,frame.layout_guest_ids)
        with patch('netlist2schematic.plugins.passive_skeleton.bridge_reservation.direction',
                   side_effect=AssertionError('A discarded vector cannot reserve an axis')):
            list(alternatives(PAR,frame,comps,nets,index,plan['groups'][0],OPTIONS,
                              scene,channels,perf_counter()+5))

    def test_timeout_in_optional_reservation_preserves_legal_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.placement import reserve, pack
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        from netlist2schematic.routing.routing_rules import check_deadline
        devices,cells=self.fixture();reports=[];counts=[]
        def limited_reservation(par,frame,comps,index,plan,options,fixed,**kwargs):
            if kwargs.get('deadline') is None:
                return reserve(par,frame,comps,index,plan,options,fixed,**kwargs)
            # The optional probe sees the first bridge; reservation must also
            # bound the later multi-host bridge, not sort all of its pairs.
            large=deepcopy(plan);later=deepcopy(large['groups'][0]);later['id']='later_bridge'
            for net in later['ends']:later['anchors'][net]*=40
            large['groups'].append(later)
            def expire(deadline,context):
                if context=='bridge_host_pairs':
                    self.assertIsNotNone(deadline)
                    counts.append(context)
                    if len(counts)==8:
                        raise RoutingFailure('reservation deadline',dict(reason='quality_time_budget'))
                return check_deadline(deadline,context)
            with patch('netlist2schematic.routing.routing_rules.check_deadline',side_effect=expire):
                return reserve(par,frame,comps,index,large,options,fixed,**kwargs)
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);reports.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement.reserve',side_effect=limited_reservation),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertEqual(len(counts),8)
        self.assertTrue(reports[-1]['bridge_axis_search']['retained_incumbent'])
        self.assertEqual(reports[-1]['bridge_axis_search']['last_stop_reason'],'local_budget')
        attempt=reports[-1]['module_spacing']['attempts'][-1]
        self.assertTrue(attempt['bridge_axes'])
        self.assertEqual(attempt['reservation_timeout']['diagnostics']['reason'],'quality_time_budget')
        self.assertLessEqual(reports[-1]['trials'],128)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_optional_scene_timeout_preserves_incumbent_before_yielding_a_trial(self):
        from netlist2schematic.plugins.passive_skeleton.placement import slot_trials, pack
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        devices,cells=self.fixture();reports=[];deadlines=[]
        def slots(*args,**kwargs):
            if kwargs.get('deadline') is None:
                yield from slot_trials(*args,**kwargs);return
            def expired(*a,**kw):
                deadlines.append(kw.get('deadline'))
                self.assertEqual(kw.get('deadline'),kwargs['deadline'])
                raise RoutingFailure('scene expired',dict(reason='quality_time_budget'))
            with patch('netlist2schematic.routing.routing_rules.build_scene',side_effect=expired):
                yield from slot_trials(*args,**kwargs)
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);reports.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement.slot_trials',side_effect=slots),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertTrue(deadlines)
        self.assertTrue(reports[-1]['bridge_axis_search']['retained_incumbent'])
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_standard_reservation_failure_cannot_hide_a_deferred_compact_checkpoint(self):
        from netlist2schematic.plugins.passive_skeleton.placement import pack, reserve
        from netlist2schematic.plugins.passive_skeleton.packing_search import resume_failed
        devices=dict(A=mos('out','in'),B=mos('sink','feed'),
                     R=resistor('out','middle'),C=resistor('middle','feed','C'))
        cells=dict(A=(0,1),B=(0,3));reports=[];arguments=[]
        def reject_standard(*args,**kwargs):
            if args[4]['spacing_policy']=='standard':return None,[]
            return reserve(*args,**kwargs)
        def observed(*args,**kwargs):
            arguments.append(args)
            result=pack(*args,**kwargs);reports.append(result[1]);return result
        for mode in ('off','bounded-span'):
            with patch.dict('os.environ',{FLAG:mode}),patch(
                    'netlist2schematic.plugins.passive_skeleton.placement.reserve',side_effect=reject_standard),patch(
                    'netlist2schematic.plugins.passive_skeleton.placement.slot_trials',return_value=iter(())),patch(
                    'tests.test_terminal_slots.pack',side_effect=observed),self.assertRaises(AssertionError):
                incumbent(devices,cells)
            report=reports[-1]
            self.assertEqual([a['stop_reason'] for a in report['module_spacing']['attempts']],
                             ['no_legal_slot','no_safe_reservation'])
            if mode=='off':
                self.assertEqual(report['stop_reason'],'no_safe_reservation')
                self.assertIsNone(report.checkpoint)
            else:
                self.assertEqual(report['stop_reason'],'no_legal_slot')
                self.assertIsNotNone(report.checkpoint)
                self.assertEqual(report['plan']['spacing_policy'],'compact')
                self.assertTrue(report['bridge_axis_search']['deferred_for_checkpoint'])
        self.assertTrue(reports[-1]['bridge_axis_search']['retained_checkpoint'])
        with patch.dict('os.environ',{FLAG:'bounded-span'}):
            frame,resumed=resume_failed(*arguments[-1],previous=reports[-1],seconds=1,max_trials=128)
        self.assertIsNotNone(frame,resumed)
        self.assertTrue(resumed['insertion_search']['checkpoint_resumed'])
        self.assertTrue(final_route(PAR,arguments[-1][3],frame,arguments[-1][4])[2]['valid'])

    def test_speculative_axis_cannot_starve_a_longer_successful_incumbent_search(self):
        from netlist2schematic.plugins.passive_skeleton.placement import pack
        devices=dict(A=mos('out','in'),B=mos('sink','feed'),C=mos('aux','ctrl'),
                     L1=resistor('out','sink','L'),C1=resistor('out','aux','C'),
                     L2=resistor('out','ctrl','L'))
        cells=dict(A=(0,1),B=(0,2),C=(2,3))
        captured=[]
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);captured.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'off'}),patch('tests.test_terminal_slots.pack',side_effect=observed):
            old,*_=incumbent(devices,cells)
        previous=captured[-1]['trials']
        self.assertGreater(previous,64)
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch('tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        report=captured[-1];attempts=report['module_spacing']['attempts']
        self.assertEqual(attempts[0]['trials'],previous)
        self.assertLessEqual(report['trials'],128)
        self.assertEqual(report['trials'],sum(a['trials'] for a in attempts))
        self.assertEqual(report['bridge_axis_search']['selected'],'incumbent')
        self.assertEqual([frame.pos_of(i) for i in range(len(comps))],
                         [old.pos_of(i) for i in range(len(comps))])
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_failed_reservation_keeps_axis_evidence_and_the_legal_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.placement import pack, _expand_between
        devices,cells=self.fixture();captured=[]
        def reject_vertical(pl,index,a,b,axis,*args,**kwargs):
            return False if axis==1 else _expand_between(pl,index,a,b,axis,*args,**kwargs)
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);captured.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement._expand_between',side_effect=reject_vertical),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        report=captured[-1]
        self.assertEqual(report['bridge_axis_search']['last_stop_reason'],'no_safe_reservation')
        self.assertTrue(report['bridge_axis_search']['retained_incumbent'])
        self.assertEqual(report['module_spacing']['attempts'][-1]['bridge_axes'][0]['direction'][0],0)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_expired_optional_search_cannot_discard_checked_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.placement import pack, _pack_once
        devices,cells=self.fixture();captured=[];calls=[]
        def expire_optional(*args,**kwargs):
            calls.append(kwargs['max_trials'])
            if len(calls)>1:kwargs['seconds']=0
            return _pack_once(*args,**kwargs)
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);captured.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement._pack_once',side_effect=expire_optional),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        report=captured[-1]
        self.assertTrue(report['bridge_axis_search']['retained_incumbent'])
        self.assertEqual(report['bridge_axis_search']['last_stop_reason'],'local_budget')
        self.assertEqual(report['module_spacing']['attempts'][-1]['reservation_timeout']['reason'],
                         'quality_time_budget')
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_original_checkpoint_resumes_before_any_optional_reservation(self):
        from netlist2schematic.plugins.passive_skeleton.placement import pack, _expand_between
        from netlist2schematic.plugins.passive_skeleton.packing_search import resume_failed
        devices,cells=self.fixture();captured=[]
        def reject_vertical(pl,index,a,b,axis,*args,**kwargs):
            return False if axis==1 else _expand_between(pl,index,a,b,axis,*args,**kwargs)
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);captured.append((args,result[1]));return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement.slot_trials',return_value=iter(())),patch(
                'netlist2schematic.plugins.passive_skeleton.placement._expand_between',side_effect=reject_vertical),patch(
                'tests.test_terminal_slots.pack',side_effect=observed),self.assertRaises(AssertionError):
            incumbent(devices,cells)
        args,report=captured[-1]
        self.assertEqual(report['stop_reason'],'no_legal_slot')
        self.assertEqual(report['bridge_axis_search']['last_stop_reason'],'no_legal_slot')
        self.assertTrue(report['bridge_axis_search']['retained_checkpoint'])
        self.assertTrue(report['bridge_axis_search']['deferred_for_checkpoint'])
        self.assertTrue(all(a['bridge_axis_phase']=='incumbent' for a in report['module_spacing']['attempts']))
        self.assertIsNotNone(report.checkpoint)
        with patch.dict('os.environ',{FLAG:'bounded-span'}):
            frame,recovered=resume_failed(*args,previous=report,seconds=1,max_trials=128)
        self.assertIsNotNone(frame,recovered)
        self.assertTrue(recovered['insertion_search']['checkpoint_resumed'])
        self.assertTrue(final_route(PAR,args[3],frame,args[4])[2]['valid'])

    def test_axis_probe_only_runs_after_original_packing_has_finished(self):
        from netlist2schematic.plugins.passive_skeleton.placement import _pack_once
        devices,cells=self.fixture();completed=[];probes=[]
        def packing(*args,**kwargs):
            result=_pack_once(*args,**kwargs);completed.append(result);return result
        def geometry(par,pl,comps,index,group,options,**kwargs):
            if group['role']=='bridge' and not group.get('_bridge_keep_original_axis'):
                self.assertTrue(completed,'Optional probe stole the original search window')
                probes.append(group['id'])
            return _anchor_geometry(par,pl,comps,index,group,options,**kwargs)
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement._pack_once',side_effect=packing),patch(
                'netlist2schematic.plugins.passive_skeleton.placement._anchor_geometry',side_effect=geometry):
            incumbent(devices,cells)
        self.assertTrue(probes)

    def test_optional_host_pair_deadline_returns_the_legal_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.plan import host_pairs
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        devices,cells=self.fixture();probe_calls=[]
        def bounded(*args,**kwargs):
            if kwargs.get('deadline') is not None:
                probe_calls.append(kwargs['deadline'])
                raise RoutingFailure('probe timeout',dict(reason='quality_time_budget'))
            return host_pairs(*args,**kwargs)
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement.host_pairs',side_effect=bounded):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertTrue(probe_calls)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_optional_frame_timeout_returns_the_legal_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.placement import make_frame
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        devices,cells=self.fixture();bounded_calls=[]
        def bounded(*args,**kwargs):
            if kwargs.get('deadline') is not None:
                bounded_calls.append(kwargs['deadline'])
                raise RoutingFailure('frame timeout',dict(reason='quality_time_budget'))
            return make_frame(*args,**kwargs)
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement.make_frame',side_effect=bounded):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertTrue(bounded_calls)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_horizontal_standard_fallback_cannot_widen_a_valid_compact_incumbent(self):
        from netlist2schematic.plugins.passive_skeleton.placement import _pack_once, pack, PackingReport
        devices=dict(A=mos('out','in'),B=mos('sink','feed'),
                     R1=resistor('out','mid'),R2=resistor('mid','feed'))
        cells=dict(A=(0,2),B=(4,2));original=[];reports=[];optional=[]
        def attempt(*args,**kwargs):
            if not kwargs.get('_bounded_reservation'):
                result,report=_pack_once(*args,**kwargs)
                if result is not None:original.append(deepcopy(result))
                return result,report
            profile=args[5]['spacing_policy'];optional.append(profile)
            report=PackingReport(trials=1,elapsed_seconds=0,stop_reason='no_legal_slot')
            if profile=='compact':return None,report
            widened=deepcopy(original[-1]);widened.column_x=[x*2 for x in widened.column_x]
            report.update(stop_reason='packed',applied=True)
            return widened,report
        def observed(*args,**kwargs):
            result=pack(*args,**kwargs);reports.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement._pack_once',side_effect=attempt),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertEqual(optional,['compact','standard'])
        self.assertEqual(frame.column_x,original[-1].column_x)
        self.assertEqual(reports[-1]['module_spacing']['attempts'][-1]['status'],'valid_not_selected')
        self.assertEqual(reports[-1]['bridge_axis_search']['last_stop_reason'],'no_axis_change')
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_optional_template_composition_timeout_keeps_legal_incumbent(self):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        devices,cells=self.fixture();checks=[]
        def deadline(stop,context):
            if stop is not None:
                checks.append(context)
                if len(checks)==10:
                    raise RoutingFailure('composition timeout',dict(reason='quality_time_budget'))
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch(
                'netlist2schematic.plugins.passive_skeleton.module_geometry.check_deadline',side_effect=deadline):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertEqual(len(checks),10)
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_late_result_without_incumbent_remains_eligible_for_recovery(self):
        from time import perf_counter
        from netlist2schematic.plugins.passive_skeleton import placement
        from netlist2schematic.plugins.passive_skeleton.packing_search import resume_failed
        from tests.test_terminal_slots import base_placement
        from netlist2schematic.netlist.netlist_core import to_document
        from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
        devices,cells=self.fixture()
        core,*_=base_placement({n:d for n,d in devices.items() if n in cells},cells)
        doc=to_document(devices);comps,nets=doc['components'],doc['nets'];index={c['id']:i for i,c in enumerate(comps)}
        plan=compile_plan(PAR,devices,comps,nets,[]);actual=placement._pack_once;late=[False]
        def attempt(*args,**kwargs):
            if not kwargs.get('_bounded_reservation'):
                return None,placement.PackingReport(applied=False,trials=1,elapsed_seconds=0,
                    stop_reason='no_legal_slot',plan=args[5])
            result,report=actual(*args,**kwargs)
            self.assertIsNotNone(result,report);late[0]=True
            return result,report
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch.object(
                placement,'_pack_once',side_effect=attempt),patch.object(
                placement,'perf_counter',side_effect=lambda:perf_counter()+(10 if late[0] else 0)):
            result,report=placement.pack(PAR,core,comps,nets,index,plan,OPTIONS)
        self.assertIsNone(result)
        self.assertFalse(report['applied'])
        self.assertTrue(report['deadline_discarded_result'])
        sentinel=object();resumed=placement.PackingReport(applied=False,trials=0,elapsed_seconds=0,stop_reason='no_legal_slot')
        with patch.object(placement,'_pack_once',return_value=(sentinel,resumed)) as retry:
            result,_=resume_failed(PAR,core,comps,nets,index,plan,OPTIONS,report,seconds=1,max_trials=1)
        self.assertIs(result,sentinel)
        self.assertTrue(retry.called)

    def test_late_optional_final_measurement_cannot_replace_incumbent(self):
        from time import perf_counter
        from netlist2schematic.plugins.passive_skeleton import placement
        devices,cells=self.fixture();original=[];reports=[];late=[False]
        actual=placement._pack_once
        def attempt(*args,**kwargs):
            result,report=actual(*args,**kwargs)
            if kwargs.get('_bounded_reservation'):
                self.assertIsNotNone(result,report)
                late[0]=True  # The final measurement completed past its cutoff.
            elif result is not None:
                original.append(result)
            return result,report
        def observed(*args,**kwargs):
            result=placement.pack(*args,**kwargs);reports.append(result[1]);return result
        with patch.dict('os.environ',{FLAG:'bounded-span'}),patch.object(
                placement,'_pack_once',side_effect=attempt),patch.object(
                placement,'perf_counter',side_effect=lambda:perf_counter()+(10 if late[0] else 0)),patch(
                'tests.test_terminal_slots.pack',side_effect=observed):
            frame,comps,nets,index,_=incumbent(devices,cells)
        self.assertTrue(late[0])
        self.assertIs(frame,original[-1])
        self.assertEqual(reports[-1]['bridge_axis_search']['last_stop_reason'],'local_budget')
        self.assertTrue(reports[-1]['bridge_axis_search']['retained_incumbent'])
        self.assertTrue(final_route(PAR,nets,frame,index)[2]['valid'])

    def test_frame_construction_checks_deadline_inside_guest_orientation_loop(self):
        from netlist2schematic.plugins.passive_skeleton.placement import make_frame
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        devices,cells=self.fixture();calls=[]
        def exercise(par,core,comps,index,options,**kwargs):
            failure=RoutingFailure('frame timeout',dict(reason='quality_time_budget'))
            with patch('netlist2schematic.plugins.passive_skeleton.placement.check_deadline',
                       side_effect=[None]*8+[failure]) as check:
                with self.assertRaises(RoutingFailure):
                    make_frame(par,core,comps,index,options,deadline=1)
            calls.append(check.call_count)
            return make_frame(par,core,comps,index,options,**kwargs)
        with patch.dict('os.environ',{FLAG:'off'}),patch(
                'netlist2schematic.plugins.passive_skeleton.placement.make_frame',side_effect=exercise):
            incumbent(devices,cells)
        self.assertTrue(calls)
        self.assertEqual(set(calls),{9})

    def test_bounded_pair_selection_matches_old_order_and_checks_each_pair(self):
        from netlist2schematic.plugins.passive_skeleton.plan import host_pairs
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        devices,cells=self.fixture()
        frame,comps,nets,index,plan=incumbent(devices,cells);group=deepcopy(plan['groups'][0])
        for net in group['ends']:group['anchors'][net]*=30
        self.assertEqual(host_pairs(frame,comps,index,group,first_only=True),
                         host_pairs(frame,comps,index,group)[:1])
        failure=RoutingFailure('enumeration deadline',dict(reason='quality_time_budget'))
        with patch('netlist2schematic.routing.routing_rules.check_deadline',side_effect=[None]*5+[failure]) as check:
            with self.assertRaises(RoutingFailure):host_pairs(frame,comps,index,group,deadline=1,first_only=True)
        self.assertEqual(check.call_count,6)


if __name__=='__main__':
    unittest.main()

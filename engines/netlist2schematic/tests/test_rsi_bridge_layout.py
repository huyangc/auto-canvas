"""Two-ended failure insertion reuses checked poses without changing the core."""
from copy import deepcopy
import os
from time import perf_counter
import unittest
from unittest.mock import patch

from tests.test_passive_placement import base_placement, mos, resistor
from tests.test_series_alignment import PAR
from tests.test_failed_module_search import case
from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.recognition.circuit_structures import analyze_structures
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
from netlist2schematic.plugins.passive_skeleton.placement import pack
from netlist2schematic.plugins.passive_skeleton.packing_search import resume_failed
from netlist2schematic.plugins.passive_skeleton.module_alternatives import frame_preserved
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import final_route

FLAG='NETLIST2SCHEMATIC_RSI_BRIDGE'


def bridge_case(*, rename=False, shift=(0,0), mirror=False, parallel=False):
    devices=dict(core_a=mos('x','y','tail'), core_b=mos('y','x','tail'),
        host_a=mos('control','p','control'),host_b=mos('control','q','control'),
        r_a=resistor('p','bias'),r_b=resistor('bias','q'))
    if parallel:
        devices.update(r_a=resistor('p','q'),r_b=resistor('p','q','C'))
    cells=dict(core_a=(0,2),core_b=(0,1),host_a=(0,3),host_b=(0,4))
    orientations=dict(core_a=0,core_b=1,host_a=0,host_b=0)
    names={n:'renamed_'+n[::-1] if rename else n for n in devices}
    if mirror:
        cells={n:(row,5-col) for n,(row,col) in cells.items()}
        orientations={n:o^1 for n,o in orientations.items()}
    if rename:
        devices={names[n]:{k:'net_'+v[::-1] if k in ('d','g','s','a','b') else v
                          for k,v in d.items()} for n,d in devices.items()}
        devices=dict(reversed(list(devices.items())))
        cells={names[n]:c for n,c in cells.items()}
        orientations={names[n]:o for n,o in orientations.items()}
    core,*_=base_placement({n:d for n,d in devices.items() if n in cells},cells,orientations)
    core.column_x=[64+124*k+shift[0] for k in range(core.cols)]
    core.row_y=[64+shift[1]]
    doc=to_document(devices); comps,nets=doc['components'],doc['nets']
    index={c['id']:i for i,c in enumerate(comps)}
    plan=compile_plan(PAR,devices,comps,nets,analyze_structures(devices))
    return (core,comps,nets,index,plan,RoutingOptions()),names


def first_failure(args):
    with patch.dict(os.environ,{FLAG:'off'}):
        placed,report=pack(PAR,*args,seconds=3,refine_terminal_placements=False)
    return placed,report


class BridgeFailureLayoutTests(unittest.TestCase):
    def test_rejected_series_bridge_is_inserted_and_routes_without_moving_core(self):
        args,_=bridge_case(); placed,report=first_failure(args)
        self.assertIsNone(placed)
        before=deepcopy(report.checkpoint['frame'])
        # Reproduce the original failure with both independent repairs off.
        with patch.dict(os.environ,{FLAG:'off','NETLIST2SCHEMATIC_RSI_MODULE_SLOTS':'off'}):
            old,_=resume_failed(PAR,*args,report,seconds=3)
        self.assertIsNone(old)
        with patch.dict(os.environ,{FLAG:'two-ended','NETLIST2SCHEMATIC_RSI_MODULE_SLOTS':'off'}),patch(
            'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A* in placement')):
            placed,details=resume_failed(PAR,*args,report,seconds=3)
        self.assertIsNotNone(placed,details)
        self.assertTrue(frame_preserved(before,placed,before.layout_guest_ids))
        self.assertEqual(before.passive_local_offsets,report.checkpoint['frame'].passive_local_offsets)
        self.assertEqual(details['insertion_search']['bridge_pose_policy'],'two-ended-v1')
        self.assertLessEqual(details['insertion_search']['trials'],48)
        self.assertEqual(check_guides(PAR,placed,args[2],args[3],args[5]),[])
        self.assertFalse(_static_faults(PAR,placed,args[2],args[3],args[5],None)['count'])
        self.assertTrue(final_route(PAR,args[2],placed,args[3],deadline=perf_counter()+5)[2]['valid'])

    def test_access_slots_alone_can_recover_the_original_series_checkpoint(self):
        args,_=bridge_case()
        _,report=first_failure(args)
        before=deepcopy(report.checkpoint['frame'])
        with patch.dict(os.environ,{FLAG:'off','NETLIST2SCHEMATIC_RSI_MODULE_SLOTS':'access'}):
            placed,details=resume_failed(PAR,*args,report,seconds=3)
        self.assertIsNotNone(placed,details)
        self.assertTrue(frame_preserved(before,placed,before.layout_guest_ids))
        self.assertEqual(check_guides(PAR,placed,args[2],args[3],args[5]),[])
        self.assertTrue(final_route(PAR,args[2],placed,args[3],deadline=perf_counter()+5)[2]['valid'])

    def test_translated_renamed_reordered_and_mirrored_inputs_still_insert(self):
        for options in ({'shift':(220,340)},{'rename':True},{'mirror':True}):
            with self.subTest(options=options):
                args,_=bridge_case(**options);placed,report=first_failure(args)
                with patch.dict(os.environ,{FLAG:'two-ended'}):
                    if placed is None: placed,report=resume_failed(PAR,*args,report,seconds=3)
                self.assertIsNotNone(placed,report)
                self.assertEqual(check_guides(PAR,placed,args[2],args[3],args[5]),[])
                self.assertFalse(_static_faults(PAR,placed,args[2],args[3],args[5],None)['count'])

    def test_parallel_module_keeps_both_real_nodes_and_original_core(self):
        args,names=bridge_case(parallel=True);placed,report=first_failure(args)
        before=deepcopy(args[1:3])
        with patch.dict(os.environ,{FLAG:'two-ended'}):
            if placed is None: placed,report=resume_failed(PAR,*args,report,seconds=3)
        self.assertIsNotNone(placed,report)
        self.assertEqual(args[1:3],before)
        self.assertEqual(check_guides(PAR,placed,args[2],args[3],args[5]),[])
        group=args[4]['groups'][0]
        self.assertEqual(set(placed.passive_module_guides[group['id']]['internal_routes']),{'p','q'})

    def test_fixed_guest_cannot_move_and_expired_attempt_is_rolled_back(self):
        args,names=bridge_case();_,report=first_failure(args)
        fixed=deepcopy(report);fixed.checkpoint['frame'].fixed.add(args[3][names['r_a']])
        for previous,seconds in ((fixed,3),(report,0)):
            before=deepcopy(previous.checkpoint['frame'].__dict__)
            with patch.dict(os.environ,{FLAG:'two-ended'}):
                placed,_=resume_failed(PAR,*args,previous,seconds=seconds)
            self.assertIsNone(placed)
            self.assertEqual(previous.checkpoint['frame'].cell_of,before['cell_of'])
            self.assertEqual(previous.checkpoint['frame'].passive_local_offsets,before['passive_local_offsets'])

    def test_successful_normal_packing_and_single_ended_search_keep_old_behavior(self):
        args=case(); results=[]
        for flag in ('off','two-ended'):
            with patch.dict(os.environ,{FLAG:flag}):
                placed,report=pack(PAR,*args,seconds=3,refine_terminal_placements=False)
            self.assertIsNotNone(placed)
            results.append((placed.cell_of,placed.orient,placed.passive_local_offsets,placed.passive_module_guides))
        self.assertEqual(*results)

    def test_search_is_deterministic_and_keeps_original_deadline_budget(self):
        args,_=bridge_case();_,report=first_failure(args); poses=[]
        for _ in range(2):
            with patch.dict(os.environ,{FLAG:'two-ended'}):
                placed,details=resume_failed(PAR,*args,report,seconds=3,max_trials=48)
            self.assertIsNotNone(placed,details)
            poses.append((placed.orient,placed.passive_local_offsets,placed.passive_module_guides))
            self.assertLessEqual(details['insertion_search']['trials'],48)
            self.assertEqual(details['insertion_search']['allocated_seconds'],3)
        self.assertEqual(*poses)


if __name__=='__main__': unittest.main()

"""Packed positions, external guides and actual wired networks are distinct."""
from copy import deepcopy
import os
from time import perf_counter
import unittest
from unittest.mock import patch

from tests.test_passive_placement import mos, resistor
from tests.test_terminal_slots import incumbent, OPTIONS
from tests.test_series_alignment import PAR
from netlist2schematic.plugins.passive_skeleton import packing_search as search
from netlist2schematic.plugins.passive_skeleton.access_slots import bridge_slots
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import final_route

FLAG = 'NETLIST2SCHEMATIC_RSI_MODULE_SLOTS'


def bridge(reverse=False, parallel=False):
    devices = dict(A=mos('a','i'), B=mos('b','j'),
                   R=resistor('a','mid'), C=resistor('mid','b','C'))
    if parallel:
        devices['C2'] = resistor('a','b','C')
    cells = {'A':(0,1), 'B':(0,5)}
    if reverse:
        cells = {'LEFT':(0,5), 'OUT':(0,1)}
        devices = {'LEFT' if k=='A' else 'OUT' if k=='B' else k:v
                   for k,v in reversed(list(devices.items()))}
    return incumbent(devices, cells)


def solver(args, limit=48, seconds=2.):
    _, comps, nets, index, plan = args
    return search.LocalPackingSearch(PAR,comps,nets,index,plan,OPTIONS,
                                     perf_counter()+seconds,limit,dict(trials=0))


@patch.dict(os.environ, {FLAG:'access'})
class GapTests(unittest.TestCase):
    def test_two_ended_modules_keep_real_internal_wires_and_active_columns(self):
        for reverse,parallel in ((False,False),(True,False),(False,True)):
            args=bridge(reverse,parallel)
            frame,comps,nets,index,plan=args
            group=plan['groups'][0]
            parked=search.park_groups(frame,[group],index)
            old=deepcopy(parked.passive_local_offsets)
            # Simulate exhaustion of the original short approach guides.
            with patch.object(search, 'placement_trials', return_value=iter(())), patch(
                    'netlist2schematic.routing.orthogonal_router._find_path',
                    side_effect=AssertionError('No A* during placement')):
                result=solver(args).find(parked,[group],[])
            self.assertIsNotNone(result)
            self.assertEqual(old,parked.passive_local_offsets)
            self.assertEqual(frame.cell_of,result.cell_of)
            for i in set(range(len(comps)))-frame.layout_guest_ids:
                self.assertEqual((frame.pos_of(i),frame.orient[i]),(result.pos_of(i),result.orient[i]))
            guide=result.passive_module_guides[group['id']]
            self.assertTrue(guide['deferred_access'])
            self.assertTrue(guide['internal_routes']['mid'])
            self.assertEqual(check_guides(PAR,result,nets,index,OPTIONS),[])
            self.assertTrue(final_route(PAR,nets,result,index)[2]['valid'])

    def test_rejected_geometry_does_not_repeat_under_new_guide_or_mask_a_move(self):
        args=bridge()
        frame,_,_,index,plan=args
        group=plan['groups'][0]
        searcher=solver(args)
        trial=deepcopy(frame)
        gid=group['id']
        guest=index['R']
        host=index['A']
        for k in range(2):
            trial.passive_local_offsets[guest][k]+=frame.pos_of(host)[k]-frame.pos_of(guest)[k]
        self.assertFalse(searcher.check(trial,[group]))
        trial.passive_module_guides[gid]['routes']['a']=[]
        self.assertFalse(searcher.check(trial,[group]))
        self.assertEqual(searcher.details['duplicate_static_rejections'],1)
        self.assertTrue(searcher.check(frame,[group]))
        self.assertEqual(searcher.report['trials'],2)

    def test_off_fixed_exhaustion_and_expiry_do_not_change_the_incumbent(self):
        args=bridge()
        frame,comps,nets,index,plan=args
        group=plan['groups'][0]
        initial=deepcopy(frame.passive_local_offsets)
        with patch.object(search,'placement_trials', return_value=iter(())), patch.dict(os.environ,{FLAG:'off'}):
            self.assertIsNone(solver(args).find(frame,[group],[]))
        self.assertIsNone(solver(args,limit=0).find(frame,[group],[]))
        with self.assertRaises(RoutingFailure):
            next(bridge_slots(PAR,frame,comps,nets,index,group,OPTIONS,perf_counter()-1))
        frame.fixed={index['R']}
        self.assertIsNone(solver(args).find(frame,[group],[]))
        self.assertEqual(initial,frame.passive_local_offsets)

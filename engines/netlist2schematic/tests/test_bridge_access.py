"""Two-ended passive shapes retain the real ports and the entire active frame."""
from copy import deepcopy
from itertools import islice
from time import perf_counter
import unittest
from unittest.mock import patch

from tests.test_terminal_slots import incumbent, OPTIONS
from tests.test_passive_placement import mos, resistor
from tests.test_series_alignment import PAR
from netlist2schematic.plugins.passive_skeleton.bridge_access import (
    alternatives, bent_geometry, geometries, host_exits, nearest_pairs, FLAG)
from netlist2schematic.plugins.passive_skeleton.module_alternatives import frame_preserved
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.plugins.passive_skeleton.terminal_slots import _channels
from netlist2schematic.plugins.passive_skeleton.normal_choice import refine_modules
from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
from netlist2schematic.routing.routing_rules import build_scene
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import final_route


def fixture(extra=False):
    devices = dict(A=mos('left', 'ga'), B=mos('right', 'gb'),
                   R=resistor('left', 'middle'), C=resistor('middle', 'right', 'C'))
    cells = dict(A=(1, 1), B=(2, 5))
    if extra:
        devices['H'] = mos('left', 'gh')
        cells['H'] = (0, 5)
    return incumbent(devices, cells)


def choices(args, deadline=None):
    frame, comps, nets, index, plan = args
    scene = build_scene(PAR, nets, frame, index, options=OPTIONS)
    return alternatives(PAR, frame, comps, nets, index, plan['groups'][0], OPTIONS,
        scene, _channels(scene, frame.layout_guest_ids), deadline or perf_counter()+5)


class BridgeAccessTests(unittest.TestCase):
    def test_shape_builders_check_and_propagate_the_shared_deadline(self):
        from netlist2schematic.plugins.passive_skeleton.module_geometry import template
        frame,comps,nets,index,plan=fixture();group=plan['groups'][0];stop=perf_counter()+5
        seen=[]
        def bounded(*args,**kwargs):
            seen.append(kwargs.get('deadline'))
            return template(*args,**kwargs)
        with patch('netlist2schematic.plugins.passive_skeleton.bridge_access.template',side_effect=bounded):
            bent_geometry(PAR,frame,comps,index,group,(1,0),(0,1),1,OPTIONS,deadline=stop)
        self.assertEqual(seen,[stop,stop])
        with patch('netlist2schematic.plugins.passive_skeleton.bridge_access._geometry',
                   side_effect=AssertionError('Expired shape must not start')):
            with self.assertRaises(RoutingFailure):
                list(geometries(PAR,frame,comps,index,group,OPTIONS,deadline=perf_counter()-1))

    def test_host_pair_enumeration_respects_deadline_before_sorting_all_pairs(self):
        hosts=[((i,0),('device'+str(i),'D')) for i in range(500)]
        with self.assertRaises(RoutingFailure):nearest_pairs([hosts,hosts],perf_counter()-1)
        selected=nearest_pairs([hosts[:3],hosts[3:6]],perf_counter()+1)
        self.assertEqual(len(selected),4)
        self.assertEqual(selected[0],(hosts[2],hosts[3]))

    def test_elbows_cover_four_quadrants_and_preserve_internal_node(self):
        frame, comps, nets, index, plan = fixture()
        group = plan['groups'][0]
        layouts = list(geometries(PAR, frame, comps, index, group, OPTIONS))
        elbows = [g for g in layouts if g[6]['spacing']['bridge_shape']['kind'] == 'series_elbow']
        self.assertEqual(len(elbows), 8)
        self.assertEqual({(1 if g[6]['ports'][1][0]>0 else -1,
                          1 if g[6]['ports'][1][1]>0 else -1) for g in elbows},
                         {(1,1), (1,-1), (-1,1), (-1,-1)})
        for geo in elbows:
            self.assertEqual(set(geo[0]), {index['R'], index['C']})
            self.assertEqual(set(geo[6]['routes']), {'left', 'middle', 'right'})
            self.assertTrue(all(a[0]==b[0] or a[1]==b[1]
                                for ss in geo[6]['routes'].values() for a,b in ss))

    def test_full_checks_find_legal_connection_without_moving_active_devices(self):
        args = fixture()
        frame, comps, nets, index, plan = args
        original = deepcopy(frame.__dict__)
        with patch('netlist2schematic.routing.orthogonal_router._find_path', side_effect=AssertionError('No A*')):
            candidates = list(islice(choices(args), 40))
        self.assertTrue(candidates)
        legal = []
        for trial in candidates:
            self.assertTrue(frame_preserved(frame, trial, frame.layout_guest_ids))
            faults = _static_faults(PAR, trial, nets, index, OPTIONS, perf_counter()+2)
            if not faults['count'] and not faults['hard'] and not check_guides(PAR, trial, nets, index, OPTIONS):
                legal.append(trial)
        self.assertTrue(legal)
        self.assertEqual(frame.passive_local_offsets, original['passive_local_offsets'])
        self.assertTrue(final_route(PAR, nets, legal[0], index)[2]['valid'])

    def test_all_hosts_retained_and_renaming_does_not_change_geometric_contacts(self):
        frame, comps, nets, index, plan = fixture(extra=True)
        group = plan['groups'][0]
        before = host_exits(PAR, frame, index, group, OPTIONS)
        self.assertEqual(sorted(map(len, before)), [1, 2])
        renamed = deepcopy(group)
        rename = {name:'renamed_'+str(i) for i,name in enumerate(reversed(index))}
        remap = {rename[name]:i for name,i in index.items()}
        renamed['anchors'] = {net:[(rename[n],p) for n,p in terminals]
                              for net,terminals in group['anchors'].items()}
        after = host_exits(PAR, frame, remap, renamed, OPTIONS)
        self.assertEqual([[p for p,t in hosts] for hosts in before], [[p for p,t in hosts] for hosts in after])

    def test_inline_and_terminal_roles_do_not_enter_new_stream(self):
        args = fixture()
        for role in ('conduction_inline', 'terminal_bank', 'port_extension'):
            copy = deepcopy(args)
            copy[4]['groups'][0]['role'] = role
            self.assertEqual(list(choices(copy)), [])

    def test_deadline_and_zero_quota_keep_original(self):
        args = fixture()
        with self.assertRaises(RoutingFailure):
            list(choices(args, perf_counter()-1))
        frame, comps, nets, index, plan = args
        with patch.dict('os.environ', {FLAG:'interfaces'}):
            after, report = refine_modules(PAR, frame, comps, nets, index, plan, OPTIONS,
                                           seconds=0, max_trials=0)
        self.assertIs(after, frame)
        self.assertFalse(report['applied'])

    def test_fixed_guest_never_changes_and_off_never_enters_new_stream(self):
        frame, comps, nets, index, plan = fixture()
        with patch.dict('os.environ', {FLAG:'off'}), patch(
            'netlist2schematic.plugins.passive_skeleton.bridge_access.alternatives',
            side_effect=AssertionError('Off is the old algorithm')):
            refine_modules(PAR, frame, comps, nets, index, plan, OPTIONS)
        frame.fixed = {index['R']}
        with patch.dict('os.environ', {FLAG:'interfaces'}):
            after, report = refine_modules(PAR, frame, comps, nets, index, plan, OPTIONS)
        self.assertIs(after, frame)
        self.assertEqual(report['skipped'][0]['reason'], 'fixed_guest')


if __name__ == '__main__':
    unittest.main()

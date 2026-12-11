"""Port-led modules preserve real terminals, power roles and the active frame."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

from tests.test_passive_placement import base_placement, mos, resistor, source
from tests.test_series_alignment import PAR
from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
from netlist2schematic.plugins.passive_skeleton.placement import pack, make_frame, _geometry, _translated, _anchor_geometry
from netlist2schematic.plugins.passive_skeleton.port_shapes import FLAG, intent
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.routing.sa_routing import final_route, validate_final_routes


def fixture(*, output=False, mirror=False, supply='0', renamed=False, no_ac=False):
    host = 'load' if output else 'input'
    devices = dict(M=mos('load', 'input'), C=resistor(host, 'mid', 'R' if no_ac else 'C'),
                   R=resistor('mid', 'feed'), V=source('VSRC', 'feed', supply))
    if renamed:
        names = {'M': 'Z', 'C': 'Y', 'R': 'X', 'V': 'W'}
        netmap = {'input': 'a', 'load': 'b', 'mid': 'c', 'feed': 'd'}
        devices = {names[n]: {k: netmap.get(v, v) if k in ('a', 'b', 'd', 'g', 's', 'p', 'n') else v
                              for k, v in d.items()} for n, d in reversed(list(devices.items()))}
    active = {n: d for n, d in devices.items() if d['cls'] == 'MOS'}
    core, *_ = base_placement(active, {n: (1, 2) for n in active},
                             orientations={n: int(mirror) for n in active})
    doc = to_document(devices)
    comps, nets = doc['components'], doc['nets']
    index = {c['id']: i for i, c in enumerate(comps)}
    plan = compile_plan(PAR, devices, comps, nets, [])
    return core, comps, nets, index, plan


class PortShapeTests(unittest.TestCase):
    def test_port_led_chain_and_rail_part_share_the_callers_deadline(self):
        from time import perf_counter
        from netlist2schematic.plugins.passive_skeleton.module_geometry import template
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        core,cs,ns,ix,plan=fixture()
        frame=make_frame(PAR,core,cs,ix,RoutingOptions())
        group=plan['groups'][0];seen=[];stop=perf_counter()+5
        before=deepcopy(frame.passive_local_offsets)
        def limited(*args,**kwargs):
            seen.append(kwargs.get('deadline'))
            if len(seen)==2:
                raise RoutingFailure('rail template deadline',dict(reason='quality_time_budget'))
            return template(*args,**kwargs)
        with patch.dict(os.environ,{FLAG:'port-led'}),patch(
                'netlist2schematic.plugins.passive_skeleton.port_shapes.template',side_effect=limited):
            vector,*_=_anchor_geometry(PAR,frame,cs,ix,group,RoutingOptions())
            with self.assertRaises(RoutingFailure):
                _geometry(PAR,frame,cs,ix,group,vector,RoutingOptions(),deadline=stop)
        self.assertEqual(seen,[stop,stop])
        self.assertEqual(frame.passive_local_offsets,before)

    def test_real_pin_chain_turns_at_rail_and_routes_without_moving_active_frame(self):
        for output, mirror, supply in ((False, False, '0'), (False, True, '0'),
                                       (True, False, '0'), (False, False, 'vdd')):
            with self.subTest(output=output, mirror=mirror, supply=supply), patch.dict(os.environ, {FLAG: 'port-led'}):
                core, cs, ns, ix, plan = fixture(output=output, mirror=mirror, supply=supply)
                before = deepcopy(core.__dict__)
                with patch('netlist2schematic.routing.orthogonal_router._find_path', side_effect=AssertionError('No A* in placement')):
                    pl, report = pack(PAR, core, cs, ns, ix, plan, RoutingOptions(),
                                      refine_terminal_placements=False)
                self.assertIsNotNone(pl, report)
                self.assertEqual(pl.pos_of(ix['M']), core.pos_of(0))
                self.assertEqual(core.rng.getstate(), before.pop('rng').getstate())
                self.assertEqual({k: v for k, v in core.__dict__.items() if k != 'rng'}, before)
                self.assertEqual(pl.pos_of(ix['C'])[1], pl.pos_of(ix['R'])[1])
                self.assertNotEqual(pl.pos_of(ix['V'])[1], pl.pos_of(ix['R'])[1])
                self.assertEqual(pl.pin_dir(ix['V'], '-'), 'north' if supply == 'vdd' else 'south')
                self.assertEqual(check_guides(PAR, pl, ns, ix, RoutingOptions()), [])
                routes, _, valid = final_route(PAR, ns, pl, ix)
                self.assertTrue(valid['valid'])
                self.assertTrue(validate_final_routes(PAR, ns, pl, ix, routes)[2]['valid'])

    def test_rename_reorder_and_translation_preserve_relative_module_geometry(self):
        relative = []
        with patch.dict(os.environ, {FLAG: 'port-led'}):
            for renamed in (False, True):
                core, cs, ns, ix, plan = fixture(renamed=renamed)
                core.column_x = [x + 82 for x in core.column_x]
                core.row_y = [y - 134 for y in core.row_y]
                pl, report = pack(PAR, core, cs, ns, ix, plan, RoutingOptions(),
                                  refine_terminal_placements=False)
                self.assertIsNotNone(pl, report)
                host = pl.pos_of(ix['Z' if renamed else 'M'])
                relative.append(sorted((cs[i]['symbol'], tuple(pl.pos_of(i)[k] - host[k] for k in (0, 1)))
                                       for i in range(len(cs)) if cs[i]['symbol'] != 'nmos'))
            self.assertEqual(*relative)

    def test_off_keeps_straight_template_and_no_new_record(self):
        core, cs, ns, ix, plan = fixture()
        with patch.dict(os.environ, {FLAG: 'off'}):
            pl, report = pack(PAR, core, cs, ns, ix, plan, RoutingOptions(),
                              refine_terminal_placements=False)
            self.assertIsNotNone(pl, report)
            self.assertEqual(len({pl.pos_of(ix[n])[0] for n in ('C', 'R', 'V')}), 1)
            self.assertTrue(all('port_shape' not in g['spacing'] for g in pl.passive_module_guides.values()))

    def test_resistive_source_chain_keeps_original_shape_options(self):
        core, cs, ns, ix, plan = fixture(no_ac=True)
        positions=[]
        for mode in ('off','port-led'):
            with patch.dict(os.environ,{FLAG:mode}):
                frame=make_frame(PAR,core,cs,ix,RoutingOptions())
                self.assertIsNone(intent(PAR,frame,cs,ix,plan['groups'][0]))
                pl,report=pack(PAR,core,cs,ns,ix,plan,RoutingOptions(),refine_terminal_placements=False)
                self.assertIsNotNone(pl,report)
                self.assertTrue(all('port_shape' not in g['spacing'] for g in pl.passive_module_guides.values()))
                positions.append([(pl.pos_of(i),pl.orient[i]) for i in range(len(cs))])
        self.assertEqual(*positions)

    def test_normal_finishing_preserves_the_accepted_approach_and_shape(self):
        from netlist2schematic.plugins.passive_skeleton.normal_choice import refine_modules
        with patch.dict(os.environ, {FLAG: 'port-led'}):
            core, cs, ns, ix, plan = fixture()
            pl, report = pack(PAR, core, cs, ns, ix, plan, RoutingOptions())
            self.assertIsNotNone(pl, report)
            pl, _ = refine_modules(PAR, pl, cs, ns, ix, plan, RoutingOptions())
            shape = next(iter(pl.passive_module_guides.values()))['spacing']['port_shape']
            self.assertEqual(shape['evidence'], 'shared_control_approach')
            self.assertEqual(pl.pin_dir(ix['V'], '-'), 'south')
            self.assertEqual(pl.pos_of(ix['C'])[1], pl.pos_of(ix['R'])[1])

    def test_disagreeing_hosts_and_direct_rail_load_do_not_gain_an_intent(self):
        with patch.dict(os.environ, {FLAG: 'port-led'}):
            core, cs, ns, ix, plan = fixture()
            frame = make_frame(PAR, core, cs, ix, RoutingOptions())
            group = deepcopy(plan['groups'][0])
            group['anchors']['input'].append(['M', 'D'])
            self.assertIsNone(intent(PAR, frame, cs, ix, group))
            group = deepcopy(plan['groups'][0])
            group['module'] = group['module']['children'][0]
            self.assertIsNone(intent(PAR, frame, cs, ix, group))

    def test_geometry_checks_still_reject_overlap(self):
        with patch.dict(os.environ, {FLAG: 'port-led'}):
            core, cs, ns, ix, plan = fixture()
            frame = make_frame(PAR, core, cs, ix, RoutingOptions())
            group = plan['groups'][0]
            vector, *_ = _anchor_geometry(PAR, frame, cs, ix, group, RoutingOptions())
            geometry = _geometry(PAR, frame, cs, ix, group, vector, RoutingOptions())
            trial = _translated(frame, geometry, (0, 0), 2)
            old = trial.pos_of(ix['C']); host = trial.pos_of(ix['M'])
            for k in (0, 1):
                trial.passive_local_offsets[ix['C']][k] += host[k] - old[k]
            self.assertTrue(check_guides(PAR, trial, ns, ix, RoutingOptions()))


if __name__ == '__main__':
    unittest.main()

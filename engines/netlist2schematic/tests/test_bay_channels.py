"""A passive bridge may reserve routing space without dismantling the core."""
from copy import deepcopy
import unittest
from time import perf_counter
from unittest.mock import patch

from tests.test_passive_placement import base_placement, resistor
from tests.test_branch_levels import mos
from tests.test_series_alignment import PAR
from netlist2schematic.recognition.circuit_structures import analyze_structures
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
from netlist2schematic.plugins.passive_skeleton.bay_channels import (
    _open_channel, reserve_channel, refine_with_channel)
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
from netlist2schematic.routing.routing_rules import build_scene, RoutingOptions

OPTIONS = RoutingOptions()


def fixture(*, rename=False, mirror=False, shift=(0, 0), open_gap=False,
            control_tap=True, unrelated_guest=False):
    devices = dict(high_l=mos('a', 'vdd', 'b', 'PMOS'),
                   high_r=mos('b', 'vdd', 'a', 'PMOS'),
                   low_l=mos('a', 'tail', 'b'), low_r=mos('b', 'tail', 'a'),
                   bridge=resistor('a', 'b', 'L'))
    cells = dict(high_l=(0, 2), high_r=(0, 3), low_l=(1, 2), low_r=(1, 3), bridge=(2, 0))
    orientations = dict(high_l=1, high_r=0, low_l=1, low_r=0, bridge=1)
    if control_tap:
        devices['buffer'] = mos('buffer_out', 'vss', 'a')
        cells['buffer'] = (0, 0)
        orientations['buffer'] = 1
    if unrelated_guest:
        devices['extra'] = resistor('buffer_out', 'vss')
        cells['extra'] = (2, 1)
        orientations['extra'] = 0
    names = {n: 'part_' + str(100-i) if rename else n for i, n in enumerate(devices)}
    nets_map = {'a': 'signal_red', 'b': 'signal_blue', 'tail': 'sink_shared'} if rename else {}
    devices = {names[n]: {k: nets_map.get(v, v) for k, v in d.items()}
               for n, d in devices.items()}
    cells = {names[n]: (r, 5-c if mirror and n != 'bridge' else c) for n, (r, c) in cells.items()}
    orientations = {names[n]: (3 if n == 'bridge' else o ^ 1) if mirror else o
                    for n, o in orientations.items()}
    frame, comps, nets, index = base_placement(devices, cells, orientations=orientations)
    frame.column_x = [64+160*k+shift[0] for k in range(frame.cols)]
    extra = 40 if open_gap else 0
    frame.row_y = [64+shift[1], 170+extra+shift[1], 276+extra+shift[1]]
    frame.passive_local_offsets = [[0., 0.] for _ in comps]
    guest = index[names['bridge']]
    center = (464+shift[0], 108+shift[1])
    previous = frame.pos_of(guest)
    frame.passive_local_offsets[guest] = [center[k]-previous[k] for k in (0, 1)]
    frame.layout_guest_ids = {guest}
    if unrelated_guest:
        extra = index[names['extra']]
        center = (464+shift[0], 220+shift[1])
        previous = frame.pos_of(extra)
        frame.passive_local_offsets[extra] = [center[k]-previous[k] for k in (0, 1)]
        frame.layout_guest_ids.add(extra)
        frame.blocks = [[index[names['low_l']], index[names['low_r']]]]
    plan = compile_plan(PAR, devices, comps, nets, analyze_structures(devices))
    scene = build_scene(PAR, nets, frame, index, options=OPTIONS)
    frame.passive_module_guides = {}
    for group in plan['groups']:
        guest = index[group['members'][0]]
        pins = {net: p for net in group['ends'] for p in scene.pins.get(net, ())
                if p.component == guest}
        routes = {net: [p.stub] for net, p in pins.items()}
        frame.passive_module_guides[group['id']] = dict(group=group['id'], routes=deepcopy(routes),
            internal_routes=deepcopy(routes), ports=[p.escape for p in pins.values()])
    return frame, comps, nets, index, plan


def reserve(args, **kwargs):
    return reserve_channel(PAR, *args, OPTIONS, deadline=kwargs.pop('deadline', perf_counter()+1), **kwargs)


class BayChannelTests(unittest.TestCase):
    def test_free_strip_checks_other_bodies_markers_and_fixed_leads(self):
        args = fixture()
        frame, report = reserve(args)
        self.assertTrue(report['applied'])
        scene = build_scene(PAR, args[2], frame, args[3], options=OPTIONS)
        controls = [p for pins in scene.pins.values() for p in pins
                    if p.component in (args[3]['low_l'], args[3]['low_r']) and p.pin == 'G']
        body = dict(scene.body_rects)[args[3]['bridge']]
        strip = report['channel_clearance']['strip']
        x, y = (strip[0]+strip[2])/2, (strip[1]+strip[3])/2
        for obstruction in ('body', 'marker', 'fixed_lead', 'pin'):
            with self.subTest(obstruction=obstruction):
                changed = deepcopy(scene)
                if obstruction == 'body':
                    changed.body_rects.append((999, (x-2, y-2, x+2, y+2)))
                elif obstruction == 'marker':
                    changed.marker_rects.append(('supply', (x-2, y-2, x+2, y+2)))
                elif obstruction == 'fixed_lead':
                    changed.fixed_segments['foreign'] = [((x, strip[1]-20), (x, strip[3]+20))]
                else:
                    changed.all_pins['foreign'] = [(x, strip[1]+2), (x, strip[3]-2)]
                result = _open_channel(changed, body, controls, None)
                self.assertFalse(result['clear'], result)
                self.assertTrue(result['blockers'])
        scene.body_rects.append((999, (strip[2]+5, y-2, strip[2]+9, y+2)))
        self.assertTrue(_open_channel(scene, body, controls, None)['clear'])

    def test_other_geometry_inside_new_gap_rolls_back_the_entire_proposal(self):
        args = fixture()
        original = deepcopy(args[0].__dict__)
        calls = 0

        def scene_with_obstruction(*values, **kwargs):
            nonlocal calls
            calls += 1
            scene = build_scene(*values, **kwargs)
            if calls == 2:
                boxes = dict(scene.body_rects)
                top = boxes[args[3]['bridge']][3]
                bottom = boxes[args[3]['low_l']][1]
                scene.body_rects.append((999, (460, top+2, 468, bottom-2)))
            return scene

        with patch('netlist2schematic.plugins.passive_skeleton.bay_channels.build_scene',
                   side_effect=scene_with_obstruction):
            after, report = reserve(args)
        self.assertIs(after, args[0])
        self.assertEqual(report['stop_reason'], 'channel_still_obstructed')
        self.assertFalse(report['channel_clearance']['clear'])
        for field in ('cell_of', 'orient', 'row_y', 'column_x', 'passive_local_offsets',
                      'passive_module_guides', 'row_of', 'comp_at'):
            self.assertEqual(getattr(after, field), original[field])

    def test_normal_refinement_keeps_its_quota_and_latest_result(self):
        args = fixture()
        current = deepcopy(args[0])
        until = perf_counter()+.5
        with patch('netlist2schematic.plugins.passive_skeleton.normal_choice.refine_modules',
                   return_value=(current, dict(trials=64, max_trials=64))) as normal, \
             patch('netlist2schematic.plugins.passive_skeleton.bay_channels.reserve_channel') as channel:
            result, _, report = refine_with_channel(PAR, *args, OPTIONS, deadline=until)
        self.assertIs(result, current)
        channel.assert_not_called()
        self.assertNotIn('max_trials', normal.call_args.kwargs)
        self.assertEqual(normal.call_args.kwargs['deadline'], until)
        self.assertEqual(report['shared_trials'], 64)
        self.assertEqual(report['stop_reason'], 'shared_trial_budget')

    def test_channel_uses_remaining_budget_and_refined_state(self):
        args = fixture()
        current = deepcopy(args[0])
        until = perf_counter()+.5
        with patch('netlist2schematic.plugins.passive_skeleton.normal_choice.refine_modules',
                   return_value=(current, dict(trials=20, max_trials=64))) as normal, \
             patch('netlist2schematic.plugins.passive_skeleton.bay_channels.reserve_channel',
                   return_value=(current, dict(applied=False, trials=1))) as channel:
            result, _, report = refine_with_channel(PAR, *args, OPTIONS, deadline=until)
        self.assertIs(result, current)
        self.assertIs(channel.call_args.args[1], current)
        self.assertEqual(channel.call_args.kwargs['deadline'], normal.call_args.kwargs['deadline'])
        self.assertEqual(report['shared_trials'], 21)

    def test_opens_one_gap_and_preserves_all_logical_cells_orientations_and_columns(self):
        args = fixture()
        before = deepcopy(args[0].__dict__)
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* during channel reservation')):
            after, report = reserve(args)
        self.assertTrue(report['applied'], report)
        self.assertEqual(after.cell_of, args[0].cell_of)
        self.assertEqual(after.orient, args[0].orient)
        self.assertEqual(after.column_x, args[0].column_x)
        self.assertEqual(after.row_of, args[0].row_of)
        self.assertEqual(after.comp_at, args[0].comp_at)
        self.assertEqual(report['trials'], 1)
        action = report['actions'][0]
        self.assertGreaterEqual(action['gap_after'], action['required_gap'])
        self.assertLessEqual(action['delta'], 6*OPTIONS.cross_clearance)
        self.assertEqual(after.row_y, [64, 170+action['delta'], 276+action['delta']])
        self.assertEqual(args[0].cell_of, before['cell_of'])
        self.assertEqual(args[0].passive_local_offsets, before['passive_local_offsets'])
        self.assertEqual(args[0].passive_module_guides, before['passive_module_guides'])
        self.assertEqual(check_guides(PAR, after, args[2], args[3], OPTIONS), [])
        faults = _static_faults(PAR, after, args[2], args[3], OPTIONS, None)
        self.assertFalse(faults['count'] or faults['hard'])

    def test_renaming_translation_and_mirror_preserve_the_rule(self):
        for changes in (dict(rename=True), dict(mirror=True), dict(shift=(160, -70)),
                        dict(rename=True, mirror=True, shift=(32, 44))):
            with self.subTest(changes=changes):
                args = fixture(**changes)
                after, report = reserve(args)
                self.assertTrue(report['applied'], report)
                self.assertEqual(report['actions'][0]['delta'], reserve(fixture())[1]['actions'][0]['delta'])
                self.assertEqual(after.cell_of, args[0].cell_of)
                self.assertEqual(after.orient, args[0].orient)

    def test_existing_clear_channel_is_unchanged(self):
        args = fixture(open_gap=True)
        after, report = reserve(args)
        self.assertIs(after, args[0])
        self.assertFalse(report['applied'])
        self.assertEqual(report['trials'], 0)

    def test_axis_expansion_cannot_wrap_a_leaf_around_an_unrelated_guest(self):
        from netlist2schematic.plugins.passive_skeleton.placement import _guest_guards
        from netlist2schematic.plugins.passive_skeleton.bay_channels import _translate_guides
        from netlist2schematic.plugins.passive_skeleton.module_connections import rebase_after_axis_expansion
        args = fixture(unrelated_guest=True)
        before, comps, nets, index, plan = args
        original = deepcopy(before.__dict__)
        self.assertTrue(_guest_guards(PAR, before, comps, index, plan['groups']))
        # The exact bay proposal passes collision/guide checks but would let
        # an unrelated resistor enter the protected pair after its row moves.
        trial = deepcopy(before)
        trial.row_y = [64, 200, 306]
        translations = rebase_after_axis_expansion(before, trial, index, plan,
                                                   grid_step=OPTIONS.grid_step)
        _translate_guides(before, trial, index, plan, translations)
        faults = _static_faults(PAR, trial, nets, index, OPTIONS, None)
        self.assertFalse(faults['count'] or faults['hard'])
        self.assertEqual(check_guides(PAR, trial, nets, index, OPTIONS), [])
        self.assertFalse(_guest_guards(PAR, trial, comps, index, plan['groups']))
        after, report = reserve(args)
        self.assertIs(after, before)
        self.assertFalse(report['applied'])
        self.assertEqual(report['stop_reason'], 'leaf_guard')
        for field in ('cell_of', 'orient', 'row_y', 'column_x', 'passive_local_offsets',
                      'passive_module_guides', 'blocks', 'row_of', 'comp_at'):
            self.assertEqual(getattr(before, field), original[field])

    def test_channel_with_excessive_total_span_is_not_committed(self):
        args = fixture(control_tap=False)
        after, report = reserve(args)
        self.assertIs(after, args[0])
        self.assertEqual(report['stop_reason'], 'estimated_span_guard')

    def test_shared_gate_or_missing_conduction_roles_do_not_invent_a_bay(self):
        for mode in ('same_net', 'missing_hosts'):
            args = fixture()
            group = args[4]['groups'][0]
            if mode == 'same_net':
                group['ends'] = [group['ends'][0]]
            else:
                group['anchors'] = {net: [t for t in members if t[1] == 'G']
                                    for net, members in group['anchors'].items()}
            after, report = reserve(args)
            self.assertIs(after, args[0])
            self.assertFalse(report['applied'])

    def test_fixed_device_and_deadline_rollback_leave_every_state_intact(self):
        for mode in ('fixed', 'deadline', 'oracle_failure'):
            args = fixture()
            if mode == 'fixed':
                args[0].fixed = {args[3]['low_l']}
            old = deepcopy(args[0].__dict__)
            if mode == 'oracle_failure':
                with patch('netlist2schematic.plugins.preflight.placement_preflight._static_faults',
                           return_value=dict(count=1, hard={'conflict'})):
                    after, report = reserve(args)
            else:
                after, report = reserve(args, **({'deadline': perf_counter()-1} if mode == 'deadline' else {}))
            self.assertIs(after, args[0])
            self.assertFalse(report['applied'])
            for field in ('cell_of', 'orient', 'row_y', 'column_x', 'passive_local_offsets', 'passive_module_guides'):
                self.assertEqual(getattr(after, field), old[field])

    def test_candidate_must_pass_internal_connection_oracle_before_commit(self):
        from netlist2schematic.routing.sa_routing import RoutingValidationError
        args = fixture()
        with patch('netlist2schematic.plugins.passive_skeleton.module_connections.complete_routes',
                   side_effect=RoutingValidationError('invalid guide', dict(violations=[dict(kind='foreign_contact')]))):
            after, report = reserve(args)
        self.assertIs(after, args[0])
        self.assertEqual(report['stop_reason'], 'module_geometry')


if __name__ == '__main__':
    unittest.main()

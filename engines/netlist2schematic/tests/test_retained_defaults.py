"""Production promotion, explicit rollback and exhausted-budget boundaries."""
import contextlib
from copy import deepcopy
import io
import os
import time
import unittest
from unittest.mock import patch

from netlist2schematic.common.retained_strategies import DEFAULTS_FLAG, RETAINED, strategy_mode
from netlist2schematic.flow import aesthetic_flow
from netlist2schematic.plugins.passive_skeleton import pure_node_modules as pure
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import RoutingOptions
from tests.test_rsi_pure_node_modules import fixture, structured
from tests.test_aesthetic_flow import candidate, route_result
from tests.test_rsi_experiment import rsi, ROOT


class RetainedDefaultTests(unittest.TestCase):
    def setUp(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith('NETLIST2SCHEMATIC_RSI_')}
        context = patch.dict(os.environ, env, clear=True)
        context.start()
        self.addCleanup(context.stop)

    def test_default_configuration_matches_the_retained_final_run(self):
        self.assertEqual({key: strategy_mode(key) for key in RETAINED}, dict(RETAINED))
        round_five = {
            'NETLIST2SCHEMATIC_RSI_PORT_SHAPES': 'port-led',
            'NETLIST2SCHEMATIC_RSI_FORK_DOMAINS': 'port-intervals',
            'NETLIST2SCHEMATIC_RSI_DISPLAY_DOMAINS': 'coordinate',
            'NETLIST2SCHEMATIC_RSI_REGION_ORDER': 'off',
            'NETLIST2SCHEMATIC_RSI_PRESENTATION_ELIGIBILITY': 'verify',
        }
        coupled = {
            'NETLIST2SCHEMATIC_RSI_BRIDGE_ACCESS': 'off',
            'NETLIST2SCHEMATIC_RSI_BRIDGE_RESERVATION': 'bounded-span',
        }
        reliability = {'NETLIST2SCHEMATIC_RSI_SEARCH_INDEX': 'local',
                       'NETLIST2SCHEMATIC_RSI_LABEL_INDEX': 'local',
                       'NETLIST2SCHEMATIC_RSI_LABEL_PAIR': 'boundary',
                       'NETLIST2SCHEMATIC_RSI_MODULE_SLOTS': 'access',
                       'NETLIST2SCHEMATIC_RSI_SUPPLY_ROWS': 'channel',
                       'NETLIST2SCHEMATIC_RSI_TRACK_SAMPLING': 'adaptive'}
        local_axis = {'NETLIST2SCHEMATIC_RSI_LOCAL_AXIS': 'centered'}
        selection = {'NETLIST2SCHEMATIC_RSI_ROUTE_CHOICE': 'sparse',
                     'NETLIST2SCHEMATIC_RSI_BRANCH_TAP': 'shared'}
        self.assertEqual({key: strategy_mode(key) for key in selection}, selection)
        supply = {'NETLIST2SCHEMATIC_RSI_COMMON_RAILS': 'project',
                  'NETLIST2SCHEMATIC_RSI_SIGNAL_CORRIDOR': 'off',
                  'NETLIST2SCHEMATIC_RSI_PORT_SPAN': 'nearby',
                  'NETLIST2SCHEMATIC_RSI_INTERIOR_ROUTING': 'channels'}
        self.assertEqual({key: strategy_mode(key) for key in supply}, supply)
        self.assertEqual(len(set(RETAINED) - set(round_five) - set(coupled)
                             - set(reliability) - set(local_axis) - set(selection) - set(supply)), 14)
        self.assertEqual({key: strategy_mode(key) for key in local_axis}, local_axis)
        self.assertEqual({key: strategy_mode(key) for key in reliability}, reliability)
        self.assertEqual({key: strategy_mode(key) for key in round_five}, round_five)
        self.assertEqual({key: strategy_mode(key) for key in coupled}, coupled)

    def test_supply_and_signal_generation_can_be_reverted_independently(self):
        rail = 'NETLIST2SCHEMATIC_RSI_COMMON_RAILS'
        signal = 'NETLIST2SCHEMATIC_RSI_SIGNAL_CORRIDOR'
        span = 'NETLIST2SCHEMATIC_RSI_PORT_SPAN'
        trees = 'NETLIST2SCHEMATIC_RSI_INTERIOR_ROUTING'

        def modes():
            return tuple(map(strategy_mode, (rail, span, trees, signal)))

        with patch.dict(os.environ, {rail: 'off'}):
            self.assertEqual(modes(), ('off', 'nearby', 'channels', 'off'))
        with patch.dict(os.environ, {span: 'off'}):
            self.assertEqual(modes(), ('project', 'off', 'channels', 'off'))
        with patch.dict(os.environ, {trees: 'off'}):
            self.assertEqual(modes(), ('project', 'nearby', 'off', 'off'))
        with patch.dict(os.environ, {trees: 'off', span: 'off', signal: 'interior'}):
            self.assertEqual(modes(), ('project', 'off', 'off', 'interior'))
        with patch.dict(os.environ, {DEFAULTS_FLAG: 'off'}):
            self.assertEqual(modes(), ('off', 'off', 'off', 'off'))

    def test_route_choice_and_shared_taps_are_default_and_independently_reversible(self):
        from tests.test_branch_tap import FLAG as tap, fixture as tap_fixture, run
        from tests.test_route_choice import FLAG as choice, result, select_results

        def observe():
            old, new = result(2, 2000, 4), result(3, 1750, 5)
            with patch('netlist2schematic.flow.route_choice.perf_counter', return_value=0.), \
                    patch('netlist2schematic.routing.routing_rules.perf_counter', return_value=0.):
                selected, report = select_results([old, new])
            _, placement = run(tap_fixture())
            return (selected[8], report.get('route_choice', {}).get('mode'),
                    any('shared_tap' in m for m in placement['modules']))

        self.assertEqual(observe(), ('3', 'sparse', True))
        with patch.dict(os.environ, {choice: 'off'}):
            self.assertEqual(observe(), ('2', None, True))
        with patch.dict(os.environ, {tap: 'off'}):
            self.assertEqual(observe(), ('3', 'sparse', False))
        with patch.dict(os.environ, {choice: 'off', tap: 'off'}):
            self.assertEqual(observe(), ('2', None, False))

    def test_default_bridge_reserves_only_missing_gap_and_has_independent_rollback(self):
        from tests.test_bridge_reservation import BridgeReservationTests, incumbent, PAR, OPTIONS
        from netlist2schematic.plugins.passive_skeleton.placement import _anchor_geometry
        devices,cells=BridgeReservationTests().fixture();cells['B']=(1,2)
        devices['A'].update(type='PMOS',model='PMOS',s='vdd',bulk='vdd')
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* during initial reservation')):
            frame,cs,ns,ix,plan=incumbent(devices,cells)
        self.assertEqual(frame.pos_of(ix['B'])[1]-frame.pos_of(ix['A'])[1],142)
        self.assertEqual(_anchor_geometry(PAR,frame,cs,ix,plan['groups'][0],OPTIONS)[0][0],0)
        flag='NETLIST2SCHEMATIC_RSI_BRIDGE_RESERVATION'
        with patch.dict(os.environ,{flag:'off'}):
            old,cs,ns,ix,plan=incumbent(devices,cells)
            self.assertEqual(_anchor_geometry(PAR,old,cs,ix,plan['groups'][0],OPTIONS)[0][1],0)
            self.assertEqual(old.pos_of(ix['B'])[1]-old.pos_of(ix['A'])[1],126)
            self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_PORT_SHAPES'),'port-led')
            self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_BRIDGE_ACCESS'),'off')

    def test_round_five_independent_rollback_does_not_disable_other_gains(self):
        flags = ('PORT_SHAPES', 'FORK_DOMAINS', 'DISPLAY_DOMAINS', 'PRESENTATION_ELIGIBILITY')
        for suffix in flags:
            flag = 'NETLIST2SCHEMATIC_RSI_' + suffix
            with self.subTest(flag=flag), patch.dict(os.environ, {flag: 'off'}):
                self.assertEqual(strategy_mode(flag), 'off')
                self.assertTrue(all(strategy_mode(k) == v for k, v in RETAINED.items() if k != flag))

    def test_default_real_module_keeps_active_frame_and_can_restore_straight_chain(self):
        from tests.test_port_shapes import fixture, PAR, pack, RoutingOptions
        core, cs, ns, ix, plan = fixture()
        args = PAR, core, cs, ns, ix, plan, RoutingOptions()
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* during module placement')):
            placed, report = pack(*args, refine_terminal_placements=False)
        self.assertIsNotNone(placed, report)
        self.assertEqual(placed.pos_of(ix['M']), core.pos_of(0))
        self.assertEqual(placed.pos_of(ix['C'])[1], placed.pos_of(ix['R'])[1])
        self.assertNotEqual(placed.pos_of(ix['R'])[1], placed.pos_of(ix['V'])[1])
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_PORT_SHAPES': 'off'}):
            restored, report = pack(*args, refine_terminal_placements=False)
        self.assertIsNotNone(restored, report)
        self.assertEqual(len({restored.pos_of(ix[n])[0] for n in ('C', 'R', 'V')}), 1)

    def test_default_branch_plan_and_display_rows_keep_independent_opt_outs(self):
        from tests.test_fork_domains import example, sp, org
        from tests.test_corresponding_branch_rows import run_plan
        from tests.test_branch_levels import mos
        dev, (pl, cs, ns, ix, structures) = example()
        self.assertEqual(len(org.build_plan(sp.par, pl, cs, ns, ix, dev, structures)['fork_domains']), 1)
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_FORK_DOMAINS': 'off'}):
            self.assertNotIn('fork_domains', org.build_plan(sp.par, pl, cs, ns, ix, dev, structures))
        dev = dict(ref=mos('bias', '0', 'bias'), out=mos('out', '0', 'bias'))
        _, report = run_plan(dev, dict(ref=0, out=1))
        self.assertIn('display_domains', report)
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_DISPLAY_DOMAINS': 'off'}):
            _, report = run_plan(dev, dict(ref=0, out=1))
        self.assertNotIn('display_domains', report)

    def test_single_feed_display_evidence_is_default_with_independent_rollback(self):
        from tests.test_passive_network_rows import fixture, to_document
        from netlist2schematic.layout import structured_placement as sp
        from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
        devices = fixture()
        document = to_document(devices)
        args = sp.par, devices, document['components'], document['nets'], []
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('Display precedence must not search routes')):
            plan = compile_plan(*args)
        self.assertEqual(len(plan['network_display_rows']['orders']), 2)
        self.assertEqual(plan['network_display_rows']['electrical_node_merges'], [])
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_NETWORK_ROWS': 'off'}):
            self.assertNotIn('network_display_rows', compile_plan(*args))
            self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_BAY_CHANNEL'), 'reserve')
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_BAY_CHANNEL': 'off'}):
            self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_BAY_CHANNEL'), 'off')
            self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_NETWORK_ROWS'), 'single-feed')

    def test_real_host_local_arms_are_default_and_group_rollback_preserves_hub(self):
        from tests.test_junction_modules import fixture, run
        args, _ = fixture()
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* in placement')):
            after, report = run(args)
        self.assertTrue(report['applied'])
        self.assertEqual(report['policy'], 'host-local-arms-v1')
        action = report['actions'][0]
        self.assertLess(action['organization_after']['host_access_distance'],
                        action['organization_before']['host_access_distance'])
        self.assertEqual(after.cell_of, args[0].cell_of)
        with patch.dict(os.environ, {DEFAULTS_FLAG: 'off'}):
            _, old_report = run(args)
        self.assertTrue(old_report['applied'])
        self.assertNotIn('policy', old_report)
        self.assertEqual(old_report['actions'][0]['after_error'], 0)

    def test_normal_module_prefilter_is_default_with_independent_opt_out(self):
        from tests.test_rsi_module_access import bridge, PAR, OPTIONS
        from netlist2schematic.plugins.passive_skeleton.normal_choice import refine_modules
        args = bridge()
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* in placement')):
            _, report = refine_modules(PAR, *args, OPTIONS)
        self.assertEqual(report['pose_filter'], 'body-and-fixed-exit-v1')
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_MODULE_ACCESS': 'off'}):
            _, report = refine_modules(PAR, *args, OPTIONS)
        self.assertNotIn('pose_filter', report)
        self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_PURE'), 'source-nodes')

    def test_group_rollback_and_explicit_single_strategy_override(self):
        with patch.dict(os.environ, {DEFAULTS_FLAG: 'off'}):
            self.assertTrue(all(strategy_mode(key) == 'off' for key in RETAINED))
            with patch.dict(os.environ, {pure.FLAG: 'source-nodes'}):
                self.assertEqual(strategy_mode(pure.FLAG), 'source-nodes')
                self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_BRIDGE'), 'off')
        with patch.dict(os.environ, {pure.FLAG: 'off'}):
            self.assertEqual(strategy_mode(pure.FLAG), 'off')
            self.assertEqual(strategy_mode('NETLIST2SCHEMATIC_RSI_BRIDGE'), 'two-ended')

    def test_historical_request_does_not_inherit_production_promotion(self):
        with patch.dict(os.environ, dict(RETAINED)):
            env = rsi.request_environment(ROOT)
        with patch.dict(os.environ, env, clear=True):
            self.assertTrue(all(strategy_mode(key) == 'off' for key in RETAINED))

    def test_real_passive_refinement_is_default_and_can_be_rolled_back(self):
        pl, cc, nn, ii = fixture()
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No A* in placement')):
            revised, report = pure.refine(structured.par, pl, cc, nn, ii, seconds=2)
        self.assertTrue(report['applied'])
        self.assertIsNot(revised, pl)
        with patch.dict(os.environ, {DEFAULTS_FLAG: 'off'}):
            old, report = pure.refine(structured.par, pl, cc, nn, ii)
        self.assertIs(old, pl)
        self.assertIsNone(report)

    def test_zero_budget_does_not_start_discovery(self):
        pl, cc, nn, ii = fixture()
        with patch.object(pure, 'discover', side_effect=AssertionError('Discovery must not run')):
            revised, report = pure.refine(structured.par, pl, cc, nn, ii, seconds=0)
        self.assertIs(revised, pl)
        self.assertEqual(report['stop_reason'], 'time_budget')
        self.assertFalse(report['applied'])

    def test_mixed_active_layout_remains_a_complete_noop(self):
        pl, cc, nn, ii = fixture()
        cc = deepcopy(cc)
        cc[0]['symbol'] = 'nmos'
        with patch.object(pure, 'discover', side_effect=AssertionError('Out of scope')):
            revised, report = pure.refine(structured.par, pl, cc, nn, ii)
        self.assertIs(revised, pl)
        self.assertIsNone(report)

    def test_fixed_supply_uses_legal_directional_lead_without_moving_device(self):
        from tests.test_directional_power import source_case, PAR
        from netlist2schematic.routing.routing_rules import build_scene, analyze_routes
        pl, cc, nn, ii = source_case()
        before = deepcopy(pl.__dict__)
        scene = build_scene(PAR, nn, pl, ii)
        self.assertIsNotNone(scene.power_connections)
        self.assertEqual(analyze_routes(scene.fixed_segments, scene)['violations'], [])
        self.assertEqual(pl.__dict__, before)
        with patch.dict(os.environ, {DEFAULTS_FLAG: 'off'}):
            legacy = build_scene(PAR, nn, pl, ii)
        self.assertTrue(analyze_routes(legacy.fixed_segments, legacy)['violations'])

    def test_discovery_receives_the_same_local_deadline_and_rolls_back(self):
        pl, cc, nn, ii = fixture()
        until = time.perf_counter() + 60
        failure = RoutingFailure('Discovery timed out', dict(reason='quality_time_budget'))
        with patch.object(pure, 'build_modules', side_effect=failure) as discover:
            revised, report = pure.refine(structured.par, pl, cc, nn, ii, deadline=until, seconds=.5)
        self.assertIs(revised, pl)
        self.assertEqual(report['stop_reason'], 'time_budget')
        self.assertLess(discover.call_args.kwargs['deadline'], until)
        self.assertFalse(report['applied'])

    def test_custom_options_reach_generator_even_when_other_plugins_are_off(self):
        options = RoutingOptions(grid_step=4, halo=18)
        with patch('netlist2schematic.layout.structured_placement.create_candidates',
                   return_value=iter([candidate(2)])) as create, patch.object(
                aesthetic_flow, 'final_route', return_value=route_result()), contextlib.redirect_stdout(io.StringIO()):
            result = aesthetic_flow.select_layout('unused.cir', iterations=0, routing_options=options)
        self.assertIs(create.call_args.kwargs['routing_options'], options)
        self.assertTrue(result[5][2]['valid'])

    def test_feedback_template_timeout_keeps_incumbent_and_own_candidate(self):
        first, second, third = (candidate(i) for i in (1, 2, 3))
        second[4]['pure_node_modules'] = dict(applied=True, plan=dict(groups=[]))
        proposal = deepcopy(second)
        proposal[0].identifier = 99
        proposal[0].passive_module_guides = {'module': {}}
        proposal[4]['feedback'] = dict(source_candidate='2')
        qualities = [dict(score=score, per_net={'signal': dict(detour_factor=3, excess_detour=600)})
                     for score in (30, 10, 40)]
        timeout = RoutingFailure('Template deadline', dict(reason='quality_time_budget'))
        with patch('netlist2schematic.layout.structured_placement.create_candidates', return_value=iter([first, second, third])), patch(
                'netlist2schematic.layout.structured_placement.feedback_candidate', return_value=proposal), patch(
                'netlist2schematic.layout.layout_quality.evaluate_quality', side_effect=qualities), patch(
                'netlist2schematic.plugins.passive_skeleton.module_connections.rebase_after_axis_expansion', return_value={}), patch.object(
                pure, 'rebuild_guides', side_effect=timeout), patch.object(
                aesthetic_flow, 'final_route', side_effect=[route_result(True), route_result(), route_result(True)]) as routed, contextlib.redirect_stdout(io.StringIO()):
            chosen = aesthetic_flow.select_layout('unused.cir', iterations=0)
        self.assertEqual(chosen[0].identifier, 2)
        self.assertTrue(chosen[5][2]['valid'])
        self.assertEqual([call.args[2].identifier for call in routed.call_args_list], [1, 2, 3])
        self.assertNotIn('feedback', second[4])


if __name__ == '__main__':
    unittest.main()

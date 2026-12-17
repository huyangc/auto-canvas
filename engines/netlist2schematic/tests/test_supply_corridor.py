"""A legal signal tree and its native supply tips are the only repair inputs."""
from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from netlist2schematic.flow.diagram_budget import DiagramBudget
from netlist2schematic.flow.finish_corridor import finish, revalidate
from netlist2schematic.layout import place_and_route as par
from netlist2schematic.routing import supply_corridor as repair
from netlist2schematic.routing.routing_rules import (
    RoutingOptions, Scene, build_scene, canonical_topology, check_deadline,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, validate_final_routes


class Row:
    def __init__(self, sign, dx, mirror):
        self.comps = [dict(id=name, symbol='island') for name in ('QA', 'QB')]
        self.orient = [0, 0]
        self.row_y = [70]
        self.x = [dx + mirror*x for x in (0, 200)]
        self.sign = sign
        self.mirror = mirror

    def pos_of(self, i):
        return self.x[i], self.row_y[0]

    def pin_dir(self, i, pin):
        if pin == 'P':
            return 'south' if self.sign == 1 else 'north'
        return 'east' if self.mirror * (1 - 2*i) == 1 else 'west'

    def pin_world(self, i, pin):
        x, y = self.pos_of(i)
        a, b = par.DIR_VEC[self.pin_dir(i, pin)]
        return x+10*a, y+20*b


def fixture(sign=-1, dx=0, mirror=1, signal='drive'):
    pl = Row(sign, dx, mirror)
    power = 'VDD' if sign == -1 else 'VSS'
    nets = {power: [('QA', 'P'), ('QB', 'P')], signal: [('QA', 'G'), ('QB', 'G')]}
    index = {'QA': 0, 'QB': 1}
    box = dict(x=-10, y=-20, width=20, height=40)
    ns = {key: getattr(par, key) for key in ('DIR_VEC', 'STUB_LEN', 'power_marker_sym',
          'seg_cross', 'seg_parallel_prox', 'seg_overlap_len', 'seg_hits_rect', 'MARGIN')}
    ns['GEO_DOC'] = dict(par.GEO_DOC, island=dict(orientations=[dict(viewBoxAABB=box)]))
    api = SimpleNamespace(**ns)
    points = [(dx + mirror*x, 70 + sign*d)
              for x, d in [(10,0), (40,0), (40,100), (160,100), (160,0), (190,0)]]
    wire = [(signal, list(zip(points, points[1:])))]
    result = validate_final_routes(api, nets, pl, index, wire)
    return api, nets, pl, index, result, RoutingOptions()


class SignalCorridorTests(unittest.TestCase):
    def test_opening_a_channel_must_not_expose_an_unrelated_signal(self):
        tags = {'old': canonical_topology([((0, -20), (100, -20))]),
                'inside': canonical_topology([((0, 2), (80, 2))]),
                'VDD': canonical_topology([((0, -4), (50, -4))])}
        before = repair._outside(tags, {'VDD'}, {-1: 0}, None)
        del tags['old']
        after = repair._outside(tags, {'VDD'}, {-1: 8}, None)
        self.assertEqual(before, {('old', -1): 100})
        self.assertEqual(after, {('inside', -1): 80})
        self.assertTrue(any(v > before.get(k, 0) for k, v in after.items()))

    def test_real_taps_translation_mirror_rename_and_both_sides(self):
        for sign in (-1, 1):
            for dx, mirror, net in [(0, 1, 'drive'), (-72, -1, 'abc')]:
                with self.subTest(sign=sign, dx=dx):
                    args = fixture(sign, dx, mirror, net)
                    before = deepcopy(args[4])
                    pl, result, report = repair.refine_candidate(*args, seconds=1)
                    self.assertIs(pl, args[2])
                    self.assertEqual(args[4], before)
                    self.assertLessEqual(report['budget_seconds'], repair.MAX_SECONDS)
                    self.assertEqual(report['changes'][0]['net'], net)
                    self.assertEqual(result[1]['wirelength'], 180)
                    self.assertEqual(result[1]['bends'], 0)
                    self.assertEqual(validate_final_routes(*args[:4], result[0])[1], result[1])
                    self.assertEqual(repair.refine_candidate(*args[:4], result, args[5], .1),
                                     (pl, result, None))

    def test_no_real_supply_no_induced_boundary(self):
        args = fixture()
        del args[1]['VDD']
        self.assertEqual(repair.refine_candidate(*args, .2), (args[2], args[4], None))

    def test_actual_vee_contact_excludes_a_return_inside_the_longer_supply_lead(self):
        api, nets, pl, index, result, opts = fixture(sign=1)
        nets['VEE'] = nets.pop('VSS')
        scene = build_scene(api, nets, pl, index, options=opts)
        tip = max(r['anchor'][1] for r in scene.negative_connections)
        fixed = repair._limits(api, nets, pl, index)[1]
        self.assertGreater(tip, fixed)
        self.assertEqual(repair._limits(api, nets, pl, index, scene=scene)[1], tip)
        y = (tip + fixed) / 2
        points = [(10,70), (40,70), (40,y), (160,y), (160,70), (190,70)]
        wires = [('drive', list(zip(points, points[1:])))]
        verified = validate_final_routes(api, nets, pl, index, wires)
        with patch.object(repair, '_attempt', side_effect=AssertionError('inside the VEE taps')):
            self.assertEqual(repair.refine_candidate(api, nets, pl, index, verified, opts, 1),
                             (pl, verified, None))

    def test_ordinary_wire_in_cut_zone_with_an_actual_pin_is_protected(self):
        args = fixture()
        scene = build_scene(*args[:4])
        scene.all_pins['drive'].append((80, -30))
        self.assertIsNone(repair._cut(scene, 'drive', args[4][0][0][1], -1, 36, None))

    def test_preserve_local_branch_and_fixed_escapes(self):
        args = fixture()
        scene = build_scene(*args[:4])
        scene.all_pins['drive'].append((34, 120))
        lines = args[4][0][0][1] + [((34,70), (34,120))]
        local, parts = repair._cut(scene, 'drive', lines, -1, 36, None)
        self.assertEqual(len(parts), 2)
        self.assertTrue(repair._covers_fixed(scene,'drive',local))
        self.assertIn((34,120),canonical_topology(local)['adjacency'])

    def test_tiny_state_limits_or_no_budget_cannot_damage_valid_incumbent(self):
        args = fixture()
        for budget, options in ((0., args[5]), (.1, RoutingOptions(max_nodes=1)),
                                (.1, RoutingOptions(max_expansions=1))):
            pl, result, _ = repair.refine_candidate(*args[:5], options, seconds=budget)
            self.assertIs(pl, args[2])
            self.assertIs(result, args[4])

    def test_prefilter_interrupts_pin_and_segment_scans_before_search(self):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        args = fixture()
        for stop in ('supply_corridor_limits', 'supply_corridor_excursions'):
            def interrupt(deadline, stage):
                self.assertIsNotNone(deadline)
                if stage == stop:
                    raise RoutingFailure('interrupt scan', {'reason': 'quality_time_budget'})
            with patch.object(repair, 'check_deadline', interrupt), patch.object(
                    repair, 'build_scene', side_effect=AssertionError('late scene construction')):
                pl, result, report = repair.refine_candidate(*args, .2)
                self.assertIs(result, args[4])
                self.assertIs(pl, args[2])
                self.assertEqual((report['attempts'], report['stop_reason']), (0, 'time_budget'))

    def test_new_path_misses_supply_ink_in_the_interior(self):
        args = fixture()
        scene = build_scene(*args[:4])
        scene.marker_rects.append(('VDD', (80, 48, 120, 92)))
        scene.marker_components.append(0)
        with patch.object(repair, 'build_scene', return_value=scene):
            result = repair.refine_candidate(*args, .16)[1]
        from netlist2schematic.routing.routing_rules import segment_hits_rect
        self.assertFalse(any(segment_hits_rect(a, b, (92, 60, 108, 80))
                             for a, b in dict(result[0])['drive']))

    def test_label_deadline_interrupts_a_distant_wire_scan(self):
        from time import perf_counter
        from netlist2schematic.rendering import formal_svg
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        args = fixture()
        scene = build_scene(*args[:4])
        routes = [('far', [((i, 1000), (i+1, 1000)) for i in range(1024)])]

        def expire_after_first_chunk(deadline, stage):
            if stage == 'supply_corridor_labels' and visit.call_count:
                check_deadline(0., stage)

        with patch.object(formal_svg, '_wire_in_box', return_value=False) as visit, \
                patch('netlist2schematic.routing.routing_rules.check_deadline',
                      side_effect=expire_after_first_chunk):
            with self.assertRaises(RoutingFailure):
                formal_svg.has_nearby_names(scene, args[2], routes, 'far', perf_counter()+5)
            self.assertLessEqual(visit.call_count, 64)

    def test_label_deadline_interrupts_pool_construction_before_solver(self):
        from time import perf_counter
        from netlist2schematic.rendering import formal_svg
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        args = fixture()
        scene = build_scene(*args[:4])

        def expire_in_pool(deadline, stage):
            if bounds.call_count:
                check_deadline(0., stage)

        with patch.object(formal_svg, 'text_bounds', wraps=formal_svg.text_bounds) as bounds, \
                patch('netlist2schematic.routing.routing_rules.check_deadline',
                      side_effect=expire_in_pool):
            with self.assertRaises(RoutingFailure):
                formal_svg.has_nearby_names(scene, args[2], args[4][0], 'drive', perf_counter()+5)
            self.assertLessEqual(bounds.call_count, 64)

    def test_atomic_rollback_including_shifts_on_bad_geometry_or_names(self):
        args = fixture()
        bad = RoutingValidationError('interference', {})
        with patch.object(repair,'_verify',side_effect=bad):
            self.assertIs(repair.refine_candidate(*args,.16)[1], args[4])
        with patch('netlist2schematic.rendering.formal_svg.has_nearby_names',return_value=False):
            self.assertIs(repair.refine_candidate(*args,.16)[1], args[4])

    def test_deadline_at_commit_is_not_a_partial_success(self):
        args = fixture()
        def limit(deadline, stage):
            if stage == 'supply_corridor_commit':
                check_deadline(0., stage)
        with patch.object(repair,'check_deadline',side_effect=limit):
            pl, result, report = repair.refine_candidate(*args,.16)
        self.assertIs(result, args[4])
        self.assertEqual(report['changes'], [])
        self.assertEqual(report['stop_reason'], 'time_budget')

    def test_open_only_a_free_seam_keep_vertical_incidence_and_fixed_devices(self):
        scene = Scene(options=RoutingOptions())
        scene.body_rects = [(0,(0,-15,50,15)), (1,(0,35,50,65))]
        wires = [('n', [((0,0),(0,50))])]
        gap = repair._gap(scene,wires,-1)
        self.assertEqual(gap,(25,2))
        class Pair:
            row_y = [0,50]
            comps = [{},{}]
            def pos_of(self,i):
                return 0,self.row_y[i]
        pl = Pair()
        trial, lines, actual_gap = repair._open_channel(pl,wires,gap)
        self.assertEqual(actual_gap, gap)
        self.assertEqual(trial.row_y,[0,52])
        self.assertEqual(lines,[('n',[((0,0),(0,52))])])
        self.assertEqual(pl.row_y,[0,50])
        pl.fixed = {1}
        self.assertIsNone(repair._open_channel(pl,wires,gap))
        scene.marker_rects.append(('VSS', (0,14,50,36)))
        self.assertIsNone(repair._gap(scene,wires,-1))

    def test_spacing_includes_crossings_moved_together_below_a_seam(self):
        api, nets, _, index, result, options = fixture()

        class CrossingRow(Row):
            def pos_of(self, i):
                if i < 2:
                    return super().pos_of(i)
                return (400, 600, 500, 500)[i-2], self.row_y[(1, 1, 2, 3)[i-2]]

            def pin_dir(self, i, pin):
                if i < 2:
                    return super().pin_dir(i, pin)
                return ('east', 'west', 'south', 'north')[i-2]

            def pin_world(self, i, pin):
                x, y = super().pin_world(i, pin)
                return x + {'L': -10, 'R': 10}.get(pin, 0), y

        # Two already legal crossings 20 units apart on an unrelated row.
        pl = CrossingRow(-1, 0, 1)
        pl.row_y.extend([240, 140, 340])
        for name in ['left', 'right', 'upper', 'lower']:
            index[name] = len(pl.comps)
            pl.comps.append(dict(id=name, symbol='island'))
            pl.orient.append(0)
        wires = list(result[0])
        for net, pair, pin in [('cross', ('left', 'right'), 'G'),
                               ('a', ('upper', 'lower'), 'L'), ('b', ('upper', 'lower'), 'R')]:
            nets[net] = [(name, pin) for name in pair]
            wires.append((net, [tuple(pl.pin_world(index[c], pin) for c in pair)]))
        source = validate_final_routes(api, nets, pl, index, wires)
        args = api, nets, pl, index, source, options
        self.assertEqual(source[1]['crossings'], 2)
        self.assertTrue(repair.refine_candidate(*args, 1)[2]['changes'])
        real = repair.reconnect

        def gap_needed(scene, *args):
            if scene.all_pins['cross'][0][1] == 240:
                return None
            return real(scene, *args)

        # The identical repair now requires a stretch. Even though the two
        # crossings move together, both must satisfy the new 24-unit rule.
        with patch.object(repair, '_gap', return_value=(110, 2)), \
                patch.object(repair, 'reconnect', side_effect=gap_needed) as calls:
            pose, routed, report = repair.refine_candidate(*args, 1)
        self.assertGreaterEqual(calls.call_count, 2)
        self.assertEqual(report['changes'], [])
        self.assertIs(pose, pl)
        self.assertIs(routed, source)

    def test_never_reacquire_spent_crossings_or_trade_extra_length(self):
        options = RoutingOptions()
        base = dict(wirelength=1000, bends=8, crossings=2)
        for change in (dict(crossings=3,wirelength=500),
                       dict(wirelength=1001), dict(bends=10,wirelength=700)):
            self.assertFalse(repair._benefit(base, {**base,**change}, 500, options, initial=0))

    def test_bend_may_remain_in_the_outer_strip_and_local_offsets_follow_the_real_row(self):
        class Pair:
            row_y = [0, 50]
            comps = [dict(symbol='resistor'), dict(symbol='inductor')]
            passive_local_offsets = [(0, 38), (0, -40)]

            def pos_of(self, i):
                return 100*i, self.row_y[i]+self.passive_local_offsets[i][1]

        pl = Pair()
        scene = Scene(options=RoutingOptions())
        scene.body_rects = [(0, (0, -15, 50, 15)), (1, (0, 35, 50, 65))]
        wires = [('n', [((0, 0), (0, 50))]), ('other', [((100, 30), (120, 30)),
                                                        ((120, 30), (120, 50))])]
        shifted = repair._open_channel(pl, wires, (25, 2), stagger=(scene, 'n', -1))
        self.assertIsNone(shifted, 'A device sits across the seam from its own logical axis')
        self.assertEqual(pl.passive_local_offsets, [(0, 38), (0, -40)])
        pl.passive_local_offsets = [(0, 4), (0, -6)]
        shifted = repair._open_channel(pl, wires, (25, 2), stagger=(scene, 'n', -1))
        trial, lines, (_, extra) = shifted
        self.assertEqual(extra, 8)
        self.assertEqual([trial.pos_of(i) for i in range(2)], [(0, 4), (100, 52)])
        self.assertEqual(lines[1][1], [((100, 30), (120, 30)), ((120, 30), (120, 58))])
        self.assertEqual(trial.passive_local_offsets, [(0, 4), (0, -6)])
        self.assertEqual(pl.row_y, [0, 50])


class WinnerTests(unittest.TestCase):
    def setUp(self):
        self.api, nets, pl, index, routed, self.options = fixture()
        self.cleanup = dict(policy='safe', allocated_seconds=1.)
        self.row = (None, pl, pl.comps, nets, index, dict(_candidate_cleanup=self.cleanup),
                    routed, {}, '4')

    def test_presentation_failure_or_uncertain_label_keeps_the_verified_winner(self):
        for reason in [dict(status='failed'), dict(status='not_checked'),
                       dict(status='valid', assignment=dict(ambiguous=1)),
                       dict(status='valid', assignment=dict(far=1))]:
            selected, evidence = finish(self.row, self.api, self.options, DiagramBudget(),
                                        lambda proposal: reason)
            self.assertIs(selected, self.row)
            self.assertFalse(evidence['applied'])
            self.assertEqual(evidence['stop_reason'], 'presentation')
            self.assertNotIn('finished_corridor', self.cleanup)

    def test_no_presentation_checker_must_preserve_the_winner(self):
        selected, evidence = finish(self.row, self.api, self.options, DiagramBudget(), None)
        self.assertIs(selected, self.row)
        self.assertIsNone(evidence)

    def test_timed_quality_matches_untimed_and_can_interrupt_a_single_net_pair(self):
        from netlist2schematic.layout import layout_quality
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        from netlist2schematic.routing.routing_rules import check_deadline
        from time import perf_counter
        _, pl, comps, nets, index, _, routed, _, _ = self.row
        lines = routed[0] + [('second', [((100, -60), (100, 110))])]
        args = (self.api, pl, comps, nets, index, lines, routed[1])
        expected = layout_quality.evaluate_quality(*args)
        self.assertEqual(layout_quality.evaluate_quality(*args, deadline=perf_counter()+3), expected)
        def expire(deadline, stage):
            check_deadline(0 if stage == 'quality_crossings' else deadline, stage)
        with patch.object(layout_quality, 'check_deadline', expire), self.assertRaises(RoutingFailure):
            layout_quality.evaluate_quality(*args, deadline=perf_counter()+3)

    def test_deadline_reached_during_rescoring_keeps_the_previous_winner(self):
        from netlist2schematic.layout import layout_quality
        from netlist2schematic.routing.routing_rules import check_deadline
        def expire(deadline, stage):
            self.assertIsNotNone(deadline)
            check_deadline(0, stage)
        with patch.object(layout_quality, 'check_deadline', expire):
            row, report = finish(self.row, self.api, self.options, DiagramBudget(20),
                                 lambda proposal: self.fail('Cannot export a late proposal'))
        self.assertIs(row, self.row)
        self.assertFalse(report['applied'])
        self.assertEqual(report['stop_reason'], 'rescore_timeout')

    def test_local_budget_expiring_during_rescore_excludes_optional_export(self):
        from netlist2schematic.layout import layout_quality
        from time import perf_counter
        original = layout_quality.evaluate_quality
        def slow(*args, deadline, **kwargs):
            self.assertLessEqual(deadline-perf_counter(), repair.MAX_SECONDS)
            value = original(*args, **kwargs)
            clock.return_value = deadline + .01
            return value
        with patch('netlist2schematic.flow.finish_corridor.perf_counter', return_value=perf_counter()) as clock, \
                patch.object(layout_quality, 'evaluate_quality', side_effect=slow):
            row, report = finish(self.row, self.api, self.options, DiagramBudget(0),
                                 lambda proposal: self.fail('Late formal check'))
        self.assertIs(row, self.row)
        self.assertEqual(report['stop_reason'], 'rescore_timeout')
        self.assertNotIn('finished_corridor', self.cleanup)

    def test_verification_must_not_take_the_publication_reserve(self):
        from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE
        now = [0.]
        budget = DiagramBudget(20, clock=lambda: now[0])
        def overrun(trial):
            now[0] = 20. - EXPORT_RESERVE
            return dict(status='valid')
        selected, evidence = finish(self.row, self.api, self.options, budget, overrun)
        self.assertIs(selected, self.row)
        self.assertFalse(evidence['applied'])
        self.assertEqual(evidence['stop_reason'], 'publication_reserve')

    def test_no_budget_or_explicit_opt_out_never_probes(self):
        def unexpected(row):
            self.fail('Cannot run a second export here')
        for budget, policy in [(5, 'safe'), (100, 'off')]:
            self.cleanup['policy'] = policy
            self.assertEqual(finish(self.row, self.api, self.options,
                                    DiagramBudget(budget), unexpected), (self.row, None))

    def test_verified_cleanup_replay_binds_both_stages_and_the_requested_budget(self):
        from dataclasses import asdict
        import json
        from netlist2schematic.flow.finish_corridor import replay_identity
        from netlist2schematic.flow.run_flow import _postprocess_routes
        from netlist2schematic.postprocess import simplify_routes
        selected, evidence = finish(self.row, self.api, self.options, DiagramBudget(),
                                    lambda proposal: dict(status='valid'))
        _, pl, comps, nets, index, data, result, _, _ = selected
        data.pop('_candidate_cleanup')
        data['route_simplification'] = dict(
            version=simplify_routes.VERSION, mode='safe', budget_seconds=.19,
            parameters=dict(max_candidates=256), context_sha256='before',
            routing_parameters=asdict(self.options), after_metrics=evidence['before'],
            output_routes_sha256=evidence['input_routes_sha256'])

        def replay(saved, seconds, **options):
            return _postprocess_routes(saved, self.api, pl, comps, nets, index, result,
                                       self.options, 'safe', seconds, allow_verified_replay=True,
                                       **options)[0]

        with patch.object(simplify_routes, 'simplify_routes', side_effect=RuntimeError('fresh pass')):
            for requested, other in [(5, 'auto'), ('auto', 5)]:
                data['supply_corridor']['replay'] = replay_identity(data, self.api, requested)
                saved = json.loads(json.dumps(data))
                again = replay(saved, requested)
                self.assertTrue(again['supply_corridor']['verified_saved_replay'])
                self.assertTrue(replay(again, requested)['route_simplification']['verified_saved_replay'])
                self.assertEqual(again['route_simplification']['output_routes_sha256'],
                                 evidence['input_routes_sha256'])
                self.assertNotIn('supply_corridor', replay(saved, 0))
                with self.assertRaisesRegex(RuntimeError, 'fresh pass'):
                    replay(saved, other)
                with self.assertRaisesRegex(RuntimeError, 'fresh pass'):
                    replay(saved, requested, route_tradeoff='balanced')
                for key, field in [('route_simplification', 'budget_seconds'),
                                   ('route_simplification', 'output_routes_sha256'),
                                   ('supply_corridor', 'output_routes_sha256'),
                                   ('supply_corridor', 'after')]:
                    edited = deepcopy(saved)
                    edited[key][field] = None
                    with self.assertRaisesRegex(RuntimeError, 'fresh pass'):
                        replay(edited, requested)
                saved['layout_grid'] = dict(row_y=[1, 2])
                with self.assertRaisesRegex(RuntimeError, 'fresh pass'):
                    replay(saved, requested)

    def test_winner_identity_and_publication_guard(self):
        self.cleanup['allocated_seconds'] = .2
        selected, evidence = finish(self.row, self.api, self.options, DiagramBudget(),
                                    lambda trial: dict(status='valid'))
        self.assertTrue(evidence['applied'])
        self.assertEqual(evidence['budget_seconds'], .2)
        self.assertEqual(selected[8], self.row[8])
        self.assertNotIn('finished_corridor', self.cleanup)
        _, pl, _, nets, index, data, result, quality, _ = selected
        self.assertEqual(quality['wirelength'], result[1]['wirelength'])
        self.assertEqual(revalidate(data, self.api, pl, nets, index, result, None), result)
        with self.assertRaises(ValueError):
            revalidate(data, self.api, pl, nets, index, self.row[6], self.options)
        forged = deepcopy(data)
        forged['supply_corridor']['output_routes_sha256'] = 'changed'
        with self.assertRaises(ValueError):
            revalidate(forged, self.api, pl, nets, index, result, self.options)

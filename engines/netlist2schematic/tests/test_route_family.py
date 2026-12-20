"""Integration of independently routed boards with the actual candidate pipeline."""
from copy import deepcopy
import os
from time import perf_counter
import unittest
from unittest.mock import Mock, patch

from netlist2schematic.flow import route_family
from netlist2schematic.flow.candidate_pipeline import run_candidates
from netlist2schematic.flow.diagram_budget import DiagramBudget
from netlist2schematic.plugins.composition.choose import ProjectionBatch, compare
from netlist2schematic.routing import interior
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.sa_routing import validate_final_routes
from tests.test_supply_corridor import fixture


class RouteFamilyTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {
            interior.FLAG: interior.MODE,
            'NETLIST2SCHEMATIC_RSI_SIGNAL_CORRIDOR': 'off',
            'NETLIST2SCHEMATIC_RSI_ROUTE_CHOICE': 'off',
        })
        env.start()
        self.addCleanup(env.stop)
        self.api, self.nets, self.pl, self.index, self.ordinary, self.options = fixture()
        self.events = []

    def generate(self, *, verdict=None, bounded=True, stage='normal', seconds=0, reserve=10,
                 originals=None, archive=None):
        def normal(key, _seconds):
            self.events.append(('layout', key))
            data = dict(candidate_id=key, quality=dict(details={'score': 1}), routing_stage=stage)
            pose = self.pl if key == '2' else deepcopy(self.pl)
            return pose, pose.comps, self.nets, self.index, data, self.ordinary

        def check(row):
            self.events.append(('original', row[8]))
            return (originals or {}).get(row[8], dict(status='valid'))

        def variant(row):
            self.events.append(('variant', row[8]))
            return verdict or dict(status='valid')

        if bounded:
            check.for_corridor = variant
        return run_candidates(None, self.api, normal, budget=DiagramBudget(seconds),
                              stages=[], check_source=lambda: None, cell=None, seed=1,
                              options=self.options, simplify_policy='off', finishing_reserve=reserve,
                              presentation_check=check, candidate_archive=archive)

    def test_schedule_and_publication_with_both_postprocessors_disabled(self):
        before = deepcopy(self.ordinary)
        real = route_family.prepare

        def generate(*args):
            self.events.append(('prepare', args[4][8]))
            return real(*args)

        with patch.object(route_family, 'prepare', side_effect=generate):
            pose, _, nets, index, data, drawing = self.generate()
        self.assertEqual(self.ordinary, before)
        self.assertEqual(self.events, [
            ('layout', '2'), ('layout', '3'), ('prepare', '2'), ('prepare', '3'),
            ('original', '2'), ('variant', '2')])
        self.assertEqual(drawing[1]['bends'], 0)
        self.assertEqual(drawing[1], validate_final_routes(self.api, nets, pose, index, drawing[0])[1])
        evidence = data['candidate_pipeline']
        self.assertEqual(evidence['selected_candidate'], '2')
        self.assertEqual(evidence['selection']['selected_metrics']['bends'], 0)
        self.assertEqual(evidence['selection']['layout_metrics']['bends'], before[1]['bends'])
        self.assertEqual(evidence['candidates'][0]['metrics'], drawing[1])
        self.assertEqual(evidence['candidates'][1]['metrics'], before[1])
        self.assertEqual(data['quality']['score'], data['quality']['details']['score'])
        self.assertEqual([x['accepted'] for x in evidence['route_generation']['proposals']],
                         [True, False])

    def test_label_collision_unavailable_checker_and_expired_reserve_preserve_original(self):
        for result in [dict(status='failed'), dict(status='not_checked'),
                       dict(status='valid', assignment={'far': 1}),
                       dict(status='valid', assignment={'ambiguous': 1})]:
            *_, data, drawing = self.generate(verdict=result)
            self.assertEqual(drawing, self.ordinary)
            self.assertNotIn('signal_choice', data['quality']['routing_selection'])
        self.assertEqual(self.generate(bounded=False)[5], self.ordinary)
        self.assertEqual(self.generate(seconds=8, reserve=2)[5], self.ordinary)

    def test_independent_search_failure_does_not_pollute_the_valid_layout(self):
        error = RoutingFailure('no route', {'reason': 'no_path'})
        with patch('netlist2schematic.routing.channel_search.race', side_effect=error):
            *_, data, drawing = self.generate()
        self.assertEqual(self.ordinary, drawing)
        attempts = data['candidate_pipeline']['route_generation']['proposals']
        self.assertTrue(all(t['outcome'] == 'no_path' for t in attempts))

    def test_confirmed_label_rejection_requalifies_only_the_verified_tree(self):
        old = deepcopy(self.ordinary)
        archive = Mock()
        pose, _, nets, index, data, result = self.generate(
            originals={'2': dict(status='failed', reason='label collision')}, archive=archive)
        self.assertEqual(self.ordinary, old)
        self.assertEqual(self.events[-3:], [('original', '2'), ('original', '3'), ('variant', '2')])
        pipeline = data['candidate_pipeline']
        self.assertEqual(pipeline['selected_candidate'], '2')
        self.assertEqual(validate_final_routes(self.api, nets, pose, index, result[0])[1], result[1])
        self.assertEqual(result[1]['bends'], 0)
        self.assertIs(archive.complete.call_args.args[0][0][6], result)
        self.assertEqual(pipeline['candidates'][0]['metrics'], result[1])
        self.assertEqual(pipeline['candidates'][0]['presentation_validation']['status'], 'valid')
        self.assertEqual(pipeline['selection']['selected_metrics']['bends'], 0)
        self.assertEqual(pipeline['selection']['layout_metrics']['bends'], old[1]['bends'])
        first, second = pipeline['route_generation']['proposals']
        self.assertTrue(first['accepted'])
        self.assertFalse(second['accepted'])
        self.assertEqual(first['ordinary_presentation']['reason'], 'label collision')

    def test_qualifying_multiple_peers_preserves_real_winner_and_checks_each_once(self):
        rejected = {key: dict(status='failed') for key in ('2', '3')}
        *_, data, result = self.generate(originals=rejected)
        self.assertEqual(self.events[-4:],
                         [('original', '2'), ('original', '3'), ('variant', '2'), ('variant', '3')])
        self.assertEqual(result[1]['bends'], 0)
        self.assertEqual(data['quality']['selected_candidate'], '2')
        self.assertEqual(data['candidate_pipeline']['candidate_order'], ['2', '3'])
        proof = data['quality']['routing_selection']['presentation_eligibility']
        self.assertEqual(proof['stop_reason'], 'valid')
        self.assertTrue(proof['final_independent_export_required'])

    def test_no_qualification_after_unknown_verdict_or_late_export(self):
        self.generate(originals={'2': dict(status='failed'), '3': dict(status='not_checked')})
        self.assertNotIn(('variant', '2'), self.events)
        for status in ('failed', 'not_checked'):
            *_, data, result = self.generate(originals={'2': dict(status='failed')},
                                              verdict=dict(status=status))
            self.assertEqual(result, self.ordinary)
            self.assertEqual(data['quality']['selected_candidate'], '3')
            self.assertNotIn('signal_choice', data['quality']['routing_selection'])

    def test_verified_sibling_still_has_to_beat_the_ordinary_choice(self):
        def keep_ordinary(rows, **kwargs):
            chosen = next(r for r in rows if r[8] == '3') if rows[0][6][1]['bends'] == 0 else rows[0]
            return chosen, dict(policy='retain_valid_layout', selected_candidate=chosen[8])
        with patch('netlist2schematic.flow.candidate_selection.select_result', side_effect=keep_ordinary):
            *_, data, result = self.generate(originals={'2': dict(status='failed')})
        self.assertEqual(self.events[-2:], [('variant', '2'), ('variant', '3')])
        self.assertEqual(data['quality']['selected_candidate'], '3')
        self.assertTrue(data['candidate_pipeline']['route_generation']['proposals'][1]['accepted'])
        self.assertEqual(result[1]['bends'], 0)

    def test_recovery_and_explicit_rollback_skip_extra_solves(self):
        with patch('netlist2schematic.routing.channel_search.race') as solve:
            self.assertEqual(self.generate(stage='spacing_retry')[5], self.ordinary)
            with patch.dict(os.environ, {interior.FLAG: 'off'}):
                self.assertEqual(self.generate()[5], self.ordinary)
            solve.assert_not_called()

    def test_nearly_exhausted_search_preserves_both_exports_before_cleanup(self):
        from netlist2schematic.flow import aesthetic_flow
        from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE

        # Only the bounded publication window remains. Cleanup cannot take
        # the time saved by skipping other routes, even on the first miss.
        with patch.object(aesthetic_flow, '_clean_primary_results',
                          wraps=aesthetic_flow._clean_primary_results) as cleanup, \
                patch('netlist2schematic.routing.channel_search.race') as solve:
            *_, data, drawing = self.generate(seconds=EXPORT_RESERVE, reserve=2)
        self.assertEqual(self.ordinary, drawing)
        self.assertEqual(cleanup.call_args.kwargs['budget_limit'], 0)
        solve.assert_not_called()
        self.assertEqual(data['candidate_pipeline']['candidate_order'], ['2', '3'])
        self.assertIn(('original', '2'), self.events)

    def test_no_inherited_gain_when_deadline_expires_in_a_second_assessment(self):
        raw = ((), self.pl, self.pl.comps, self.nets, self.index, {'quality': {}},
               self.ordinary, {}, '2')
        proposals = {}
        route_family.prepare(proposals, self.api, None, None, raw, self.options, 'off',
                             0, 'strict', perf_counter() + 1)
        route_family.assess(proposals, self.api, raw, self.options, perf_counter() + 1)
        self.assertTrue(proposals[id(self.pl)]['preferred'])
        route_family.assess(proposals, self.api, raw, self.options, 0)
        self.assertFalse(proposals[id(self.pl)]['preferred'])

    def test_tight_single_family_checks_only_the_exact_finished_proposal(self):
        raw = ((), self.pl, self.pl.comps, self.nets, self.index, {'quality': {}},
               self.ordinary, {}, '2')
        for mode in ('ok', 'collision', 'changed', 'timeout', 'base rejected', 'expired'):
            with self.subTest(mode=mode):
                now = [0.]
                budget = DiagramBudget(10, clock=lambda: now[0])
                families = {}
                route_family.prepare(families, self.api, None, None, raw, self.options,
                                     'off', 0, 'strict', perf_counter() + 1)
                entry = families[id(self.pl)]
                def inspect(option):
                    self.assertIs(option, entry['row'])
                    now[0] += 2.5 if mode == 'timeout' else .25
                    return dict(status='failed' if mode == 'collision' else 'valid')
                check = Mock(side_effect=inspect)
                route_family.qualify_once(families, raw, budget, check, 5.)
                route_family.qualify_once(families, raw, budget, check, 5.)
                now[0] = 5.5 if mode == 'expired' else 4.
                route_family.assess(families, self.api, raw, self.options, perf_counter() + 1)
                if mode == 'changed':
                    entry['row'] = deepcopy(entry['row'])
                selection = {}
                if mode == 'base rejected':
                    selection['presentation_eligibility'] = dict(stop_reason='no_verified_presentation')
                picked, _ = route_family.pick(families, raw, selection, [], {}, {}, budget, check)
                self.assertIs(picked, entry['row'] if mode == 'ok' else raw)
                check.assert_called_once()

    def test_early_check_preserves_export_reserve_and_defers_when_time_is_available(self):
        raw = ((), self.pl, self.pl.comps, self.nets, self.index, {'quality': {}},
               self.ordinary, {}, '2')
        entries = {id(self.pl): dict(pose=self.pl, row=raw, audit={})}
        check = Mock()
        for seconds in (0, 3, 8, 18):
            route_family.qualify_once(entries, raw, DiagramBudget(seconds), check, 5.)
        check.assert_not_called()

    def test_a_direct_projection_cannot_bypass_the_original_readability_gate(self):
        batch = ProjectionBatch()
        base = ((), self.pl, self.pl.comps, self.nets, self.index, {},
                self.ordinary, {}, '4')
        entry = dict(row=deepcopy(base), preferred=True, audit={})
        batch.route_options[id(self.pl)] = entry
        audit = dict(family='columns', compacted=False, presentation={'status': 'valid'},
                     measurement={'early': {}})
        module = 'netlist2schematic.plugins.composition.choose.'
        with patch(module+'describe_projection', return_value={'early': {}}), \
             patch(module+'protect', return_value=[]), \
             patch(module+'independent_readability', return_value={'reasons': ['trace_density']}):
            batch.accept((audit, base, {}), None, 'independent_excellence')
        self.assertFalse(entry['preferred'])
        self.assertEqual(entry['audit']['issues'], ['trace_density'])

    def test_unreadable_projection_leaves_the_board_budget_to_the_next_layout(self):
        from types import SimpleNamespace

        batch = ProjectionBatch()
        batch.report['reason'] = 'prepared'
        # Both layouts clear the structural gate. Only the second can
        # publish all of its labels without ambiguous device ownership.
        comps = [dict(id='Q', nodes=['a', 'b', 'c'])]
        batch.model = SimpleNamespace(names=['Q'], nodes=[comps[0]['nodes']])
        for priority in (0, 1):
            audit = dict(priority=priority, compacted=False, family='columns',
                         measurement={'early': {}})
            row = ((), deepcopy(self.pl), comps, self.nets, self.index, {},
                   self.ordinary, {}, '4')
            batch.options.append((audit, row, {}))
        bad, good = (option[1] for option in batch.options)

        def check(row):
            return dict(status='valid', assignment=dict(names=1, far=0, ambiguous=int(row is bad)))

        budget = DiagramBudget(30)
        module = 'netlist2schematic.plugins.composition.choose.'
        with patch(module+'describe_projection', return_value={'early': {}}), \
             patch(module+'choose', return_value='improved'), \
             patch(module+'protect', return_value=[]), \
             patch(module+'independent_readability', return_value={'reasons': []}), \
             patch.object(batch, 'allocate_channels') as generate:
            self.assertIsNone(batch.try_direct(check, budget, 10.))
            generate.assert_not_called()
            winner, _, _ = compare((*bad[:-1], '2'), {}, self.api, None, None,
                                   self.options, 'off', 0, 'strict', check, budget, prepared=batch)
        self.assertIs(winner, good)
        generate.assert_called_once()
        self.assertIs(generate.call_args.args[0], good)

    def _exhaust_shared_cleanup(self, *, recovery=False, remaining=30):
        from types import SimpleNamespace
        from netlist2schematic.plugins.composition import choose as module

        # Four distinct, valid raw proposals. The first three use up the
        # optional cleanup window before the winning reference is known.
        comps = [dict(id='Q', nodes={'D': 'a', 'S': 'b', 'G': 'c'})]
        parent = ((), self.pl, comps, self.nets, self.index, {}, self.ordinary, {}, '2')
        model = SimpleNamespace(gates={}, names=['Q'], nodes=[comps[0]['nodes']])
        raw = [deepcopy(self.pl) for _ in range(5)]
        searches = [(i, pl, self.ordinary, {}) for i, pl in enumerate(raw)]
        clock, allocations = [0.], []
        budget = Mock()
        budget.remaining.side_effect = lambda reserve: (30 if not clock[0] else remaining) - reserve

        def clean(path, cell, par, rows, *args, budget_limit):
            allocations.append(budget_limit)
            if len(allocations) == 3:
                clock[0] = 10.
            return rows, {'budget_seconds': budget_limit}

        def build(par, connection, pl, result):
            return ((), pl, *connection[2:6], result, {}, '4')

        with patch.object(module, 'perf_counter', side_effect=lambda: clock[0]), \
             patch.object(module, 'compile_model', return_value=model), \
             patch.object(module, 'correspondence', return_value=SimpleNamespace(arms=[])), \
             patch.object(module, 'search', return_value=searches) as solve, \
             patch.object(module, 'candidate', side_effect=build), \
             patch.object(module, 'describe_projection', return_value={'early': {}}), \
             patch.object(module, 'priority', return_value=0), patch.object(module, 'shape', id), \
             patch('netlist2schematic.flow.aesthetic_flow._clean_primary_results', side_effect=clean):
            batch = module.prepare(self.api, None, None, self.options, 'safe', 5, 'strict',
                                   lambda _: {}, budget, parent=parent, recovery=recovery)
        solve.assert_called_once()
        return parent, batch, allocations

    def test_preserve_verified_shortlist_if_only_last_board_retains_the_core(self):
        parent, batch, allocations = self._exhaust_shared_cleanup()
        self.assertEqual(len(batch.options), 4)
        self.assertEqual(batch.report['unpolished_shortlist'], 1)
        self.assertEqual(allocations[-1], 0)
        last = batch.options[-1][1]
        module = 'netlist2schematic.plugins.composition.choose.'
        with patch(module+'describe_projection', return_value={'early': {}}), \
             patch(module+'choose', return_value='improved'), \
             patch(module+'protect', side_effect=lambda m, old, pl, *args:
                   [] if pl is last[1] else [{'reason': 'split_fan'}]):
            check = Mock(return_value=dict(status='valid'))
            winner, _, _ = compare(parent, {}, self.api, None, None, self.options, 'off', 0,
                                   'strict', check, DiagramBudget(30), prepared=batch)
        self.assertIs(winner, last)
        check.assert_called_once_with(last)

    def test_shared_cleanup_still_respects_export_reserve_recovery_and_rollback(self):
        for settings in ({'recovery': True}, {'remaining': 12}, {'remaining': 0}):
            self.assertEqual(len(self._exhaust_shared_cleanup(**settings)[1].options), 3)
        with patch.dict(os.environ, {interior.FLAG: 'off'}):
            self.assertEqual(len(self._exhaust_shared_cleanup()[1].options), 3)

    def test_projections_share_search_budget_and_never_replay_direct_trials(self):
        batch = ProjectionBatch()
        first, second = self.pl, deepcopy(self.pl)
        one, two = (None, first), (None, second)
        batch.raw_poses = {id(first): one, id(second): two}
        batch.routing = self.api, None, None, self.options, 'off', 0, 'strict'
        budget = DiagramBudget(20)
        with patch.object(route_family, 'prepare') as generate, \
             patch.object(route_family, 'assess') as assess, \
             patch('netlist2schematic.plugins.composition.choose.perf_counter',
                   side_effect=[2., 2.62, 4., 4.38]):
            batch.allocate_channels(one, budget, 8.)
            batch.allocate_channels(one, budget, 8.)
            batch.allocate_channels(two, budget, 8.)
            self.assertEqual(generate.call_count, 2)
            self.assertEqual(assess.call_count, 2)
            self.assertAlmostEqual(generate.call_args_list[0].args[-1], 3.)
            self.assertAlmostEqual(generate.call_args_list[1].args[-1], 4.38)
            self.assertAlmostEqual(batch.channel_seconds, 0.)

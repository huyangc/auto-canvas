"""The bridge observes the real engine schedule, never selects in its place."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from candidate_schedule import Checkpoints
from engine_runner import run
from netlist2schematic.flow import candidate_pipeline, run_flow
from netlist2schematic.flow.diagram_budget import DiagramBudget
from netlist2schematic.routing.orthogonal_router import RoutingFailure


def failed(identifier):
    exc = RoutingFailure('Unrouted branch', dict(reason='no_path'))
    exc.retry_context = dict(candidate_id=identifier)
    exc.retry_options = SimpleNamespace(grid_step=2)
    return exc


class WebFlowTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.check = Mock()
        self.observer = Checkpoints(self.dir, {'source': {'sha256': 'abc'}},
                                    None, perf_counter() + 30, self.check)

    def test_repair_pose_is_detached_and_adaptive_budget_reaches_core(self):
        saved = []
        def observe(identifier, *, rows):
            saved.append((identifier, rows[0]['context'].pop('candidate_id')))

        def repair(rows, **kwargs):
            self.assertEqual(kwargs['layout_budget'], 'adaptive')
            self.assertEqual(rows[0]['context']['candidate_id'], '3')
            rows[0]['context']['candidate_id'] = 'repaired'
            return None, {}, rows

        with patch('netlist2schematic.recovery.primary_recovery.repair', side_effect=repair):
            result, _ = candidate_pipeline._run_one(
                '3', Mock(side_effect=failed('3')), budget=DiagramBudget(30), stages=[],
                check_source=self.check, normal_seconds=15, repair_seconds=4,
                rescue_seconds=0, spacing_seconds=0, spacing_scale=1.5,
                rescue_policy='off', fallback_policy='off', finishing_reserve=2,
                on_checkpoint=observe, layout_budget='adaptive')
        self.assertIsNone(result)
        self.assertEqual(saved, [('3', '3'), ('3', 'repaired')])

    def test_progress_does_not_publish_unverified_or_foreign_candidates(self):
        invalid = (None, [], {}, {}, {}, ([], {}, {'valid': False}))
        with self.assertRaisesRegex(ValueError, 'Unverified'):
            self.observer('2', result=invalid)
        self.observer('4', result=invalid)
        self.observer('1', result=invalid)
        with patch('candidate_schedule.make_draft') as draft:
            self.observer('3', rows=[dict(candidate_id='2', context={})])
            draft.assert_not_called()
        self.assertEqual(list(self.dir.iterdir()), [])

    def test_limited_draft_failures_do_not_abort_engine_search(self):
        rows = [dict(candidate_id='2', context={})] * 8
        with patch('candidate_schedule.make_draft', side_effect=failed('2')) as draft:
            self.observer('2', rows=rows)
            self.assertEqual(draft.call_count, 4)
            self.observer.deadline = 0
            self.observer('2', rows=rows)
            self.assertEqual(draft.call_count, 4)
        self.assertFalse(list(self.dir.iterdir()))

    def test_reserve_stops_capture_but_not_the_final_decision(self):
        self.observer.reserve_finish(0)
        self.observer.reserve_finish(30)
        with patch('candidate_schedule.make_draft') as draft, patch('candidate_schedule.export_context') as export:
            self.observer('2', rows=[dict(candidate_id='2', context={})])
            self.observer('3', result=(None, [], {}, {}, {}, ([], {}, {'valid': True})))
            draft.assert_not_called()
            export.assert_not_called()
        self.observer.selected('3')
        self.assertEqual([p.name for p in self.dir.iterdir()], ['flow-selection.json'])

    def test_complete_checkpoint_survives_stale_or_partial_replacement(self):
        complete = dict(selected_candidate='2', validation={'geometry_valid': True},
                        result_kind='complete', metrics=dict(bends=5, crossings=1, wirelength=123))
        self.observer.write('2', complete)
        self.observer.write('2', {**complete, 'metrics': dict(complete['metrics'], bends=7)})
        self.check.side_effect = ValueError('Source changed')
        with self.assertRaisesRegex(ValueError, 'Source changed'):
            self.observer.write('2', complete)
        saved = json.loads((self.dir / 'candidate-2-wire-plan.json').read_text())
        self.assertEqual(saved['metrics']['bends'], 5)

    def test_draft_survives_a_complete_checkpoint_for_the_same_candidate(self):
        item = dict(selected_candidate='2', validation={'geometry_valid': True})
        self.observer.write('2', dict(item, result_kind='editable_draft'))
        self.observer.write('2', dict(item, result_kind='complete'))
        for suffix, kind in [('-draft', 'editable_draft'), ('', 'complete')]:
            path = self.dir / f'candidate-2{suffix}-wire-plan.json'
            self.assertEqual(json.loads(path.read_text())['result_kind'], kind)

    def test_selection_survives_a_presentation_failure(self):
        args = self.setup_flow()
        def interrupted(source, **kwargs):
            kwargs['on_checkpoint'].selected('4')
            raise TimeoutError('render interrupted')
        with patch.object(run_flow, 'run', side_effect=interrupted):
            with self.assertRaises(TimeoutError):
                run(args)
        self.assertEqual(json.loads((args.out_dir / 'flow-selection.json').read_text()),
                         dict(selected_candidate='4', source_hash='abc'))
        self.assertFalse((args.out_dir / 'flow-winner.json').exists())

    def setup_flow(self):
        import sys
        self.addCleanup(setattr, sys, 'path', sys.path.copy())
        for name in ('configure_resources', 'load_local'):
            mocked = patch('netlist2schematic.common.sa_common.' + name)
            mocked.start()
            self.addCleanup(mocked.stop)
        (self.dir / 'analog-canvas-main/packages/components/definitions').mkdir(parents=True)
        (self.dir / 'layout-input.cir').write_text('* test')
        profile = self.dir / 'profile.json'
        profile.write_text('{"source":{"sha256":"abc"}}')
        return SimpleNamespace(engine_root=self.dir, out_dir=self.dir / 'out', profile=profile,
                               seed=987, iterations=200, seconds=80, layout_budget='adaptive')

    def test_runner_delegates_once_and_uses_final_choice_even_with_worse_wire_metrics(self):
        args = self.setup_flow()
        def core(source, **kwargs):
            self.assertEqual(source, args.engine_root / 'layout-input.cir')
            self.assertEqual(kwargs['seed'], args.seed)
            self.assertEqual(kwargs['iterations'], args.iterations)
            self.assertEqual(kwargs['layout_budget'], 'adaptive')
            self.assertNotIn('formal_output', kwargs)
            self.assertNotIn('candidate_id', kwargs)
            self.assertGreater(kwargs['time_seconds'], 0)
            self.assertLessEqual(kwargs['time_seconds'], args.seconds)
            kwargs['on_checkpoint'].write('2', dict(selected_candidate='2',
                result_kind='complete', validation={'geometry_valid': True},
                metrics=dict(bends=0, crossings=0, wirelength=100)))
            return {'candidate_pipeline': dict(candidate_order=['2', '3', '4'],
                    selected_candidate='4', version='test', candidates=[])}
        with patch.object(run_flow, 'run', side_effect=core) as wrapped, \
             patch('engine_export.export_saved', return_value=dict(
                 selected_candidate='4', validation={'valid': True},
                 metrics=dict(bends=1, crossings=0, wirelength=200))):
            run(args)
        wrapped.assert_called_once()
        summary = json.loads((args.out_dir / 'editable-engine-report.json').read_text())
        self.assertEqual(summary['selected_candidate'], '4')
        self.assertEqual(Path(summary['wire_plan']).name, 'flow-winner.json')

    def test_source_change_or_power_failure_cannot_become_draft(self):
        args = self.setup_flow()
        with patch.object(run_flow, 'run', side_effect=RoutingFailure(
                'Power failure', {'reason': 'power_connections'})):
            with self.assertRaisesRegex(RoutingFailure, 'Power failure'):
                run(args)
        def changed(source, **kwargs):
            source.write_text('* changed')
            kwargs['on_checkpoint']('2', rows=[])
        with patch.object(run_flow, 'run', side_effect=changed):
            with self.assertRaisesRegex(ValueError, 'input changed'):
                run(args)
        self.assertFalse((args.out_dir / 'flow-winner.json').exists())


if __name__ == '__main__':
    unittest.main()

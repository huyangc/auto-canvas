"""Presentation feasibility may filter a winner; it never reroutes a candidate."""
from contextlib import contextmanager, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from netlist2schematic.flow.diagram_budget import DiagramBudget
from netlist2schematic.flow.presentation_eligibility import FLAG, checker, choose
from tests import test_candidate_pipeline as pipeline_tests


class PresentationEligibilityTests(unittest.TestCase):
    def test_only_optional_export_is_bounded_by_the_full_drawing_reserve(self):
        from netlist2schematic.flow.finish_corridor import EXPORT_RESERVE
        with patch('netlist2schematic.flow.candidate_state.snapshot', return_value={}), \
                patch('netlist2schematic.flow.corridor_check.verify',
                      side_effect=TimeoutError) as attempt:
            checked = checker(Path('unread.cir'), None, None, 7,
                              DiagramBudget(EXPORT_RESERVE+1, clock=lambda: 0.), 'auto', 'hash')
            result = checked.for_corridor((None,) * 8 + ('2',))
        self.assertEqual(attempt.call_args.args[-1], 1.)
        self.assertEqual(result['status'], 'not_checked')
        self.assertEqual(result['reason'], 'formal_check_timeout')

    def test_timeout_kills_and_reaps_the_optional_exporter(self):
        from netlist2schematic.flow import corridor_check as task
        with patch.object(task.subprocess, 'Popen') as launch:
            worker = launch.return_value.__enter__.return_value
            worker.wait.side_effect = [task.subprocess.TimeoutExpired('render', .2), 1]
            with self.assertRaises(TimeoutError):
                task.verify(Path('snapshot'), 'auto', 'Schematic', .3)
            worker.kill.assert_called_once()
            self.assertEqual(worker.wait.call_count, 2)
            self.assertLessEqual(worker.wait.call_args_list[0].kwargs['timeout'], .2)
        with patch.object(task.subprocess, 'Popen') as launch:
            with self.assertRaises(TimeoutError):
                task.verify(Path('snapshot'), 'auto', 'Schematic', .05)
            launch.assert_not_called()

    def test_structural_exclusion_survives_filtered_selection(self):
        rows = [(None,) * 8 + (name,) for name in ('excluded', 'winner')]
        def select(options):
            excluded = [r[8] for r in options if r[8] == 'excluded']
            return next(r for r in options if r[8] != 'excluded'), dict(structure_excluded_candidates=excluded)
        winner, report = choose(rows, select, lambda row: dict(status='valid'))
        self.assertEqual(winner[8], 'winner')
        self.assertEqual(report['structure_excluded_candidates'], ['excluded'])

    def test_unavailable_temporary_storage_keeps_native_publication_eligible(self):
        for target in ('netlist2schematic.flow.presentation_eligibility.tempfile.TemporaryDirectory',
                       'netlist2schematic.common.sa_common.write_json'):
            with self.subTest(target=target), patch(target, side_effect=OSError('no temporary storage')), \
                    patch('netlist2schematic.flow.candidate_state.snapshot', return_value={}), \
                    patch('netlist2schematic.plugins.formal_output.formal_output.generate',
                          side_effect=AssertionError('No export without a snapshot')):
                check = checker(Path('unread.cir'), None, None, 7, DiagramBudget(30), 'off', 'hash')
                result = check((None,) * 8 + ('2',))
            self.assertEqual(result['status'], 'not_checked')
            self.assertEqual(result['reason'], 'temporary_snapshot_unavailable')

    def test_snapshot_time_is_subtracted_before_export_admission(self):
        clock = [0.]
        budget = DiagramBudget(4, clock=lambda: clock[0])
        def slow_write(*args):
            clock[0] = 2.
        with patch('netlist2schematic.flow.candidate_state.snapshot', return_value={}), \
                patch('netlist2schematic.common.sa_common.write_json', side_effect=slow_write), \
                patch('netlist2schematic.plugins.formal_output.formal_output.generate',
                      side_effect=AssertionError('Publication reserve must remain')):
            result = checker(Path('unread.cir'), None, None, 7, budget, 'off', 'hash')((None,) * 8 + ('2',))
        self.assertEqual(result['status'], 'not_checked')
        self.assertEqual(result['reason'], 'final_publication_reserve')

    def test_temporary_export_or_cleanup_error_is_unknown_not_native_failure(self):
        original_directory = tempfile.TemporaryDirectory

        @contextmanager
        def cleanup_error(**kwargs):
            with original_directory(**kwargs) as directory:
                yield directory
            raise OSError('temporary cleanup unavailable')

        for failure in ('export', 'cleanup'):
            with self.subTest(failure=failure), \
                    patch('netlist2schematic.flow.candidate_state.snapshot', return_value={}), \
                    patch('netlist2schematic.flow.presentation_eligibility.tempfile.TemporaryDirectory',
                          side_effect=cleanup_error if failure == 'cleanup' else original_directory), \
                    patch('netlist2schematic.plugins.formal_output.formal_output.generate',
                          side_effect=OSError('temporary export unavailable') if failure == 'export' else None):
                result = checker(Path('unread.cir'), None, None, 7,
                                 DiagramBudget(30), 'off', 'hash')((None,) * 8 + ('2',))
            self.assertEqual(result['status'], 'not_checked')
            self.assertEqual(result['reason'], 'temporary_snapshot_unavailable')

    def schedule(self, check):
        fixture = pipeline_tests.IndependentCandidateTests()
        fixture.setUp()
        fixture.controls['2', 'normal'] = pipeline_tests.result('2', bends=3)
        fixture.controls['3', 'normal'] = pipeline_tests.result('3', bends=2)
        output, _ = fixture.run_schedule(presentation_check=check)
        self.assertEqual([(i,s) for i,s,_,_ in fixture.events], [('2','normal'),('3','normal')])
        return output[4]

    def test_valid_preferred_candidate_keeps_original_order(self):
        seen = []
        def check(row):
            seen.append(row[8]); return dict(status='valid')
        data = self.schedule(check)
        self.assertEqual(seen, ['3'])
        self.assertEqual(data['quality']['selected_candidate'], '3')

    def test_failed_presentation_uses_another_same_run_valid_candidate(self):
        seen = []
        def check(row):
            seen.append(row[8])
            return dict(status='failed' if row[8]=='3' else 'valid', reason='label_slot')
        data = self.schedule(check)
        self.assertEqual(seen, ['3','2'])
        self.assertEqual(data['quality']['selected_candidate'], '2')
        records = data['candidate_pipeline']['candidates']
        self.assertTrue(all(r['status']=='valid' for r in records))
        self.assertEqual(records[1]['presentation_validation']['status'], 'failed')

    def test_all_failed_or_unchecked_is_never_a_certified_presentation(self):
        for status, expected in [('failed','no_verified_presentation'),('not_checked','not_checked')]:
            with self.subTest(status=status):
                data = self.schedule(lambda row: dict(status=status))
                detail = data['quality']['routing_selection']['presentation_eligibility']
                self.assertEqual(data['quality']['selected_candidate'], '3')
                self.assertEqual(detail['stop_reason'], expected)
                self.assertTrue(detail['final_independent_export_required'])

    def test_budget_reserve_skips_before_snapshot_or_file_io(self):
        clock = [0.]
        budget = DiagramBudget(3, clock=lambda: clock[0])
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp)/'not-created'
            check = checker(Path(tmp)/'missing.cir', None, None, 7, budget, 'auto', 'hash')
            self.assertEqual(check(None)['status'], 'not_checked')
            self.assertFalse(destination.exists())

    def test_real_flow_export_checker_does_not_add_routing_or_change_native_geometry(self):
        from netlist2schematic.flow import run_flow
        from netlist2schematic.routing import orthogonal_router
        root = Path(__file__).resolve().parents[1]
        source = root/'analog-canvas-main/netlists/native-rc-filters/circuit.spi'
        # Isolate the export check. Disabling it also disables automatic composition.
        options = dict(iterations=0, seed=123, simplify_routes='off', formal_output='auto',
                       formal_power_rails='off', composition='off', time_seconds=20, quality_seconds=5,
                       repair_seconds=0, rescue_seconds=0, spacing_seconds=0)
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(StringIO()):
            with patch.dict('os.environ', {FLAG:'off'}), \
                    patch.object(orthogonal_router, 'route_scene', wraps=orthogonal_router.route_scene) as router:
                before = run_flow.run(source, out_dir=Path(tmp)/'before', **options)
                calls = router.call_count
            with patch.dict('os.environ', {FLAG:'verify'}), \
                    patch.object(orthogonal_router, 'route_scene', wraps=orthogonal_router.route_scene) as router:
                after = run_flow.run(source, out_dir=Path(tmp)/'after', **options)
                self.assertEqual(router.call_count, calls)
            for key in ('placement','routes','metrics','layout_grid'):
                self.assertEqual(before.get(key), after.get(key), key)
            detail = after['quality']['routing_selection']['presentation_eligibility']
            self.assertEqual(detail['stop_reason'], 'valid')
            delivery = json.loads((Path(tmp)/'after/flow-result.json').read_text(encoding='utf8'))
            self.assertEqual(delivery['display']['status'], 'valid')
            self.assertFalse(list((Path(tmp)/'after').glob('.candidate-presentation-*')))


if __name__ == '__main__':
    unittest.main()

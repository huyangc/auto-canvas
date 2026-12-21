"""Candidate evidence comes from the real run; export never searches again."""
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from netlist2schematic.flow import run_flow
from netlist2schematic.flow.candidate_archive import CandidateArchive
from rsi_candidate_review import build_case, failure_label
from tests import test_candidate_pipeline as pipeline_tests


class ArchivePipelineTests(unittest.TestCase):
    def setUp(self):
        self.pipeline = pipeline_tests.IndependentCandidateTests()
        self.pipeline.setUp()

    def test_observer_sees_both_actual_candidates_and_final_selection(self):
        self.pipeline.controls['2', 'normal'] = pipeline_tests.result('2', bends=3)
        self.pipeline.controls['3', 'normal'] = pipeline_tests.result('3', bends=2)
        events = []
        class Recorder:
            def begin(self, identifier): events.append(('begin', identifier))
            def record(self, value, record): events.append(('candidate', deepcopy(record)))
            def complete(self, values, report): events.append(('complete', deepcopy(report)))
        selected, _ = self.pipeline.run_schedule(candidate_archive=Recorder())
        self.assertEqual([e[1] for e in events if e[0] == 'begin'], ['2', '3'])
        self.assertEqual(events[-1][1]['selected_candidate'], '3')
        self.assertEqual(selected[4]['candidate_pipeline']['selected_candidate'], '3')

    def test_failed_candidates_are_records_not_successful_pictures(self):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        completed = []
        class Recorder:
            def begin(self, identifier): pass
            def record(self, value, record):
                if value is not None: raise AssertionError('Unexpected successful candidate')
            def complete(self, values, report): completed.append((values, deepcopy(report)))
        with self.assertRaises(RoutingFailure):
            self.pipeline.run_schedule(candidate_archive=Recorder(), fallback_policy='off')
        self.assertEqual(completed[0][0], [])
        self.assertIsNone(completed[0][1]['selected_candidate'])
        self.assertEqual([r['status'] for r in completed[0][1]['candidates']], ['failed', 'failed'])

    def test_slow_archive_io_does_not_take_the_next_candidates_budget(self):
        self.pipeline.controls['2', 'normal'] = pipeline_tests.result('2', bends=3)
        self.pipeline.controls['3', 'normal'] = pipeline_tests.result('3', bends=2)
        plain, _ = self.pipeline.run_schedule(wall=260)
        expected_events = deepcopy(self.pipeline.events)
        self.pipeline.clock.now = 0.
        self.pipeline.events.clear()
        writes = []
        snapshots = []
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root/'input.cir'
            source.write_text('R1 a b 1k\n')
            archive = CandidateArchive(root/'archive', source, None, None, 7)
            original_write = archive._write

            def slow_write(name, data):
                writes.append(self.pipeline.clock.now)
                self.pipeline.clock.now += 30.
                return original_write(name, data)

            def snapshot(value, identifier, stage):
                snapshots.append(deepcopy(value[4]))
                return archive._write(identifier+'.json', dict(candidate=identifier, stage=stage))

            with patch.object(archive, '_write', side_effect=slow_write), \
                    patch.object(archive, '_snapshot', side_effect=snapshot):
                selected, budget = self.pipeline.run_schedule(wall=260, candidate_archive=archive)
                self.assertEqual(self.pipeline.events, expected_events)
                self.assertEqual(writes, [])
                self.assertFalse(archive.directory.exists())
                self.assertEqual(budget.snapshot()['elapsed_seconds'], 240.)
                self.assertEqual(selected[4]['candidate_pipeline']['selected_candidate'],
                                 plain[4]['candidate_pipeline']['selected_candidate'])
                selected[4]['publication_only_mutation'] = True
                archive.flush()
                self.assertTrue(all(at >= 240. for at in writes))
                self.assertTrue(all('publication_only_mutation' not in item for item in snapshots))
                count = len(writes)
                archive.flush()
                self.assertEqual(len(writes), count)


class CandidateArchiveEndToEndTests(unittest.TestCase):
    def test_archive_failure_keeps_routing_or_publication_failure_primary(self):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        source=ROOT/'analog-canvas-main/netlists/native-rc-filters/circuit.spi'
        for function, error in (('netlist2schematic.synthesis.engine.synthesize',
                                 RoutingFailure('synthesis failure', {})),
                                ('netlist2schematic.flow.candidate_pipeline.run_candidates',
                                 RoutingFailure('primary routing failure', {})),
                                ('netlist2schematic.flow.run_flow._finish',
                                 ValueError('primary publication failure'))):
            with self.subTest(function=function), tempfile.TemporaryDirectory() as tmp, \
                    redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as stderr:
                with patch(function, side_effect=error), \
                        patch.object(CandidateArchive, 'flush', side_effect=OSError('archive disk full')):
                    with self.assertRaises(type(error)) as raised:
                        run_flow.run(source,out_dir=Path(tmp),iterations=0,seed=123,
                            composition='off' if function.endswith('.run_candidates') else None,
                            fallback='off',local_rescue='off',
                            capture_candidates=True,simplify_routes='off',time_seconds=20)
                self.assertIs(raised.exception,error)
                self.assertIn('archive disk full',stderr.getvalue())

    def test_failed_display_uses_explicit_budget_diagnostics_not_elapsed_guess(self):
        timed = dict(status='failed', stages=[dict(status='failed', diagnostics=dict(reason='time_budget'))])
        geometric = dict(status='failed', stages=[dict(status='failed', elapsed_seconds=120,
            allocated_seconds=120, diagnostics=dict(reason='fixed_stub_conflict'))])
        self.assertIn('预算耗尽', failure_label(timed))
        self.assertNotIn('预算耗尽', failure_label(geometric))
        self.assertEqual(failure_label(dict(status='not_run')), '未执行')
        self.assertEqual(failure_label(dict(status='running')), '中断或未完成')
        self.assertEqual(failure_label(dict(status='failed', stages=[
            dict(status='skipped', reason='time_budget')])), '预算耗尽，未执行')

    def test_fallback_delivery_does_not_invent_primary_candidate_images(self):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        source = ROOT / 'analog-canvas-main/netlists/native-rc-filters/circuit.spi'
        normal = run_flow._normal_result

        def fail_primary(*args, **kwargs):
            if args[8] in ('2', '3'):
                raise RoutingFailure('Forced missing primary route', dict(reason='test_primary_failure'))
            return normal(*args, **kwargs)

        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            root = Path(tmp)
            with patch.object(run_flow, '_normal_result', side_effect=fail_primary):
                result = run_flow.run(source, out_dir=root/'captured', iterations=0, seed=123,
                    simplify_routes='off', formal_output='auto', time_seconds=20, quality_seconds=5,
                    repair_seconds=0, rescue_seconds=0, spacing_seconds=0, capture_candidates=True,
                    composition='off')
            self.assertEqual(result['candidate_pipeline']['selected_candidate'], '1')
            report = build_case(root/'captured/candidates/manifest.json', root/'review',
                                flow_result=root/'captured/flow-result.json')
            self.assertTrue(all(r['status']=='failed' for r in report['candidates'].values()))
            self.assertEqual(report['delivery']['selected_candidate'], '1')
            self.assertTrue(report['delivery']['same_native_geometry_as_selected'])

    def test_default_review_includes_actual_fourth_candidate(self):
        source = ROOT / 'analog-canvas-main/netlists/native-rc-filters/circuit.spi'
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            root = Path(tmp)
            run_flow.run(source, out_dir=root/'captured', iterations=0, seed=123,
                         simplify_routes='off', time_seconds=20, quality_seconds=5,
                         formal_power_rails='off', capture_candidates=True)
            archive = root/'captured/candidates/manifest.json'
            with patch('netlist2schematic.plugins.composition.choose.search',
                       side_effect=AssertionError('Review cannot propose a new layout')):
                report = build_case(archive, root/'review', flow_result=root/'captured/flow-result.json')
            self.assertEqual(set(report['candidates']), {'2', '3', '4'})
            self.assertEqual(report['candidates']['4']['status'], 'independently_valid')
            self.assertIn('候选4', (root/'review/index.html').read_text(encoding='utf8'))
            self.assertTrue(report['delivery']['same_native_geometry_as_selected'])

    def test_capture_preserves_output_and_export_revalidates_without_search(self):
        source = ROOT / 'analog-canvas-main/netlists/native-rc-filters/circuit.spi'
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            root = Path(tmp)
            options = dict(iterations=0, seed=123, simplify_routes='off', formal_output='auto',
                           formal_power_rails='off', composition='off',
                           time_seconds=20, quality_seconds=5, repair_seconds=0,
                           rescue_seconds=0, spacing_seconds=0)
            before = run_flow.run(source, out_dir=root/'ordinary', **options)
            original_write = CandidateArchive._write
            def after_delivery(archive, name, data):
                self.assertTrue((root/'captured/flow-result.json').is_file(),
                                'Evidence IO must follow budgeted formal rendering')
                return original_write(archive, name, data)
            with patch.object(CandidateArchive, '_write', after_delivery):
                after = run_flow.run(source, out_dir=root/'captured', capture_candidates=True, **options)
            for key in ('placement', 'routes', 'metrics', 'layout_grid'):
                self.assertEqual(before.get(key), after.get(key), key)
            manifest = root/'captured/candidates/manifest.json'
            archive = json.loads(manifest.read_text(encoding='utf-8'))
            self.assertTrue(archive['complete'])
            self.assertEqual(set(archive['snapshots']), {'2', '3'})
            self.assertEqual(archive['selected_candidate'], after['candidate_pipeline']['selected_candidate'])
            with self.assertRaisesRegex(ValueError, 'different request directory'):
                build_case(manifest, root/'wrong-winner', flow_result=root/'ordinary/flow-result.json')
            with patch('netlist2schematic.routing.orthogonal_router.route_scene',
                       side_effect=AssertionError('Review must not route')):
                report = build_case(manifest, root/'review',
                                    flow_result=root/'captured/flow-result.json')
            self.assertTrue(all(v['status'] == 'independently_valid' for v in report['candidates'].values()))
            self.assertEqual(report['display_policy']['power_rails'], 'off')
            self.assertEqual(report['display_policy_source'], 'same_request_delivery')
            for candidate in ('2', '3'):
                manifests = list((root/'review'/('candidate-'+candidate)).glob('*/*-formal.json'))
                self.assertEqual(len(manifests), 1)
                self.assertEqual(json.loads(manifests[0].read_text(encoding='utf-8'))['policy']['power_rails'], 'off')
            self.assertTrue((root/'review/index.html').is_file())
            from netlist2schematic.plugins.formal_output import formal_output
            render = formal_output.generate
            def one_presentation_failure(path, output, **kwargs):
                if Path(output).name == 'candidate-2':
                    raise ValueError('No nearby readable label position: fixture')
                return render(path, output, **kwargs)
            with patch.object(formal_output, 'generate', side_effect=one_presentation_failure), \
                    patch('netlist2schematic.routing.orthogonal_router.route_scene',
                          side_effect=AssertionError('Review must not route')):
                partial = build_case(manifest, root/'partial-review',
                                     flow_result=root/'captured/flow-result.json')
            failed = partial['candidates']['2']
            self.assertEqual(failed['status'], 'presentation_failed')
            self.assertTrue(failed['validation']['valid'])
            self.assertNotIn('formal_svg', failed)
            self.assertEqual(partial['candidates']['3']['status'], 'independently_valid')
            self.assertEqual(partial['delivery'], report['delivery'])
            self.assertIn('No nearby readable label position',
                          (root/'partial-review/index.html').read_text(encoding='utf8'))
            delivery_path = root/'captured/flow-result.json'
            delivery = json.loads(delivery_path.read_text(encoding='utf-8'))
            native_path = Path(delivery['native_placement'])
            original_native, original_delivery = native_path.read_bytes(), delivery_path.read_bytes()
            substituted = json.loads(original_native)
            substituted['candidate_pipeline'] = before['candidate_pipeline']
            try:
                from rsi_experiment import file_hash
                native_path.write_text(json.dumps(substituted), encoding='utf-8')
                delivery['native_sha256'] = file_hash(native_path)
                delivery_path.write_text(json.dumps(delivery), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, 'archived request identity'):
                    build_case(manifest, root/'substituted-request', flow_result=delivery_path)
            finally:
                native_path.write_bytes(original_native)
                delivery_path.write_bytes(original_delivery)
            altered = Path(archive['snapshots']['2']['path'])
            altered.write_text(altered.read_text(encoding='utf-8') + ' ', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'snapshot moved or changed'):
                build_case(manifest, root/'tampered-review')

    def test_archive_rejects_existing_directory_and_preserves_running_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); source = root/'input.cir'; source.write_text('R1 a b 1k\n')
            archive = CandidateArchive(root/'archive', source, None, None, 7)
            archive.begin('3')
            self.assertFalse((root/'archive').exists())
            # Graceful interruption can flush the observed in-memory state.
            # A hard kill before flush instead leaves no evidence, not a fake
            # "not_run" result for a candidate that might have started.
            archive.flush()
            saved = json.loads((root/'archive/manifest.json').read_text(encoding='utf-8'))
            self.assertFalse(saved['complete'])
            self.assertEqual(saved['candidates']['3']['status'], 'running')
            self.assertEqual(saved['candidates']['2']['status'], 'not_run')
            with self.assertRaises(FileExistsError):
                CandidateArchive(root/'archive', source, None, None, 7)


if __name__ == '__main__':
    unittest.main()

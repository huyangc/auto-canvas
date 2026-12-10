"""Interrupted exports may continue; completed failures must never disappear."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_experiment import file_hash, read, save
from rsi_layout_continuation import INTERRUPTED, assemble, records


class ContinuationTests(unittest.TestCase):
    def fixture(self, root):
        save(root/'protocol.json', dict(version='test'))
        plan = dict(cases=['E001', 'E002'], code_files={'runtime.py': 'frozen'},
                    environment={'strategy': 'on'}, production_defaults=False,
                    protocol_sha256=file_hash(root/'protocol.json'), candidate_capture=True)
        for label in ('first', 'continuation'):
            save(root/'runs'/label/'request-plan.json', plan)
        def request(label, tag, status):
            path = root/'runs'/label/tag/'attempt-01/experiment-record.json'
            record = dict(tag=tag, code_files=plan['code_files'],
                          experiment_env=plan['environment'], production_defaults=False,
                          started_unix=1. if label == 'first' else 2.,
                          status=status, exit_code=None if status == INTERRUPTED else 0)
            save(path, record)
            if status == INTERRUPTED:
                original = dict(record, status='running')
                save(path.with_name('interruption.json'), dict(original_record=original,
                     evidence='Observed process absent before incomplete delivery'))
            return path
        request('first', 'E001', 'failed')
        interrupted = request('first', 'E002', INTERRUPTED)
        request('continuation', 'E001', 'valid')
        request('continuation', 'E002', 'valid')
        return interrupted

    def test_reversing_request_order_cannot_hide_a_completed_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); self.fixture(root)
            with self.assertRaisesRegex(ValueError, 'chronological'):
                assemble(root, ['continuation', 'first'])

    def test_unverifiable_or_tied_timestamps_are_rejected(self):
        for started in (None, True, float('nan'), float('inf'), 1.):
            with self.subTest(started=started), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp); self.fixture(root)
                path = root/'runs/continuation/E001/attempt-01/experiment-record.json'
                record = read(path); record['started_unix'] = started; save(path, record)
                with self.assertRaisesRegex(ValueError, 'chronological'):
                    assemble(root, ['first', 'continuation'])

    def test_keeps_completed_failure_and_resumes_only_interrupted_case(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); self.fixture(root)
            roster = assemble(root, ['first', 'continuation'])
            save(root/'roster.json', roster)
            paths, loaded = records(root, root/'roster.json')
            self.assertEqual(read(paths['E001'])['status'], 'failed')
            self.assertEqual(read(paths['E002'])['status'], 'valid')
            self.assertEqual(len(loaded['interruptions']), 1)

    def test_wrong_runtime_flags_or_protocol_reject_even_before_pinning(self):
        for key, value in [('code_files', {}), ('environment', {}), ('protocol_sha256', 'changed')]:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp); self.fixture(root)
                path = root/'runs/continuation/request-plan.json'
                plan = read(path); plan[key] = value; save(path, plan)
                with self.assertRaises(ValueError): assemble(root, ['first', 'continuation'])

    def test_changed_evidence_missing_case_and_hidden_failure_reject(self):
        for mutation in ('hash', 'missing', 'replace_failure', 'false_interruption'):
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp); interrupted = self.fixture(root)
                roster = assemble(root, ['first', 'continuation'])
                if mutation == 'hash':
                    path = Path(roster['cases']['E001']['path'])
                    changed = read(path); changed['status'] = 'valid'; save(path, changed)
                elif mutation == 'missing':
                    del roster['cases']['E002']
                elif mutation == 'replace_failure':
                    path = root/'runs/continuation/E001/attempt-01/experiment-record.json'
                    roster['cases']['E001'] = dict(path=str(path), sha256=file_hash(path))
                else:
                    save(interrupted.with_name('flow-result.json'), {'success': True})
                save(root/'roster.json', roster)
                with self.assertRaises(ValueError): records(root, root/'roster.json')

    def test_unfinished_request_cannot_be_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); path = self.fixture(root)
            record = read(path); record['status'] = 'running'; save(path, record)
            with self.assertRaises(ValueError): assemble(root, ['first', 'continuation'])

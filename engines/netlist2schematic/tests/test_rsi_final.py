"""Keep final evaluation denominators and first outcomes immutable."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1]/'tools'
sys.path.insert(0, str(TOOLS))
import rsi_final as final


class FinalEvaluationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.engine = self.root/'engine'
        self.base = self.root/'baseline/engines/netlist2schematic'
        for engine in (self.engine, self.base):
            engine.mkdir(parents=True)
            (engine/'run_flow.py').write_text('# frozen\n', encoding='utf-8')
        final.save(self.root/'protocol.json', {'seconds':120, 'inputs':{
            'E001':{'size_bin':'small','sha256':'input1'},
            'E002':{'size_bin':'large','sha256':'input2'}}})
        final.save(self.root/'split.json', {'pilot':['E001'], 'holdout':['E002']})
        final.save(self.root/'measurement-relations-v2/manifest.json', {'frozen':True})
        self.cached = self.root/'runs/baseline-pilot/E001/attempt-01/experiment-record.json'
        final.save(self.cached, {'code_files':final.engine_files(self.base),
                                'source_sha256':'input1', 'status':'failed'})

    def test_freezes_failed_cache_and_unseen_holdout_without_replacement(self):
        plan = final.prepare(self.root, self.engine, 'commit')
        self.assertEqual(len(plan['cases']), 2)
        self.assertTrue(plan['cases'][0]['baseline']['cached'])
        self.assertEqual(plan['cases'][1]['subset'], 'holdout')
        self.assertFalse(plan['cases'][1]['baseline']['cached'])
        self.assertEqual(final.read(self.cached)['status'], 'failed')
        with self.assertRaisesRegex(ValueError, 'already frozen'):
            final.prepare(self.root, self.engine, 'other')

    def test_rejects_changed_runtime_before_any_request(self):
        final.prepare(self.root, self.engine, 'commit')
        (self.base/'run_flow.py').write_text('# modified\n', encoding='utf-8')
        with patch.object(final.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'runtime code changed'):
                final.execute(self.root)
            run.assert_not_called()

    def test_interrupted_request_is_not_silently_retried(self):
        plan = final.prepare(self.root, self.engine, 'commit')
        final.save(plan['cases'][0]['current']['record'],
                   {'code_files':final.engine_files(self.engine), 'status':'running'})
        with patch.object(final.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'Interrupted request'):
                final.execute(self.root)
            self.assertEqual(run.call_count, 1)  # Cached baseline independent audit only.

    def test_changed_cached_result_is_rejected_not_overwritten(self):
        final.prepare(self.root, self.engine, 'commit')
        record = final.read(self.cached)
        record['status'] = 'success'
        final.save(self.cached, record)
        with patch.object(final.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'Cached record changed'):
                final.execute(self.root)
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()

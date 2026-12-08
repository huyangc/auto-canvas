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
        inputs={}
        for tag, size in [('E001','small'),('E002','large')]:
            source=self.root/(tag+'.cir')
            source.write_text('* source\n',encoding='utf-8')
            inputs[tag]={'size_bin':size,'sha256':final.file_hash(source),'source':str(source),'cell':None}
        final.save(self.root/'split.json', {'pilot':['E001'], 'holdout':['E002'], 'development':['E001']})
        final.save(self.root/'protocol.json', {'seconds':120,'parameters':['--time-seconds','120'],
                   'code_files':final.engine_files(self.base),'inputs':inputs,
                   'split_sha256':final.file_hash(self.root/'split.json')})
        final.save(self.root/'measurement-relations-v2/manifest.json', {'frozen':True})
        self.cached = self.root/'runs/baseline-pilot/E001/attempt-01/experiment-record.json'
        code=final.engine_files(self.base)
        final.save(self.cached, {'code_files':code,'tag':'E001','label':'baseline-pilot','attempt':1,
                    'source_sha256':inputs['E001']['sha256'], 'status':'failed', 'output':str(self.cached.parent),
                    'signature':final.digest({'code':code,'protocol':final.file_hash(self.root/'protocol.json')}),
                    'command':[sys.executable,'-X','utf8','-B','-u',str(self.base/'run_flow.py'),inputs['E001']['source'],
                               '--time-seconds','120','--out-dir',str(self.cached.parent)]})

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

    def test_wrong_current_flags_cannot_be_reused_with_same_code(self):
        plan=final.prepare(self.root,self.engine,'commit')
        entry=plan['cases'][0]
        record=final.read(self.cached)
        record.update(code_files=final.engine_files(self.engine), label='final-current',
                      output=str(Path(entry['current']['record']).parent),
                      experiment_env={'NETLIST2SCHEMATIC_RSI_RECOVERY':'off','NETLIST2SCHEMATIC_RSI_POWER':'off'})
        with self.assertRaisesRegex(ValueError,'configuration mismatch'):
            final.validate_record(plan,entry,'current',final.read(self.root/'protocol.json'),record)

    def test_modern_cached_record_is_hash_bound_during_direct_summary_validation(self):
        record = final.read(self.cached)
        env = {'NETLIST2SCHEMATIC_RSI_RECOVERY':'off', 'NETLIST2SCHEMATIC_RSI_POWER':'off'}
        record['experiment_env'] = env
        record['signature'] = final.digest({'code':record['code_files'],
            'protocol':final.file_hash(self.root/'protocol.json'), 'environment':env})
        final.save(self.cached, record)
        plan = final.prepare(self.root, self.engine, 'commit')
        final.validate_record(plan, plan['cases'][0], 'baseline', final.read(self.root/'protocol.json'), record)
        record['total_seconds'] = .001
        final.save(self.cached, record)
        with self.assertRaisesRegex(ValueError, 'Cached record changed'):
            final.validate_record(plan, plan['cases'][0], 'baseline', final.read(self.root/'protocol.json'), record)

    def test_reserved_first_attempt_without_record_does_not_launch_attempt_two(self):
        plan = final.prepare(self.root, self.engine, 'commit')
        Path(plan['cases'][0]['current']['record']).parent.mkdir(parents=True)
        with patch.object(final.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'Reserved first attempt'):
                final.execute(self.root)
            self.assertEqual(run.call_count, 1)  # Only the cached baseline audit.
            self.assertNotIn('run', run.call_args.args[0])

    def test_changed_budget_is_rejected_even_with_valid_signature(self):
        plan=final.prepare(self.root,self.engine,'commit')
        record=final.read(self.cached)
        record['command'][-3]='999'
        # Legacy cache hash is intentionally updated here to reach command
        # validation; a real frozen cache also fails its earlier hash guard.
        final.save(self.cached,record)
        plan['cases'][0]['baseline']['cache_sha256']=final.file_hash(self.cached)
        with self.assertRaisesRegex(ValueError,'command mismatch'):
            final.validate_record(plan,plan['cases'][0],'baseline',final.read(self.root/'protocol.json'),record)

    def test_edited_roster_is_rejected_before_progress_can_be_rebound(self):
        plan=final.prepare(self.root,self.engine,'commit')
        final.save(self.root/'final-progress.json',{'plan_sha256':final.file_hash(self.root/'final-plan.json')})
        plan['cases'].pop()
        final.save(self.root/'final-plan.json',plan)
        with patch.object(final.subprocess,'run') as run:
            with self.assertRaisesRegex(ValueError,'Frozen final scope'):
                final.execute(self.root)
            run.assert_not_called()
        (self.root/'final-progress.json').unlink()
        with self.assertRaisesRegex(ValueError,'case roster'):
            final.execute(self.root)


if __name__ == '__main__':
    unittest.main()

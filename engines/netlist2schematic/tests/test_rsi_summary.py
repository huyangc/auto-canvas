import sys
from pathlib import Path
import unittest
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_summary import internal_budget_failure, percentile, stats, verified_scope
from rsi_experiment import file_hash,save


def row(seconds, state='valid', stage='normal', status='complete'):
    return {'total_seconds':seconds, 'audit':{'status':state},
            'status':status, 'routing_stage':stage}


class SummaryTests(unittest.TestCase):
    def test_failed_time_and_bus_stay_in_denominator_not_success_speed(self):
        result=stats([
            {'baseline':row(10), 'current':row(8), 'svg_identical':True},
            {'baseline':row(120,'not_generated',status='timeout'),
             'current':row(50,stage='bus_fallback'), 'svg_identical':False},
            {'baseline':row(20), 'current':row(2,'invalid',status='failed'), 'svg_identical':False}])
        self.assertEqual(result['requests'],3)
        self.assertEqual(result['baseline']['total_request_seconds'],150)
        self.assertEqual(result['current']['total_request_seconds'],60)
        self.assertEqual(result['current']['ordinary_success'],1)
        self.assertEqual(result['current']['bus_success'],1)
        self.assertEqual(result['current']['matched_p50_seconds'],8)
        self.assertEqual(result['baseline']['matched_p50_seconds'],10)
        self.assertEqual(result['current']['first_legal_observation_count'],0)

    def test_empty_times_are_unknown_not_zero(self):
        self.assertIsNone(percentile([], .9))
        self.assertEqual(percentile([10,20],.9),19)

    def test_internal_budget_failure_is_not_an_outer_timeout_or_valid_result(self):
        item=row(110,'not_generated',status='failed')
        item['failure']={'diagnostics':{'stages':[{'diagnostics':{'reason':'time_budget'}}]}}
        self.assertTrue(internal_budget_failure(item))
        item['status']='timeout'
        self.assertFalse(internal_budget_failure(item))
        item['status']='complete'
        item['audit']['status']='valid'
        self.assertFalse(internal_budget_failure(item))

    def test_changed_decision_or_standard_is_rejected_before_import(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            standard,decision=root/'standard.json',root/'decision.py'
            standard.write_text('{}',encoding='utf-8')
            decision.write_text('# frozen',encoding='utf-8')
            save(root/'split.json',{'development':[],'holdout':[]})
            save(root/'protocol.json',{'evaluator':str(standard),'inputs':{},'code_files':{},'resources':{},
                                      'split_sha256':file_hash(root/'split.json')})
            manifest=root/'measurement-relations-v2/manifest.json'
            save(manifest,{'evaluator_files':{str(p):file_hash(p) for p in (standard,decision)}})
            save(root/'final-plan.json',{'protocol_sha256':file_hash(root/'protocol.json'),
                                        'measurement_manifest_sha256':file_hash(manifest),
                                        'cases':[],'baseline_engine':str(root/'baseline')})
            verified_scope(root)
            decision.write_text('raise Exception("must never execute")',encoding='utf-8')
            with self.assertRaisesRegex(ValueError,'Frozen evaluator changed'):
                verified_scope(root)


if __name__ == '__main__':
    unittest.main()

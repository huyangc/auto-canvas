"""Only reuse an exact frozen baseline request, including failed requests."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_experiment import save, file_hash
from rsi_layout_panel import baseline_records, presentation_selection_note, verify_plan_record


class BaselineRosterTests(unittest.TestCase):
    def test_panel_distinguishes_verified_unknown_and_failed_selection(self):
        checks = [dict(candidate_id='3', status='failed')]
        for status, expected in [('valid', '预检通过'), ('not_checked', '资格仍未知'),
                                 ('no_verified_presentation', '不代表正式交付成功')]:
            with self.subTest(status=status):
                note = presentation_selection_note(dict(checks=checks, stop_reason=status))
                self.assertIn('候选3', note)
                self.assertIn(expected, note)
                if status != 'valid':
                    self.assertNotIn('预检通过', note)

    def test_label_mode_binds_code_strategy_and_defaults_before_audit(self):
        plan = dict(cases=['E001'], code_files={'runtime.py':'frozen'},
                    production_defaults=False, environment={'strategy':'enabled'})
        record = dict(tag='E001', code_files=plan['code_files'],
                      production_defaults=False, experiment_env=plan['environment'], status='failed')
        verify_plan_record(record, plan, 'E001')
        for key, value in [('tag','E002'), ('code_files',{}),
                           ('production_defaults',True), ('experiment_env',{})]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify_plan_record(dict(record, **{key:value}), plan, 'E001')

    def fixture(self, root):
        save(root/'protocol.json',dict(version='test'))
        record=dict(tag='E001',code_files={'runtime.py':'frozen'},production_defaults=True,
                    status='timed_out')
        path=root/'request.json';save(path,record)
        roster=dict(version='layout-baseline-roster-v1',protocol_sha256=file_hash(root/'protocol.json'),
                    code_files=record['code_files'],cases={'E001':dict(record=str(path),record_sha256=file_hash(path))})
        save(root/'roster.json',roster)
        return path,record,roster

    def test_identical_failed_request_is_kept_in_roster(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);path,_,_=self.fixture(root)
            self.assertEqual(baseline_records(root,root/'roster.json',['E001']),{'E001':path})

    def test_changed_request_and_wrong_runtime_or_case_fail(self):
        for key,value,repin in [('status','success',False),('tag','E002',True),
                              ('production_defaults',False,True),('code_files',{},True)]:
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);path,record,roster=self.fixture(root)
                record[key]=value;save(path,record)
                if repin:
                    roster['cases']['E001']['record_sha256']=file_hash(path)
                    save(root/'roster.json',roster)
                with self.assertRaises(ValueError):baseline_records(root,root/'roster.json',['E001'])

    def test_different_protocol_cannot_reuse_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root)
            save(root/'protocol.json',dict(version='changed'))
            with self.assertRaises(ValueError):baseline_records(root,root/'roster.json',['E001'])

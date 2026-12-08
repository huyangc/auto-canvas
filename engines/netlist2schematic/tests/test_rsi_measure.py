import importlib.util
from pathlib import Path
import sys
import tempfile
from copy import deepcopy
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from rsi_measure import (AUDIT_VERSION, canonical_dependencies, checked_audit, delivery_binding,
                         first_legal_timing, save_audit, validator_identity, verify_saved_request, verify_validator)
from rsi_experiment import engine_files, resources
from rsi_experiment import file_hash, save


class ResourceRelocationTests(unittest.TestCase):
    def test_only_identical_engine_relative_resources_relocate(self):
        a, b = Path('/frozen/engine').resolve(), Path('/trial/engine').resolve()
        source = {'input.cir':'source_hash'}
        expected = {'source_files':source, 'resource_files':{str(a/'symbol-geometry.json'):'hash'}}
        actual = {'source_files':source, 'resource_files':{str(b/'symbol-geometry.json'):'hash'}}
        self.assertEqual(canonical_dependencies(expected, [a,b]), canonical_dependencies(actual, [a,b]))
        actual['resource_files'][str(b/'symbol-geometry.json')] = 'changed'
        self.assertNotEqual(canonical_dependencies(expected, [a,b]), canonical_dependencies(actual, [a,b]))

    def test_unknown_root_or_renamed_resource_cannot_match_by_hash_alone(self):
        a, b = Path('/frozen/engine').resolve(), Path('/trial/engine').resolve()
        base = {'source_files':{}, 'resource_files':{str(a/'symbol-geometry.json'):'hash'}}
        for path in (b/'renamed.json', Path('/untrusted/engine/symbol-geometry.json').resolve()):
            candidate = {'source_files':{}, 'resource_files':{str(path):'hash'}}
            self.assertNotEqual(canonical_dependencies(base, [a,b]), canonical_dependencies(candidate, [a,b]))


class DeliveryEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        native,svg=self.root/'native.json',self.root/'formal.svg'
        native.write_text('{}',encoding='utf-8')
        svg.write_text('<svg/>',encoding='utf-8')
        formal={'original_placement':str(native),'original_file_sha256':file_hash(native),'svg_sha256':file_hash(svg)}
        save(self.root/'formal.json',formal)
        flow={'native_placement':str(native),'native_sha256':file_hash(native),'native_valid':True,
              'display':{'status':'valid','primary_svg':str(svg),'record':str(self.root/'formal.json'),'svg_sha256':file_hash(svg)}}
        save(self.root/'flow-result.json',flow)
        self.record={'status':'complete_artifacts_pending_independent_audit','exit_code':0,'placement':str(native),
                     'formal_svg':str(svg),'flow_result':flow,'output':str(self.root)}

    def test_modified_native_cannot_borrow_old_formal_drawing(self):
        self.assertIsNotNone(delivery_binding(self.record))
        Path(self.record['placement']).write_text('{"moved":true}',encoding='utf-8')
        with self.assertRaisesRegex(ValueError,'not the one used'):
            delivery_binding(self.record)

    def test_failure_with_existing_files_never_becomes_success(self):
        for state,code in [('timeout',124),('failed',1),('exited',0)]:
            record=deepcopy(self.record)
            record.update(status=state,exit_code=code)
            self.assertIsNone(delivery_binding(record))

    def test_recorded_flow_and_svg_hashes_must_match(self):
        self.record['flow_result']['native_sha256']='changed'
        with self.assertRaisesRegex(ValueError,'Delivery record changed'):
            delivery_binding(self.record)

    def test_reaudit_keeps_exact_prior_evidence(self):
        target=self.root/'independent-audit.json'
        old=b'{"status":"old"}\r\n'
        target.write_bytes(old)
        old_hash=file_hash(target)
        save_audit(target,{'status':'new'})
        self.assertEqual((self.root/'audit-history'/(old_hash+'.json')).read_bytes(),old)

    def test_stale_audit_cannot_count_replaced_svg_as_success(self):
        path=self.root/'experiment-record.json'
        save(path,self.record)
        protocol={'code_files':{},'resources':{}}
        audit={'status':'valid','audit_version':AUDIT_VERSION,'record_sha256':file_hash(path),
               'validator_identity':validator_identity(protocol),
               'delivery_sha256':file_hash(self.root/'flow-result.json'),
               'native_sha256':file_hash(self.record['placement']),
               'formal_svg_sha256':file_hash(self.record['formal_svg']),
               'formal_record_sha256':file_hash(self.root/'formal.json')}
        self.assertEqual(checked_audit(path,self.record,audit,protocol)['status'],'valid')
        Path(self.record['formal_svg']).write_text('<svg changed="true"/>',encoding='utf-8')
        self.assertEqual(checked_audit(path,self.record,audit,protocol)['status'],'pending')

    def test_validator_change_rejected_before_import(self):
        code=self.root/'run_flow.py'
        code.write_text('# frozen',encoding='utf-8')
        protocol={'code_files':engine_files(self.root),'resources':resources(self.root)}
        verify_validator(self.root,protocol)
        code.write_text('raise AssertionError("must not import")',encoding='utf-8')
        with self.assertRaisesRegex(ValueError,'validator differs'):
            verify_validator(self.root,protocol)

    def test_wrong_cell_cannot_borrow_the_same_netlist_file(self):
        record={'tag':'E','supplement':None}
        with self.assertRaisesRegex(ValueError,'Delivered cell'):
            verify_saved_request({'source_cell':'other'},record,{'inputs':{'E':{'cell':'dut'}}})

    def test_earlier_recovery_makes_later_normal_time_unknown(self):
        record={'first_legal_observed_seconds':40,'candidate_pipeline':{'candidates':[
            {'stages':[{'stage':'normal','status':'failed'},{'stage':'primary_repair','status':'valid'}]},
            {'stages':[{'stage':'normal','status':'valid'}]}]}}
        self.assertIsNone(first_legal_timing(record)['seconds'])
        record['candidate_pipeline']['candidates'][0]['stages'][1]['status']='failed'
        self.assertEqual(first_legal_timing(record)['seconds'],40)


if __name__ == '__main__':
    unittest.main()

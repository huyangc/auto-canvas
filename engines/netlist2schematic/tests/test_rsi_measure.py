import importlib.util
from pathlib import Path
import sys
import tempfile
from copy import deepcopy
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from rsi_measure import (AUDIT_VERSION, canonical_dependencies, checked_audit, delivery_binding,
                         first_legal_timing, save_audit, validator_identity, verify_saved_request, verify_validator)
from rsi_experiment import confirmed_delivery, engine_files, resources
from rsi_experiment import file_hash, save
from rsi_measure import audit, negative_evidence, verify_measurement


class ResourceRelocationTests(unittest.TestCase):
    def test_saved_bundle_is_checked_against_the_generating_engine(self):
        with tempfile.TemporaryDirectory() as name:
            engine = Path(name).resolve()
            library = engine / 'analog-canvas-main'
            library.mkdir()
            source = engine / 'probe.cir'
            source.write_text('* probe\nR1 a b 1k\n.end\n', encoding='utf-8')
            (engine / 'symbol-geometry.json').write_text('{}', encoding='utf-8')
            symbol = library / 'r.json'
            symbol.write_text('{}', encoding='utf-8')
            data = dict(source_netlist=str(source), source_cell=None, analog_canvas_root=None)
            request = dict(cell=None, source=str(source), sha256=file_hash(source))
            protocol = dict(inputs={'T': request}, resources=resources(engine))
            record = dict(tag='T', command=[''] * 5 + [str(engine / 'run_flow.py')])
            for marker in (None, str(library)):
                pinned = verify_saved_request(dict(data, analog_canvas_root=marker), record, protocol)
                self.assertEqual(pinned, library)
            for invalid in ('', str(engine), False):
                with self.assertRaisesRegex(ValueError, 'symbol resources'):
                    verify_saved_request(dict(data, analog_canvas_root=invalid), record, protocol)
            with self.assertRaisesRegex(ValueError, 'symbol resources'):
                verify_saved_request(dict(source_netlist=str(source)), record, protocol)
            symbol.write_text('{"edited": true}', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'symbol resources'):
                verify_saved_request(data, record, protocol)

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

    def test_evidence_timeout_preserves_only_a_verified_timely_delivery(self):
        self.record.update(exit_code=124, command=['run_flow.py', '--time-seconds', '120', '--capture-candidates'],
            generation_budget_seconds=120, delivery_completed_seconds=119, delivery_observed_seconds=121,
            capture_finalization=dict(status='timeout', verified_delivery=confirmed_delivery(self.root/'flow-result.json')))
        self.assertIsNotNone(delivery_binding(self.record))
        for update in (dict(delivery_completed_seconds=121), dict(generation_budget_seconds=121),
                       dict(command=['run_flow.py']), dict(capture_finalization={'status':'timeout'})):
            with self.subTest(update=update):
                bad=deepcopy(self.record);bad.update(update)
                self.assertIsNone(delivery_binding(bad))
        Path(self.record['formal_svg']).write_text('<svg>changed</svg>',encoding='utf8')
        self.assertIsNone(delivery_binding(self.record))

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

    def test_restoring_missing_artifact_requires_fresh_negative_audit(self):
        path = self.root/'experiment-record.json'
        save(path, self.record)
        protocol = {'code_files':{}, 'resources':{}}
        svg = Path(self.record['formal_svg'])
        content = svg.read_bytes()
        svg.unlink()
        evidence = {'status':'invalid', 'audit_version':AUDIT_VERSION,
            'record_sha256':file_hash(path), 'validator_identity':validator_identity(protocol),
            'negative_evidence':negative_evidence(path, self.record)}
        self.assertEqual(checked_audit(path, self.record, evidence, protocol)['status'], 'invalid')
        svg.write_bytes(content)
        self.assertEqual(checked_audit(path, self.record, evidence, protocol)['status'], 'pending')

    def test_changed_failed_request_and_unbound_negative_audit_are_not_counted(self):
        path = self.root/'experiment-record.json'
        record = dict(self.record, status='failed', exit_code=1)
        save(path, record)
        protocol = {'code_files':{}, 'resources':{}}
        evidence = {'status':'not_generated', 'audit_version':AUDIT_VERSION,
            'record_sha256':file_hash(path), 'validator_identity':validator_identity(protocol),
            'negative_evidence':negative_evidence(path, record)}
        self.assertEqual(checked_audit(path, record, evidence, protocol)['status'], 'not_generated')
        self.assertEqual(checked_audit(path, record, {'status':'invalid'}, protocol)['status'], 'pending')
        record['exit_code'] = 0
        save(path, record)
        self.assertEqual(checked_audit(path, record, evidence, protocol)['status'], 'pending')

    def test_changed_wire_formula_is_refused_before_any_import_or_supplement_audit(self):
        standard, formula = self.root/'standard.json', self.root/'measure_wires.py'
        standard.write_text('{}', encoding='utf-8')
        formula.write_text('raise AssertionError("do not import")', encoding='utf-8')
        save(self.root/'protocol.json', {'evaluator':str(standard), 'evaluator_sha256':file_hash(standard)})
        save(self.root/'measurement-relations-v2/manifest.json', {
            'source_protocol_sha256':file_hash(self.root/'protocol.json'),
            'evaluator_files':{str(formula):file_hash(formula)}})
        verify_measurement(self.root, standard)
        formula.write_text('changed_formula = True', encoding='utf-8')
        with patch('rsi_measure.load_module') as load:
            with self.assertRaisesRegex(ValueError, 'measurement implementation changed'):
                audit(self.root/'supplement-record.json', self.root, standard)
            load.assert_not_called()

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

"""Frozen decision replay and partial reports must not share a success label."""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import py_compile
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from rsi_comparison import (anchor_identity, compare_audits, compare_readability,
                            frozen_case_scope, load_comparison_lock, load_frozen_anchor, load_frozen_decision)
from rsi_experiment import digest, file_hash

path = ROOT / 'tests/fixtures/rsi-standard-v1/decision.py'
spec = importlib.util.spec_from_file_location('decision_fixture', path)
decision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(decision)


def audit(length=100, bends=12, crossings=2, *, missing=False):
    metrics = {name: dict(state='not_applicable', value=None)
               for name in decision.POLICY['active_metrics']}
    metrics.update({name: dict(state='measured', value=value)
                    for name, value in dict(wire_length_h=length, wire_bends=bends,
                                            wire_crossings=crossings, label_jumps=0).items()})
    record = dict(validated=True, scope_hash='frozen-inputs', metrics=metrics,
                  relation_values={}, canvas_area=1000)
    return dict(status='valid', readability=None if missing else record,
        canvas_area=1000, metrics=dict(wirelength=length * 40, bends=bends, crossings=crossings),
        wire_research=dict(format='visible-wire-features-v1', unit_h=40,
            selected_nets=['signal'], non_through_contacts=[], selected_summary=dict(
                visible_length=length * 40, visible_length_h=length,
                corner_count=bends, crossing_count=crossings)))


def compare(old, new, zero=None):
    return compare_audits(decision, old, new, old if zero is None else zero,
                          scope_hash='frozen-inputs', unit_h=40)


class ComparisonTests(unittest.TestCase):
    def test_one_available_scene_must_match_the_expected_case_scope(self):
        old, new = audit(missing=True), audit(80)
        new['readability']['scope_hash'] = 'different-manifest-or-case'
        with self.assertRaisesRegex(ValueError, 'scope mismatch'):
            compare(old, new, audit(missing=True))

    def test_matching_each_other_cannot_override_the_expected_case(self):
        a, b = audit(), audit(80)
        for value in (a,b): value['readability']['scope_hash']='another-case'
        with self.assertRaisesRegex(ValueError, 'scope mismatch'):
            compare(a,b)

    def test_missing_scene_can_show_wire_improvement_but_not_complete_win(self):
        result = compare(audit(missing=True), audit(80, missing=True))
        self.assertEqual(result['formal']['classification'], 'unknown')
        self.assertEqual(result['supported']['classification'], 'improvement_only')
        self.assertFalse(result['supported']['automatic_promotion'])
        self.assertEqual(result['supported']['deltas']['wire_length_h']['new'], 80)

    def test_native_raw_length_never_fills_a_normalized_field(self):
        a, b = audit(missing=True), audit(80, missing=True)
        a.pop('wire_research'); b.pop('wire_research')
        result = compare(a, b)
        self.assertEqual(result['supported']['classification'], 'unavailable')
        self.assertNotIn('wire_length_h', result['supported']['deltas'])

    def test_incumbent_tolerance_uses_immutable_round_zero(self):
        zero, old, new = audit(100), audit(80), audit(84.5)
        result = compare(old, new, zero)
        self.assertEqual(result['formal']['classification'], 'equivalent')
        self.assertEqual(result['supported']['deltas']['wire_length_h']['resolution'], 5)
        self.assertEqual(compare(zero, new, zero)['formal']['classification'], 'win')

    def test_geometry_and_scope_tampering_cannot_create_partial_gain(self):
        a, b = audit(), audit(80)
        b['status'] = 'invalid'
        self.assertEqual(compare(a, b)['supported']['classification'], 'unavailable')
        b = audit(80); b['readability']['scope_hash'] = 'different'
        with self.assertRaisesRegex(ValueError, 'scope mismatch'):
            compare(a, b)

    def test_unit_scope_and_normalized_value_mismatches_are_rejected(self):
        for change in (
                lambda b: b['wire_research'].update(unit_h=80),
                lambda b: b['wire_research'].update(selected_nets=['another']),
                lambda b: b['wire_research']['selected_summary'].update(visible_length_h=1),
                lambda b: b['readability']['metrics']['wire_length_h'].update(value=1)):
            with self.subTest(change=change):
                b = audit(80); change(b)
                with self.assertRaises(ValueError): compare(audit(), b)

    def test_unknown_structural_relation_is_preserved_even_with_identical_svg(self):
        a = audit(); a['readability']['metrics']['branch_order'] = dict(state='unknown', value=None)
        a['formal_svg_sha256'] = 'same'
        result = compare(a, deepcopy(a))
        self.assertTrue(result['identical_svg'])
        self.assertEqual(result['formal']['classification'], 'unknown')
        self.assertIn('branch_order', result['supported']['unknown'])

    def test_same_mean_still_flags_a_new_relation_violation(self):
        a, b = audit(), audit()
        for r, values in ((a, {'a': 1, 'b': 0}), (b, {'a': 0, 'b': 1})):
            r['readability']['relation_values']['leaf_intrusion'] = values
            r['readability']['metrics']['leaf_intrusion'] = dict(state='measured', value=.5)
        result = compare(a, b)
        self.assertEqual(result['formal']['classification'], 'equivalent')
        self.assertTrue(any(f.get('relation') == 'b' for f in result['formal']['review_flags']))

    def test_tradeoff_is_not_collapsed_and_no_inputs_are_mutated(self):
        a, b = audit(), audit(80, crossings=3)
        old = deepcopy((a, b))
        result = compare(a, b)
        self.assertEqual(result['formal']['classification'], 'tradeoff')
        self.assertEqual(result['supported']['classification'], 'tradeoff')
        self.assertEqual(old, (a, b))

    def test_missing_original_anchor_is_not_replaced_with_incumbent(self):
        result = compare_readability(decision, audit()['readability'], audit(80)['readability'], None)
        self.assertEqual(result['classification'], 'unknown')


class ComparisonLockTests(unittest.TestCase):
    def test_scope_matches_measurement_writer_and_binds_relation_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); self.fixture(root)
            relation=root/'measurement-relations-v2/example.json'
            relation.write_text('{"regions": []}',encoding='utf8')
            manifest=root/'measurement-relations-v2/manifest.json'
            manifest.write_text(json.dumps(dict(source_protocol_sha256=file_hash(root/'protocol.json'),
                relations={relation.name:file_hash(relation)})),encoding='utf8')
            expected=digest(dict(protocol=file_hash(root/'protocol.json'),
                measurement_manifest=file_hash(manifest),relations=file_hash(relation),unit_h=40))
            self.assertEqual(frozen_case_scope(root,'example'),expected)
            with self.assertRaisesRegex(ValueError,'H=40'):
                frozen_case_scope(root,'example',80)
            relation.write_text('{"regions": [1]}',encoding='utf8')
            with self.assertRaisesRegex(ValueError,'scope changed'):
                frozen_case_scope(root,'example')

    def fixture(self, root):
        def save(path, value):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(value), encoding='utf-8')
        save(root/'protocol.json', {'evaluator':str(root/'standard.json')})
        save(root/'standard.json', {'policy':'unchanged'})
        save(root/'measurement-relations-v2/manifest.json', {'evaluator_files':{}})
        anchor = dict(cases=[dict(tag='case', base=dict(record_sha256='record-a',
                      record=str(root/'record.json'),audit_status='valid', native_sha256='native-a', svg_sha256='svg-a'))])
        save(root/'independent-audit.json', {'metrics':{'wire_length_h':100}})
        save(root/'anchor.json', anchor)
        save(root/'evaluation-lock.json', dict(version='rsi-comparison-lock-v1',
            protocol_sha256=file_hash(root/'protocol.json'),
            measurement_manifest_sha256=file_hash(root/'measurement-relations-v2/manifest.json'),
            round_zero_records_sha256=anchor_identity(anchor),
            round_zero_audits_sha256={'case':file_hash(root/'independent-audit.json')}))
        return anchor

    def test_missing_lock_does_not_freeze_current_data_implicitly(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError, 'required before comparison'):
                load_comparison_lock(tmp)

    def test_other_summary_with_same_baseline_is_allowed_but_new_anchor_is_not(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); anchor = self.fixture(root)
            anchor['new_report_title'] = 'Another comparison against the same original records'
            (root/'other.json').write_text(json.dumps(anchor), encoding='utf-8')
            self.assertEqual(load_frozen_anchor(root, root/'other.json'), anchor)
            anchor['cases'][0]['base']['record_sha256'] = 'later-incumbent'
            (root/'other.json').write_text(json.dumps(anchor), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'baseline records differ'):
                load_frozen_anchor(root, root/'other.json')

    def test_manifest_and_evaluator_replacement_is_rejected_before_import(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); self.fixture(root)
            (root/'decision.py').write_text('raise AssertionError("must not import")\n', encoding='utf-8')
            manifest = root/'measurement-relations-v2/manifest.json'
            manifest.write_text(json.dumps({'evaluator_files':{
                str(root/'decision.py'):file_hash(root/'decision.py')}}), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'measurement manifest changed'):
                load_frozen_decision(root)

    def test_same_artifacts_cannot_replace_frozen_measurements(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root)
            load_frozen_anchor(root,root/'anchor.json')
            (root/'independent-audit.json').write_text('{"metrics":{"wire_length_h":999}}',encoding='utf8')
            with self.assertRaisesRegex(ValueError,'audit measurements changed'):
                load_frozen_anchor(root,root/'anchor.json')

    def test_missing_measurement_pin_is_not_derived_from_current_audit(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root)
            path=root/'evaluation-lock.json';data=json.loads(path.read_text(encoding='utf8'))
            data.pop('round_zero_audits_sha256');path.write_text(json.dumps(data),encoding='utf8')
            with self.assertRaisesRegex(ValueError,'audit hashes are required'):
                load_frozen_anchor(root,root/'anchor.json')

    def test_frozen_loader_ignores_stale_bytecode_and_writes_no_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); self.fixture(root)
            source=root/'decision.py'
            source.write_text('VALUE = "stale"\n',encoding='utf8')
            stamp=source.stat()
            cache=Path(py_compile.compile(str(source),doraise=True,
                invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP))
            source.write_text('VALUE = "valid"\n',encoding='utf8')
            os.utime(source, ns=(stamp.st_atime_ns,stamp.st_mtime_ns))
            protocol=root/'protocol.json'; p=json.loads(protocol.read_text())
            p['evaluator_sha256']=file_hash(root/'standard.json')
            protocol.write_text(json.dumps(p),encoding='utf8')
            manifest=root/'measurement-relations-v2/manifest.json'
            manifest.write_text(json.dumps(dict(source_protocol_sha256=file_hash(protocol),
                evaluator_files={str(f):file_hash(f) for f in (source,root/'standard.json')})),encoding='utf8')
            lock=root/'evaluation-lock.json'; data=json.loads(lock.read_text())
            data.update(protocol_sha256=file_hash(protocol),measurement_manifest_sha256=file_hash(manifest))
            lock.write_text(json.dumps(data),encoding='utf8')
            before=cache.read_bytes()
            self.assertEqual(load_frozen_decision(root).VALUE,'valid')
            self.assertEqual(cache.read_bytes(),before)
            cache.unlink()
            self.assertEqual(load_frozen_decision(root).VALUE,'valid')
            self.assertFalse(cache.exists())


if __name__ == '__main__':
    unittest.main()

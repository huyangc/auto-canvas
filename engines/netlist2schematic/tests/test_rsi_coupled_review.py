"""A review panel must belong to the requested case and audited request."""
from pathlib import Path
from html import unescape
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_coupled_review import bound_record, bound_archive, archive_provenance, review_candidates, captured_archive, final_panel, measurement_comparison
from rsi_experiment import save,file_hash
from rsi_measure import AUDIT_VERSION, validator_identity


class CoupledReviewTests(unittest.TestCase):
    def test_native_review_exports_without_a_formal_comparison_lock(self):
        from rsi_coupled_review import build
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            gt=root/'gt.svg';gt.write_text('<svg/>',encoding='utf8')
            manifest=root/'manifest.json'
            save(manifest,dict(cases=[dict(tag='A',files={'gt.svg':file_hash(gt)})]))
            protocol.update(manifest=str(manifest),manifest_sha256=file_hash(manifest),
                            code_files=record['code_files'])
            save(root/'protocol.json',protocol)
            record.update(production_defaults=True,experiment_env={})
            save(path,record)
            audit.update(record_sha256=file_hash(path),validator_identity=validator_identity(protocol),
                         metrics=dict(wirelength=40,crossings=0,bends=0))
            save(path.with_name('independent-audit.json'),audit)
            save(root/'runs/layout-routing-new/request-plan.json',dict(cases=['A'],
                code_files=record['code_files'],production_defaults=True,environment={},
                protocol_sha256=file_hash(root/'protocol.json')))
            with patch('rsi_coupled_review.load_frozen_decision',side_effect=AssertionError('No formal lock')),patch(
                    'rsi_coupled_review.frozen_case_scope',side_effect=AssertionError('No formal scope')):
                build(root,'layout-routing-new','layout-routing-new',['A'],'review')
            summary=json.loads((root/'review/summary.json').read_text(encoding='utf8'))
            self.assertEqual(summary['paired_native_totals']['wirelength'],dict(before=40,after=40))
            self.assertEqual(summary['frozen_decisions']['before'],dict(unknown=1))
            self.assertFalse(summary['automatic_promotion'])
            # A child can exit zero with a native layout but no valid formal
            # drawing. Neither the panel nor aggregates may call this success.
            record.update(status='exited',total_seconds=6)
            with patch('rsi_coupled_review.bound_record',return_value=(record,dict(status='not_generated'))):
                build(root,'layout-routing-new','layout-routing-new',['A'],'failed-review')
            summary=json.loads((root/'failed-review/summary.json').read_text(encoding='utf8'))
            self.assertEqual(summary['generation_seconds']['after']['count'],0)
            page=final_panel('No delivery',record,dict(status='not_generated'))
            data=json.loads(unescape(page.split('<pre>')[1].split('</pre>')[0]))
            self.assertIsNone(data['generation_seconds'])
            self.assertEqual(data['request_total_seconds'],6)

    def test_late_delivery_timestamp_is_timeout_evidence_not_a_generation_sample(self):
        from rsi_replay import request_timing
        record=dict(command=['run_flow.py','--capture-candidates'],total_seconds=125,
            delivery_completed_seconds=121,generation_deadline_status='exceeded',
            capture_finalization={'seconds':4})
        timing=request_timing(record)
        self.assertIsNone(timing['generation_seconds'])
        self.assertEqual(timing['request_total_seconds'],125)
        self.assertEqual(timing['late_delivery_seconds'],121)
        page=final_panel('Timeout',record,dict(status='failed'))
        self.assertIsNone(json.loads(unescape(page.split('<pre>')[1].split('</pre>')[0]))['generation_seconds'])

    def test_deadline_without_delivery_is_not_reported_as_late_completion(self):
        from rsi_replay import request_timing
        timing=request_timing(dict(generation_deadline_status='exceeded',
                                   delivery_completed_seconds=None,total_seconds=120))
        self.assertIsNone(timing['generation_seconds'])
        self.assertIsNone(timing['late_delivery_seconds'])
        self.assertEqual(timing['basis'],'no delivery observed before generation deadline')

    def test_failed_request_time_is_never_a_generation_sample_with_or_without_capture(self):
        from rsi_replay import request_timing
        for status in ('timeout','failed','invalidated_by_input_or_code_change'):
            for command in (['run_flow.py'],['run_flow.py','--capture-candidates']):
                with self.subTest(status=status,command=command):
                    timing=request_timing(dict(status=status,command=command,total_seconds=120))
                    self.assertIsNone(timing['generation_seconds'])
                    self.assertEqual(timing['request_total_seconds'],120)

    def test_missing_round_zero_keeps_native_metrics_but_never_claims_frozen_verdict(self):
        with patch('rsi_coupled_review.compare_audits',side_effect=AssertionError('No locked anchor')):
            result=measurement_comparison(None,{}, {},dict(status='valid'),dict(status='valid'))
        self.assertEqual(result['formal']['classification'],'unknown')
        self.assertEqual(result['supported']['classification'],'unavailable')

    def test_frozen_comparison_uses_verified_anchor_not_baseline_rerun(self):
        old=dict(status='valid',metrics={'wirelength':10})
        zero=dict(status='valid',metrics={'wirelength':20})
        with patch('rsi_coupled_review.compare_audits',return_value={'verified':True}) as compare:
            result=measurement_comparison('policy',{}, {},old,old,anchor=({},zero),scope_hash='scope')
        self.assertTrue(result['verified'])
        self.assertIs(compare.call_args.args[3],zero)

    def test_bus_on_any_comparison_side_is_not_a_layout_decision(self):
        for side in range(3):
            records=[{}, {}, {}];records[side]['routing_stage']='bus_fallback'
            with self.subTest(side=side),patch('rsi_coupled_review.compare_audits',
                                             side_effect=AssertionError('Bus must be separate')):
                result=measurement_comparison(None,*records[:2],dict(status='valid'),dict(status='valid'),
                                              anchor=(records[2],dict(status='valid')),scope_hash='scope')
            self.assertEqual(result['formal']['classification'],'invalid')
            self.assertFalse(result['supported']['automatic_promotion'])

    def test_final_panel_separates_generation_and_capture_time(self):
        record=dict(command=['run_flow.py','--capture-candidates'],total_seconds=14,
                    delivery_completed_seconds=8,capture_finalization={'seconds':6})
        page=final_panel('Run',record,dict(status='failed'))
        text=json.loads(unescape(page.split('<pre>')[1].split('</pre>')[0]))
        self.assertIsNone(text['generation_seconds'])
        self.assertEqual(text['request_total_seconds'],14)
        self.assertEqual(text['archive_seconds'],6)
        self.assertNotIn('seconds',text)
        record.pop('delivery_completed_seconds')
        page=final_panel('Legacy',record,dict(status='failed'))
        text=json.loads(unescape(page.split('<pre>')[1].split('</pre>')[0]))
        self.assertIsNone(text['generation_seconds'])
        self.assertEqual(text['request_total_seconds'],14)

    def fixture(self,root):
        source=root/'input.cir';source.write_text('R1 a b 1k\n',encoding='utf8')
        protocol=dict(inputs={'A':dict(source=str(source),sha256=file_hash(source),cell=None)},
                      parameters=['--seed','123'],code_files={},resources={})
        save(root/'protocol.json',protocol)
        output=root/'runs/layout-routing-new/A/attempt-01';output.mkdir(parents=True)
        native=output/'p.json';native.write_text('{}',encoding='utf8')
        svg=output/'p.svg';svg.write_text('<svg/>',encoding='utf8')
        record=dict(tag='A',label='layout-routing-new',source=str(source),source_sha256=file_hash(source),
                    output=str(output),code_files={'code.py':'hash'},placement=str(native),formal_svg=str(svg),
                    production_defaults=False,experiment_env={'NETLIST2SCHEMATIC_RSI_TEST':'on'},
                    command=['python','run_flow.py',str(source),'--seed','123','--out-dir',str(output)],
                    status='complete_artifacts_pending_independent_audit',exit_code=0)
        formal=output/'formal.json'
        save(formal,dict(original_placement=str(native),original_file_sha256=file_hash(native),svg_sha256=file_hash(svg)))
        record['flow_result']=dict(native_valid=True,native_placement=str(native),native_sha256=file_hash(native),
            display=dict(status='valid',record=str(formal),primary_svg=str(svg),svg_sha256=file_hash(svg)))
        save(output/'flow-result.json',record['flow_result'])
        path=output/'experiment-record.json';save(path,record)
        audit=dict(status='valid',record_sha256=file_hash(path),native_sha256=file_hash(native),formal_svg_sha256=file_hash(svg),
                   audit_version=AUDIT_VERSION,validator_identity=validator_identity(protocol),
                   delivery_sha256=file_hash(output/'flow-result.json'),formal_record_sha256=file_hash(formal))
        save(output/'independent-audit.json',audit)
        save(root/'runs/layout-routing-new/request-plan.json',dict(cases=['A'],code_files=record['code_files'],
             production_defaults=False,environment=record['experiment_env'],protocol_sha256=file_hash(root/'protocol.json')))
        return protocol,path,record,audit

    def test_actual_bound_record_is_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            self.assertEqual(bound_record(root,'layout-routing-new','A',protocol),(record,audit))

    def test_stale_audit_or_foreign_case_cannot_be_relabelled_as_success(self):
        for key,value in (('tag','B'),('label','layout-routing-old'),('code_files',{}),('source_sha256','wrong')):
            with self.subTest(key=key),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);protocol,path,record,audit=self.fixture(root)
                record[key]=value;save(path,record)
                audit['record_sha256']=file_hash(path);save(path.with_name('independent-audit.json'),audit)
                with self.assertRaises(ValueError):bound_record(root,'layout-routing-new','A',protocol)

    def test_same_bytes_in_another_request_are_not_the_actual_drawing(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            other=root/'historical.svg';other.write_bytes(Path(record['formal_svg']).read_bytes())
            record['formal_svg']=str(other);save(path,record)
            audit['record_sha256']=file_hash(path);save(path.with_name('independent-audit.json'),audit)
            with self.assertRaises(ValueError):bound_record(root,'layout-routing-new','A',protocol)

    def test_changed_seed_or_treatment_is_not_a_same_parameter_comparison(self):
        for key in ('command','experiment_env'):
            with self.subTest(key=key),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);protocol,path,record,audit=self.fixture(root)
                if key=='command':record[key][4]='456'
                else:record[key]={}
                save(path,record);audit['record_sha256']=file_hash(path)
                save(path.with_name('independent-audit.json'),audit)
                with self.assertRaises(ValueError):bound_record(root,'layout-routing-new','A',protocol)

    def test_changed_delivery_or_validator_requires_reaudit(self):
        for key in ('flow-result.json','formal.json','validator'):
            with self.subTest(key=key),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);protocol,path,record,audit=self.fixture(root)
                if key=='validator':protocol['code_files']['different.py']='new'
                else:save(path.with_name(key),{})
                with self.assertRaises(ValueError):bound_record(root,'layout-routing-new','A',protocol)

    def test_candidate_source_is_bound_even_without_final_delivery(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            info=protocol['inputs']['A'];archive=path.with_name('manifest.json')
            value=dict(source_netlist=info['source'],source_sha256=info['sha256'],source_cell=None,snapshots={})
            save(archive,value);bound_archive(archive,info)
            value['source_cell']='other';save(archive,value)
            with self.assertRaises(ValueError):bound_archive(archive,info)

    def test_same_input_candidate_substitution_breaks_owned_capture_binding(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            manifest=path.with_name('manifest.json');snapshot=path.with_name('candidate.json')
            save(snapshot,dict(candidate_id='2',placement='first_attempt'))
            value=dict(snapshots={'2':dict(path=str(snapshot),sha256=file_hash(snapshot))})
            save(manifest,value)
            self.assertEqual(archive_provenance(record,manifest),'legacy_unbound_archive')
            record['candidate_archive']=dict(path=str(manifest),sha256=file_hash(manifest),
                origin='captured_after_owned_request_exit')
            self.assertEqual(archive_provenance(record,manifest),'audit_bound_archive')
            save(snapshot,dict(candidate_id='2',placement='other_attempt_same_input'))
            value['snapshots']['2']['sha256']=file_hash(snapshot);save(manifest,value)
            with self.assertRaises(ValueError):archive_provenance(record,manifest)

    def test_failed_delivery_can_show_bound_candidates_but_never_its_final_image(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            info=protocol['inputs']['A'];manifest=path.with_name('manifest.json')
            save(manifest,dict(source_netlist=info['source'],source_sha256=info['sha256'],
                               source_cell=None,snapshots={}))
            record['candidate_archive']=dict(path=str(manifest),sha256=file_hash(manifest),
                origin='captured_after_owned_request_exit')
            with patch('rsi_coupled_review.build_case',return_value=dict(candidates={'2':dict(status='independently_valid')})) as render:
                result=review_candidates(record,dict(status='failed'),manifest,root/'review',info,root/'gt.svg','A')
            self.assertIsNone(render.call_args.kwargs['flow_result'])
            self.assertEqual(render.call_args.kwargs['request_provenance'],'audit_bound_archive')
            self.assertEqual(result['request_provenance'],'audit_bound_archive')
            self.assertEqual(result['candidates']['2']['request_provenance'],'audit_bound_archive')
            record.pop('candidate_archive')
            with patch('rsi_coupled_review.build_case',side_effect=AssertionError('Unbound failed archive')):
                result=review_candidates(record,dict(status='failed'),manifest,root/'legacy',info,root/'gt.svg','A')
            self.assertEqual(result['candidates']['2']['status'],'unverified_request_provenance')

    def test_bound_archive_cannot_rehabilitate_an_invalidated_code_or_input_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            record['status']='invalidated_by_input_or_code_change'
            with patch('rsi_coupled_review.build_case',side_effect=AssertionError('Invalidated evidence must stay hidden')):
                result=review_candidates(record,dict(status='invalid'),path.with_name('manifest.json'),
                                        root/'review',protocol['inputs']['A'],root/'gt.svg','A')
            self.assertEqual(result['candidates']['2']['status'],'invalidated_request')

    def test_legacy_detail_page_does_not_claim_verified_same_request_origin(self):
        from rsi_candidate_review import build_case
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            source=protocol['inputs']['A'];manifest=path.with_name('manifest.json')
            save(manifest,dict(format='schematic-candidate-archive-v1',source_netlist=source['source'],
                source_sha256=source['sha256'],complete=False,candidates={},snapshots={}))
            result=build_case(manifest,root/'detail',request_provenance='legacy_unbound_archive')
            page=(root/'detail/index.html').read_text(encoding='utf8')
            self.assertIn('不能证明来自同一次flow',page)
            self.assertNotIn('来自同一次 flow；',page)
            self.assertEqual(result['request_provenance'],'legacy_unbound_archive')

    def test_deleted_captured_manifest_is_missing_evidence_not_a_run_without_capture(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            self.assertIsNone(captured_archive(record))
            manifest=path.parent/'candidates/manifest.json';manifest.parent.mkdir()
            save(manifest,dict(snapshots={}))
            record['candidate_archive']=dict(path=str(manifest),sha256=file_hash(manifest),
                origin='captured_after_owned_request_exit')
            self.assertEqual(captured_archive(record),manifest)
            manifest.unlink()
            with self.assertRaises(FileNotFoundError):captured_archive(record)


if __name__=='__main__':unittest.main()

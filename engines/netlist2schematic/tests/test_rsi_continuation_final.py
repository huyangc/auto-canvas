"""The final continuation cannot silently change its roster or request identity."""
from copy import deepcopy
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import rsi_continuation_final as final
from rsi_experiment import digest, file_hash, save


class ContinuationIdentityTests(unittest.TestCase):
    def test_independent_pin_rejects_self_consistent_plan_change_without_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); plan = root/final.FOLDER/'final-plan.json'; pin = root/'freeze.json'
            save(plan, dict(commit='before'))
            save(pin, dict(plan_sha256=file_hash(plan)))
            with patch.object(final, 'FREEZE', pin), patch.object(final, 'FREEZE_SHA', file_hash(pin)):
                save(plan, dict(commit='after'))
                with self.assertRaisesRegex(ValueError, 'Frozen continuation plan changed'):
                    final.verify(root)
                save(pin, dict(plan_sha256=file_hash(plan)))
                with self.assertRaisesRegex(ValueError, 'Independent continuation freeze changed'):
                    final.verify(root)

    def test_budget_flags_runtime_source_and_attempt_are_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); source = root/'input.cir'; source.write_text('R1 a 0 1k\n')
            info = dict(source=str(source), cell=None, sha256=file_hash(source))
            protocol = dict(inputs=dict(T=info), parameters=['--time-seconds','120'])
            save(root/'protocol.json', protocol)
            plan = dict(engine=str(root/'engine'),code_files={'run_flow.py':'frozen'},
                        experiment_env=dict(final.ENV),protocol_sha256=file_hash(root/'protocol.json'))
            path = root/'runs'/final.LABEL/'T/attempt-01/experiment-record.json'
            row = dict(tag='T',current=dict(record=str(path)))
            record = dict(code_files=deepcopy(plan['code_files']),experiment_env=dict(final.ENV),
                signature=digest(dict(code=plan['code_files'],protocol=plan['protocol_sha256'],environment=final.ENV)),
                tag='T',attempt=1,label=final.LABEL,output=str(path.parent),source_sha256=info['sha256'],
                command=[sys.executable,'-X','utf8','-B','-u',str(root/'engine/run_flow.py'),str(source),
                         '--time-seconds','120','--out-dir',str(path.parent)])
            final.check_current(root,plan,row,record)
            for change in (lambda r:r.update(attempt=2),lambda r:r['code_files'].update(extra='file'),
                           lambda r:r['experiment_env'].update(NETLIST2SCHEMATIC_RSI_ISLANDS='off'),
                           lambda r:r['command'].__setitem__(8,'300')):
                altered=deepcopy(record);change(altered)
                with self.assertRaises(ValueError): final.check_current(root,plan,row,altered)
            source.write_text('R1 a 0 2k\n')
            with self.assertRaises(ValueError): final.check_current(root,plan,row,record)

    def test_same_request_repeat_cannot_replace_published_first_attempt(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); path=root/'attempt-01/experiment-record.json'
            svg=root/'formal.svg';svg.write_text('<svg/>',encoding='utf-8')
            save(path,dict(attempt=1,total_seconds=12))
            row=dict(tag='T',current=dict(record=str(path)))
            current=dict(formal_svg=str(svg))
            published=dict(record_sha256=file_hash(path),formal_svg_sha256=file_hash(svg))
            final.check_published_current(row,current,published)
            original=path.read_bytes();save(path,dict(attempt=1,total_seconds=9))
            with self.assertRaisesRegex(ValueError,'first attempt changed'):
                final.check_published_current(row,current,published)
            path.write_bytes(original);svg.write_text('<svg>repeat</svg>',encoding='utf-8')
            with self.assertRaisesRegex(ValueError,'first-attempt SVG changed'):
                final.check_published_current(row,current,published)

    def test_published_run_is_read_only_and_missing_attempt_never_launches(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);published=root/'published.json'
            path=root/'attempt-01/experiment-record.json';svg=root/'formal.svg'
            svg.write_text('<svg/>',encoding='utf-8');save(path,dict(status='done'))
            row=dict(tag='T',current=dict(record=str(path)))
            current=dict(formal_svg=str(svg),audit=dict(status='valid'))
            save(published,dict(runtime_commit='frozen',cases=[dict(tag='T',current=dict(
                record_sha256=file_hash(path),formal_svg_sha256=file_hash(svg)))]))
            plan=dict(commit='frozen',cases=[row])
            with patch.object(final,'PUBLISHED',published),patch.object(final,'PUBLISHED_SHA',file_hash(published)),patch.object(
                    final,'verify',return_value=(plan,{},None)),patch.object(final,'load_item',return_value=current),patch.object(
                    final,'check_current') as identity,patch.object(final.subprocess,'run') as launch,patch.object(final,'save') as write:
                final.execute(root)
                identity.assert_called_once();launch.assert_not_called();write.assert_not_called()
                current['audit']['status']='pending'
                with self.assertRaisesRegex(ValueError,'audit missing or stale'): final.execute(root)
                current['audit']['status']='valid'
                path.unlink();path.parent.rmdir()
                with self.assertRaisesRegex(ValueError,'first attempt changed'): final.execute(root)
                self.assertFalse(path.parent.exists())
                launch.assert_not_called();write.assert_not_called()

    def test_published_manifest_has_an_independent_pin(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'published.json'
            save(path,dict(runtime_commit='frozen',cases=[dict(tag='T',current={})]))
            plan=dict(commit='frozen',cases=[dict(tag='T')])
            with patch.object(final,'PUBLISHED',path),patch.object(final,'PUBLISHED_SHA',file_hash(path)):
                self.assertEqual(final.published_cases(plan),{'T':{}})
                save(path,dict(runtime_commit='frozen',cases=[dict(tag='T',current={'record_sha256':'repeat'})]))
                with self.assertRaisesRegex(ValueError,'Published continuation results changed'):
                    final.published_cases(plan)

    def test_missing_publication_manifest_never_launches_a_repeat(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            with patch.object(final,'PUBLISHED',root/'missing'),patch.object(final,'PUBLISHED_SHA','known-delivery'),patch.object(
                    final,'verify',return_value=({}, {}, None)),patch.object(final.subprocess,'run') as launch,patch.object(final,'save') as write:
                with self.assertRaisesRegex(ValueError,'Published continuation results changed'):final.execute(root)
                launch.assert_not_called();write.assert_not_called()

    def test_pending_reference_or_control_audit_makes_report_incomplete(self):
        verified=dict(status='complete',audit=dict(status='valid'))
        cases=[dict(current=deepcopy(verified),anchors=dict(original=deepcopy(verified),previous=deepcopy(verified)))]
        controls=[dict(off=deepcopy(verified),on=deepcopy(verified))]
        self.assertTrue(final.evaluation_complete(cases,controls))
        for target in (cases[0]['current'],*cases[0]['anchors'].values(),controls[0]['off'],controls[0]['on']):
            target['audit']['status']='pending'
            self.assertFalse(final.evaluation_complete(cases,controls))
            target['audit']['status']='valid'
        cases[0]['anchors']['original']=dict(status='failed',audit=dict(status='failed'))
        self.assertTrue(final.evaluation_complete(cases,controls))

    def test_reauditing_same_artifacts_cannot_overwrite_published_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);published=root/'published.json'
            archive=root/final.FOLDER/'final-report/summary.json'
            result=dict(complete=True,audit=dict(verification_seconds=12))
            save(archive,result);original=archive.read_bytes()
            save(published,dict(summary_sha256=file_hash(archive)))
            with patch.object(final,'PUBLISHED',published),patch.object(final,'PUBLISHED_SHA',file_hash(published)):
                self.assertEqual(final.write_summary_archive(root,result),archive.parent)
                self.assertEqual(archive.read_bytes(),original)
                result['audit']['verification_seconds']=9
                with self.assertRaisesRegex(ValueError,'differs from the published archive'):
                    final.write_summary_archive(root,result)
                self.assertEqual(archive.read_bytes(),original)

    def test_incomplete_reverification_writes_a_separate_report(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);published=root/'published.json'
            archive=root/final.FOLDER/'final-report/summary.json'
            save(archive,dict(complete=True));original=archive.read_bytes()
            save(published,dict(summary_sha256=file_hash(archive)))
            with patch.object(final,'PUBLISHED',published),patch.object(final,'PUBLISHED_SHA',file_hash(published)):
                result=dict(complete=False,reference=dict(audit=dict(status='pending')))
                folder=final.write_summary_archive(root,result)
                self.assertEqual(folder,root/final.FOLDER/'final-report-incomplete')
                self.assertEqual(final.read(folder/'summary.json'),result)
                self.assertEqual(archive.read_bytes(),original)

if __name__ == '__main__': unittest.main()

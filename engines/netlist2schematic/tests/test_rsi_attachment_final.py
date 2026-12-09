"""Final experiment accounting cannot regenerate published first attempts."""
from copy import deepcopy
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import rsi_attachment_final as final
from rsi_experiment import digest,file_hash,save


class AttachmentFinalTests(unittest.TestCase):
    def test_published_run_only_verifies_even_if_runtime_changed(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);published=root/'published.json';published.write_text('{}')
            with patch.object(final,'PUBLISHED',published),patch.object(final,'PUBLISHED_SHA',file_hash(published)),patch.object(final,'verify',return_value=({}, {}, None)),patch.object(
                    final,'check_published') as check,patch.object(final.subprocess,'run') as run,patch.object(final,'save') as write:
                final.execute(root)
                check.assert_called_once();run.assert_not_called();write.assert_not_called()

    def test_pins_detect_missing_replaced_and_reaudited_first_attempt(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);record=root/'experiment-record.json';audit=root/'independent-audit.json'
            save(record,dict(status='failed',total_seconds=120));save(audit,dict(status='failed'))
            pins=final.artifact_pins(record);final.assert_pins(pins)
            audit.write_text('{}')
            with self.assertRaises(ValueError):final.assert_pins(pins)
            save(audit,dict(status='failed'));record.unlink()
            with self.assertRaises(ValueError):final.assert_pins(pins)

    def test_reserved_directory_does_not_create_attempt_two(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);path=root/'attempt-01/experiment-record.json';path.parent.mkdir()
            plan=dict(engine=directory,code_files={},cases=[dict(tag='T',current=dict(record=str(path)))])
            with patch.object(final,'PUBLISHED',root/'absent'),patch.object(final,'PUBLISHED_SHA',None),patch.object(final,'verify',return_value=(plan,{},None)),patch.object(
                    final,'engine_files',return_value={}),patch.object(final.subprocess,'run') as run:
                with self.assertRaisesRegex(ValueError,'already reserved'):final.execute(root)
                run.assert_not_called()

    def test_exact_request_includes_pure_flag_budget_and_cell(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/'source.cir';source.write_text('R a 0 1k\n')
            info=dict(source=str(source),sha256=file_hash(source),cell='dut')
            protocol=dict(inputs=dict(T=info),parameters=['--diagram-seconds','120'])
            save(root/'protocol.json',protocol)
            plan=dict(engine=directory,code_files={},experiment_env=final.ENV,protocol_sha256=file_hash(root/'protocol.json'))
            path=root/'attempt-01/experiment-record.json';entry=dict(tag='T',current=dict(record=str(path)))
            command=[sys.executable,'-X','utf8','-B','-u',str(root/'run_flow.py'),str(source),
                     *protocol['parameters'],'--out-dir',str(path.parent),'--cell','dut']
            record=dict(code_files={},experiment_env=final.ENV,signature=digest(dict(code={},protocol=plan['protocol_sha256'],
                environment=final.ENV)),tag='T',attempt=1,label=final.LABEL,command=command,
                output=str(path.parent),source_sha256=info['sha256'])
            final.check_current(root,plan,entry,record)
            for change in (lambda r:r.update(attempt=2),lambda r:r['command'].__setitem__(8,'300'),
                           lambda r:r['experiment_env'].pop('NETLIST2SCHEMATIC_RSI_PURE')):
                bad=deepcopy(record);change(bad)
                with self.assertRaises(ValueError):final.check_current(root,plan,entry,bad)

    def test_incomplete_report_never_publishes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            with patch.object(final,'PUBLISHED',root/'absent'),patch.object(final,'PUBLISHED_SHA',None),patch.object(final,'summarize',return_value=dict(complete=False)),patch.object(
                    final,'save') as write:
                with self.assertRaisesRegex(ValueError,'incomplete'):final.publish(root)
                write.assert_not_called()

    def test_published_manifest_requires_independent_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);published=root/'published.json';plan_path=root/final.FOLDER/'final-plan.json'
            save(plan_path,dict(cases=[]))
            save(published,dict(plan_sha256=file_hash(plan_path),runtime_commit='frozen',cases={}))
            with patch.object(final,'PUBLISHED',published),patch.object(final,'PUBLISHED_SHA',file_hash(published)):
                final.check_published(root,dict(commit='frozen',cases=[]),{})
                save(published,dict(plan_sha256=file_hash(plan_path),runtime_commit='frozen',cases={},changed=True))
                with self.assertRaisesRegex(ValueError,'Independent published'):final.check_published(root,dict(commit='frozen',cases=[]),{})

    def test_missing_manifest_never_reopens_any_published_entry_point(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            with patch.object(final,'PUBLISHED',root/'missing'),patch.object(final,'PUBLISHED_SHA','known-delivery'),patch.object(
                    final,'verify',return_value=({}, {}, None)),patch.object(final.subprocess,'run') as run,patch.object(final,'save') as write:
                for action in (final.execute,final.summarize,final.publish):
                    with self.assertRaisesRegex(ValueError,'manifest changed or missing'):action(root)
                with patch.object(sys,'argv',['tool','verify','--experiment',str(root)]):
                    with self.assertRaisesRegex(ValueError,'manifest changed or missing'):final.main()
                with self.assertRaisesRegex(ValueError,'already frozen'):final.prepare(root,root,'commit')
                run.assert_not_called();write.assert_not_called()


if __name__=='__main__':unittest.main()

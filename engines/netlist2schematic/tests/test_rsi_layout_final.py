"""A cached or resumed follow-up cannot silently change its execution identity."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
import rsi_layout_final as final
from rsi_experiment import digest,file_hash,save


class LayoutFinalIdentityTests(unittest.TestCase):
    def fixture(self,root):
        source=root/'input.cir';source.write_text('R1 a 0 1k\n',encoding='utf-8')
        info=dict(source=str(source),cell=None,sha256=file_hash(source),size_bin='01-05')
        protocol=dict(inputs=dict(T=info),parameters=['--time-seconds','120'])
        save(root/'protocol.json',protocol)
        plan=dict(engine=str(root/'engine'),code_files={'run_flow.py':'frozen'},experiment_env=dict(final.ENV),
                  protocol_sha256=file_hash(root/'protocol.json'))
        path=root/'runs'/final.LABEL/'T/attempt-01/experiment-record.json'
        row=dict(tag='T',current=dict(record=str(path)))
        record=dict(code_files=plan['code_files'],experiment_env=dict(final.ENV),
            signature=digest(dict(code=plan['code_files'],protocol=plan['protocol_sha256'],environment=final.ENV)),
            tag='T',attempt=1,label=final.LABEL,output=str(path.parent),source_sha256=info['sha256'],
            command=[sys.executable,'-X','utf8','-B','-u',str(root/'engine/run_flow.py'),str(source),
                     '--time-seconds','120','--out-dir',str(path.parent)])
        return plan,row,record,source

    def test_flag_budget_source_and_attempt_tampering_are_rejected(self):
        from copy import deepcopy
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);plan,row,record,source=self.fixture(root)
            final.verify_current(root,plan,row,record)
            changes=[lambda r:r['experiment_env'].update(NETLIST2SCHEMATIC_RSI_BRIDGE='off'),
                     lambda r:r.update(attempt=2),lambda r:r['command'].__setitem__(8,'300'),
                     lambda r:r.update(output=str(root/'different'))]
            for change in changes:
                altered=deepcopy(record);change(altered)
                with self.assertRaises(ValueError):final.verify_current(root,plan,row,altered)
            source.write_text('R1 a 0 2k\n',encoding='utf-8')
            with self.assertRaises(ValueError):final.verify_current(root,plan,row,record)

    def test_runtime_or_signature_changes_cannot_reuse_a_record(self):
        from copy import deepcopy
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);plan,row,record,_=self.fixture(root)
            altered=deepcopy(record);altered['code_files']['run_flow.py']='other'
            with self.assertRaises(ValueError):final.verify_current(root,plan,row,altered)
            altered=deepcopy(record);altered['signature']='other'
            with self.assertRaises(ValueError):final.verify_current(root,plan,row,altered)

    def test_summary_verification_rejects_a_changed_frozen_plan(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);plan=root/'layout-followup/final-plan.json'
            save(plan,dict(commit='before'))
            save(plan.with_name('final-progress.json'),dict(plan_sha256=file_hash(plan)))
            with patch.object(final,'PLAN_SHA256',file_hash(plan)):
                final.verify_progress(root)
                save(plan,dict(commit='after'))
                with self.assertRaisesRegex(ValueError,'frozen plan changed'):
                    final.verify(root,dict(commit='after'))

    def test_frozen_plan_is_checked_even_without_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);plan=root/'layout-followup/final-plan.json'
            save(plan,dict(experiment_env=dict(final.ENV)))
            with patch.object(final,'PLAN_SHA256',file_hash(plan)):
                final.verify_progress(root)
                save(plan,dict(experiment_env={}))
                with self.assertRaisesRegex(ValueError,'frozen plan changed'):
                    final.verify_progress(root)

    def test_extra_request_cost_is_frozen_and_incomplete_records_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);record=root/'runs/layout-trial/T/attempt-01/experiment-record.json'
            inventory=root/'inventory.json'
            save(record,dict(tag='T',label='layout-trial',status='failed',total_seconds=12.5))
            save(inventory,dict(requests=[dict(path=str(record.relative_to(root)),sha256=file_hash(record),tag='T')]))
            with patch.object(final,'EXTRA_PATH',inventory),patch.object(final,'EXTRA_SHA256',file_hash(inventory)):
                before=final.additional_requests(root)
                save(root/'runs/layout-future/X/attempt-01/experiment-record.json',dict(status='running'))
                self.assertEqual(before,final.additional_requests(root))
                self.assertEqual(before[0]['seconds'],12.5)
                save(record,dict(tag='T',label='layout-trial',status='running'))
                with self.assertRaisesRegex(ValueError,'request changed'):
                    final.additional_requests(root)
            save(inventory,dict(requests=[dict(path=str(record.relative_to(root)),sha256=file_hash(record),tag='T')]))
            with patch.object(final,'EXTRA_PATH',inventory),patch.object(final,'EXTRA_SHA256',file_hash(inventory)):
                with self.assertRaisesRegex(ValueError,'Incomplete additional request'):
                    final.additional_requests(root)

    def test_replaced_gt_is_not_displayed_as_the_frozen_reference(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/'T/input.cir';source.parent.mkdir()
            source.write_text('R1 a 0 1k',encoding='utf-8')
            gt=source.with_name('gt.svg');gt.write_text('<svg/>',encoding='utf-8')
            manifest=root/'manifest.json'
            save(manifest,dict(cases=[dict(tag='T',folder='T',files={'gt.svg':file_hash(gt)})]))
            protocol=dict(manifest=str(manifest),manifest_sha256=file_hash(manifest),inputs=dict(T=dict(source=str(source))))
            final.verify_gt(protocol,[dict(tag='T')])
            gt.write_text('<svg><!--different reference--></svg>',encoding='utf-8')
            with self.assertRaisesRegex(ValueError,'Frozen GT changed'):
                final.verify_gt(protocol,[dict(tag='T')])

    def test_self_consistent_supplement_record_from_other_runtime_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);engine=root/'engine'
            save(root/'protocol.json',dict(parameters=['--time-seconds','120']))
            protocol=final.read(root/'protocol.json')
            save(root/'layout-followup/final-plan.json',dict(engine=str(engine)))
            folder=root/'layout-followup/bridge-supplement';source=folder/'T/input.cir'
            source.parent.mkdir(parents=True);source.write_text('R1 a 0 1k',encoding='utf-8')
            case=dict(tag='T',use='development',folder='T',source=str(source),source_url='https://example.test/T',
                      cell=None,sha256=file_hash(source),files={'input.cir':file_hash(source)})
            save(folder/'manifest.json',dict(cases=[case]))
            save(folder/'runner-manifest.json',dict(frozen_selection_sha256=file_hash(folder/'manifest.json')))
            label='layout-bridge-supp-off';output=root/'runs'/label/'T/attempt-01'
            flags={k:v for k,v in final.ENV.items() if k.endswith(('_RECOVERY','_POWER'))}
            flags['NETLIST2SCHEMATIC_RSI_BRIDGE']='off'
            other={'run_flow.py':'different-implementation'}
            record=dict(status='complete',tag='T',attempt=1,label=label,output=str(output),source_sha256=file_hash(source),
                supplement_sha256=file_hash(folder/'runner-manifest.json'),code_files=other,experiment_env=flags,
                signature=digest(dict(code=other,protocol=file_hash(root/'protocol.json'),environment=flags)),
                command=[sys.executable,'-X','utf8','-B','-u',str(engine/'run_flow.py'),str(source),
                         '--time-seconds','120','--out-dir',str(output)],audit=dict(status='valid'))
            snapshots={'bridge-development':dict(code_files={'run_flow.py':'expected-implementation'})}
            with patch.object(final,'load_item',return_value=record),patch.object(final,'runtime_snapshots',return_value=snapshots):
                with self.assertRaisesRegex(ValueError,'Supplement request identity changed'):
                    final.supplements(root,protocol)


if __name__=='__main__':unittest.main()

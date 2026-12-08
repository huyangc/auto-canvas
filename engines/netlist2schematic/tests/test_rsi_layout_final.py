"""A cached or resumed follow-up cannot silently change its execution identity."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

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


if __name__=='__main__':unittest.main()

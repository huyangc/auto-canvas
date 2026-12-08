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


if __name__ == '__main__': unittest.main()

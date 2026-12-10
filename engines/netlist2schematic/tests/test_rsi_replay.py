"""Frozen scope and both required references remain independent release gates."""
from copy import deepcopy
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from rsi_replay import ordinary_success, reference_gates, request_timing, verify_request_parameters
from tests.test_rsi_comparison import audit, compare, decision


class ReplayScopeTests(unittest.TestCase):
    def test_strategy_and_capture_do_not_allow_seed_budget_style_or_cell_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'record.json'
            info=dict(source=str(Path(tmp)/'input.cir'), cell='dut')
            params=['--time-seconds','120','--seed','7','--iterations','20000','--formal-output','auto']
            protocol=dict(inputs={'T':info},parameters=params)
            record=dict(output=str(path.parent),command=['python','-u','/engine/run_flow.py',
                info['source'],*params,'--out-dir',str(path.parent),'--cell','dut','--capture-candidates'],
                experiment_env={'NETLIST2SCHEMATIC_RSI_BAY_CHANNEL':'reserve'})
            verify_request_parameters(record,protocol,'T',path)
            for flag,value in (('--seed','8'),('--time-seconds','300'),('--formal-output','off'),
                               ('--iterations','100'),('--cell','another')):
                bad=deepcopy(record);bad['command'][bad['command'].index(flag)+1]=value
                with self.subTest(flag=flag), self.assertRaisesRegex(ValueError,'parameters differ'):
                    verify_request_parameters(bad,protocol,'T',path)
            for extra in (['--seed','7'],['--capture-candidates'],['--simplify-routes','off']):
                bad=deepcopy(record);bad['command']+=extra
                with self.subTest(extra=extra), self.assertRaises(ValueError):
                    verify_request_parameters(bad,protocol,'T',path)

    def test_incumbent_win_cannot_hide_a_round_zero_loss(self):
        zero, old, new=audit(100),audit(120),audit(110)
        def case(tag, verdict):
            return dict(id=tag,baseline_success=True,candidate_success=True,
                        baseline_bus=False,candidate_bus=False,comparison=verdict['formal'])
        tags=[str(i) for i in range(decision.POLICY['batch_promotion']['minimum_material_wins'])]
        gates=reference_gates(decision,[case(t,compare(old,new,zero)) for t in tags],
            [case(t,compare(zero,new,zero)) for t in tags],tags)
        self.assertTrue(gates['references']['incumbent']['eligible_against_this_reference'])
        self.assertFalse(gates['references']['round_zero']['eligible_against_this_reference'])
        self.assertFalse(gates['both_numeric_gates_pass'])
        self.assertFalse(gates['automatic_promotion'])

    def test_both_numeric_gates_still_do_not_replace_visual_review(self):
        zero,old,new=audit(120),audit(110),audit(90)
        tags=[str(i) for i in range(decision.POLICY['batch_promotion']['minimum_material_wins'])]
        def cases(ref):
            return [dict(id=t,baseline_success=True,candidate_success=True,
                         comparison=compare(ref,new,zero)['formal']) for t in tags]
        result=reference_gates(decision,cases(old),cases(zero),tags)
        self.assertTrue(result['both_numeric_gates_pass'])
        self.assertFalse(result['automatic_promotion'])

    def test_bus_is_not_an_ordinary_success_for_either_reference(self):
        self.assertTrue(ordinary_success({'routing_stage':'normal'},audit()))
        self.assertFalse(ordinary_success({'routing_stage':'bus_fallback'},audit()))
        self.assertFalse(ordinary_success({'routing_stage':'normal'},{'status':'invalid'}))

    def test_archive_cost_is_never_reported_as_generation(self):
        r=dict(command=['--capture-candidates'],total_seconds=125,delivery_completed_seconds=119,
               capture_finalization={'seconds':5})
        timing=request_timing(r)
        self.assertEqual(timing['generation_seconds'],119)
        self.assertEqual(timing['archive_seconds'],5)
        self.assertEqual(timing['request_total_seconds'],125)
        r.pop('delivery_completed_seconds');r.pop('capture_finalization')
        self.assertIsNone(request_timing(r)['generation_seconds'])
        self.assertIsNone(request_timing(r)['archive_seconds'])
        r['command']=[]
        self.assertEqual(request_timing(r)['generation_seconds'],125)


if __name__ == '__main__':
    unittest.main()

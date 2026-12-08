import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location('rsi_experiment', ROOT / 'tools/rsi_experiment.py')
rsi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rsi)


class ExperimentContractTests(unittest.TestCase):
    def test_split_preserves_whole_families_and_balances(self):
        cases = [{'tag': f'{b}-{n}', 'size_bin': str(b)} for b in range(4) for n in range(25)]
        groups = [[f'{b}-{n}', f'{b}-{n+1}'] for b in range(4) for n in range(0, 24, 2)]
        groups += [[f'{b}-24'] for b in range(4)]
        split = rsi.split_groups(cases, groups, 'frozen-test-seed')
        self.assertEqual(set(split['holdout_by_bin'].values()), {5})
        self.assertEqual(len(split['holdout']), 20)
        for group in groups:
            self.assertIn(len(set(group) & set(split['holdout'])), (0, len(group)))
        self.assertFalse(set(split['pilot']) & set(split['holdout']))
        self.assertEqual(split, rsi.split_groups(list(reversed(cases)), list(reversed(groups)), 'frozen-test-seed'))

    def test_family_graph_ignores_names_values_but_not_pins(self):
        a = {'M1': {'cls':'MOS', 'type':'NMOS', 'd':'out', 'g':'in', 's':'0'},
             'R1': {'cls':'PASSIVE', 'type':'R', 'a':'out', 'b':'vdd'}}
        b = {'QZ': {'cls':'MOS', 'type':'NMOS', 'd':'v2', 'g':'v1', 's':'0'},
             'C7': {'cls':'PASSIVE', 'type':'C', 'a':'vdd', 'b':'v2'}}
        cases = [{'tag':'a'}, {'tag':'b'}]
        groups, _ = rsi.family_groups(cases, {'a':a, 'b':b})
        self.assertEqual(groups, [['a','b']])
        b['QZ']['g'], b['QZ']['d'] = b['QZ']['d'], b['QZ']['g']
        import networkx as nx
        self.assertFalse(nx.is_isomorphic(rsi.typed_graph(a, True), rsi.typed_graph(b, True),
            node_match=nx.algorithms.isomorphism.categorical_node_match('kind', '')))
        # Removing the single terminal load can intentionally group these near
        # families; that conservative grouping prevents, rather than causes, leakage.

    def test_owned_timeout_reaps_and_does_not_report_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = rsi.execute_owned([sys.executable, '-c', 'import time; time.sleep(10)'],
                                       ROOT, Path(tmp)/'log', .2)
        self.assertEqual(result['exit_code'], 124)
        self.assertEqual(result['status'], 'timeout')
        self.assertLess(result['total_seconds'], 5)
        self.assertIsNone(result['first_legal_observed_seconds'])

    def test_early_finish_and_candidate_timestamp(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = rsi.execute_owned([sys.executable, '-u', '-c',
                "print('Quality candidate 2: score=1, WL=10, X=0')"], ROOT, Path(tmp)/'log', 10)
        self.assertEqual(result['exit_code'], 0)
        self.assertLess(result['total_seconds'], 5)
        self.assertGreaterEqual(result['first_legal_observed_seconds'], 0)


if __name__ == '__main__':
    unittest.main()

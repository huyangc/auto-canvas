import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from types import SimpleNamespace
import os
import subprocess

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location('rsi_experiment', ROOT / 'tools/rsi_experiment.py')
rsi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rsi)


class ExperimentContractTests(unittest.TestCase):
    def test_default_entry_child_has_no_experiment_flags_and_refuses_overrides(self):
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_DEFAULTS':'off',
                                     'NETLIST2SCHEMATIC_RSI_MODULE_ACCESS':'prefilter'}):
            env = rsi.request_environment(ROOT, production_defaults=True)
            self.assertFalse(any(k.startswith('NETLIST2SCHEMATIC_RSI_') for k in env))
            with self.assertRaises(ValueError):
                rsi.request_environment(ROOT, {'NETLIST2SCHEMATIC_RSI_DEFAULTS':'on'},
                                        production_defaults=True)
            with tempfile.TemporaryDirectory() as tmp:
                log = Path(tmp)/'log'
                result = rsi.execute_owned([sys.executable, '-c',
                    "import os; print([k for k in os.environ if k.startswith('NETLIST2SCHEMATIC_RSI_')])"],
                    ROOT, log, 5, production_defaults=True)
                self.assertEqual(result['exit_code'], 0)
                self.assertEqual(log.read_text(encoding='utf8').strip(), '[]')

    def test_unrecorded_experimental_flags_do_not_leak_into_a_request(self):
        with patch.dict(os.environ, {'NETLIST2SCHEMATIC_RSI_BRIDGE':'two-ended'}):
            env = rsi.request_environment(ROOT)
            explicit = rsi.request_environment(ROOT, {'NETLIST2SCHEMATIC_RSI_BRIDGE':'off'})
        self.assertNotIn('NETLIST2SCHEMATIC_RSI_BRIDGE', env)
        self.assertEqual(explicit['NETLIST2SCHEMATIC_RSI_BRIDGE'], 'off')

    def test_caller_cannot_redirect_frozen_symbol_resources(self):
        with patch.dict(os.environ, {'ANALOG_CANVAS_ROOT':'unrelated-tree'}):
            env=rsi.request_environment(ROOT,{'ANALOG_CANVAS_ROOT':'also-unrelated'})
        self.assertEqual(env['ANALOG_CANVAS_ROOT'],str(ROOT.resolve()/'analog-canvas-main'))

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

    def test_interrupt_reaps_owned_tree_before_propagating(self):
        process=MagicMock()
        process.stdout.__iter__.return_value=iter(())
        process.wait.side_effect=KeyboardInterrupt
        with tempfile.TemporaryDirectory() as tmp, patch.object(rsi.subprocess,'Popen',return_value=process), \
                patch('netlist2schematic.flow.process_budget.stop_tree') as stop:
            with self.assertRaises(KeyboardInterrupt):
                rsi.execute_owned(['owned-child'],ROOT,Path(tmp)/'log',10)
            stop.assert_called_once_with(process)
            process.stdout.close.assert_called_once()

    def test_capture_finalization_has_a_separate_bounded_deadline(self):
        for finish, expected, stopped in ((2.5, 'complete', False), (20, 'timeout', True)):
            with self.subTest(finish=finish), tempfile.TemporaryDirectory() as tmp:
                clock = [0.0]
                process = MagicMock()
                process.stdout.__iter__.return_value = iter(())
                def wait(timeout):
                    if clock[0] + timeout >= finish:
                        clock[0] = finish
                        return 0
                    clock[0] += timeout
                    raise subprocess.TimeoutExpired('owned', timeout)
                process.wait.side_effect = wait
                proof = dict(delivery_sha256='delivery', native_sha256='native', svg_sha256='svg', written_unix=100.5)
                with patch.object(rsi.subprocess, 'Popen', return_value=process), \
                        patch.object(rsi.time, 'perf_counter', side_effect=lambda: clock[0]), \
                        patch.object(rsi.time, 'time', return_value=100), \
                        patch.object(rsi, 'confirmed_delivery', side_effect=lambda _: proof if clock[0] >= .5 else None), \
                        patch('netlist2schematic.flow.process_budget.stop_tree') as stop:
                    result = rsi.execute_owned(['owned'], ROOT, Path(tmp)/'log', 2,
                        delivery_path=Path(tmp)/'flow-result.json', capture_seconds=3)
                self.assertEqual(result['capture_finalization']['status'], expected)
                self.assertLess(result['delivery_observed_seconds'], 2)
                self.assertEqual(stop.called, stopped)
                self.assertLessEqual(result['total_seconds'], 3.6)

    def test_final_poll_uses_delivery_write_time_without_accepting_late_generation(self):
        for written, expected in ((101.99, 'complete'), (102.01, 'not_observed')):
            with self.subTest(written=written), tempfile.TemporaryDirectory() as tmp:
                clock=[0.0]; process=MagicMock();process.stdout.__iter__.return_value=iter(())
                def wait(timeout):
                    if clock[0] >= 2:
                        clock[0] += .2
                        return 0
                    clock[0]=min(2,clock[0]+timeout)
                    raise subprocess.TimeoutExpired('owned',timeout)
                process.wait.side_effect=wait
                proof=dict(written_unix=written,delivery_sha256='d',native_sha256='n',svg_sha256='s')
                with patch.object(rsi.subprocess,'Popen',return_value=process), \
                        patch.object(rsi.time,'perf_counter',side_effect=lambda:clock[0]), \
                        patch.object(rsi.time,'time',return_value=100), \
                        patch.object(rsi,'confirmed_delivery',side_effect=lambda _:proof if clock[0]>=2 else None), \
                        patch('netlist2schematic.flow.process_budget.stop_tree'):
                    result=rsi.execute_owned(['owned'],ROOT,Path(tmp)/'log',2,
                        delivery_path=Path(tmp)/'flow-result.json',capture_seconds=1)
                self.assertEqual(result['capture_finalization']['status'],expected)
                self.assertEqual(result['exit_code'], 0 if written < 102 else 124)

    def test_child_exiting_zero_with_a_late_delivery_is_still_a_timeout(self):
        with tempfile.TemporaryDirectory() as tmp:
            clock=[0.0]; process=MagicMock(); process.stdout.__iter__.return_value=iter(())
            def wait(timeout):
                clock[0]=2.02
                return 0
            process.wait.side_effect=wait
            proof=dict(written_unix=102.01,delivery_sha256='d',native_sha256='n',svg_sha256='s')
            with patch.object(rsi.subprocess,'Popen',return_value=process), \
                    patch.object(rsi.time,'perf_counter',side_effect=lambda:clock[0]), \
                    patch.object(rsi.time,'time',return_value=100), \
                    patch.object(rsi,'confirmed_delivery',side_effect=lambda _:proof if clock[0] else None):
                result=rsi.execute_owned(['owned'],ROOT,Path(tmp)/'log',2,
                    delivery_path=Path(tmp)/'flow-result.json')
            self.assertEqual(result['process_exit_code'],0)
            self.assertEqual(result['exit_code'],124)
            self.assertEqual(result['status'],'timeout')
            self.assertEqual(result['generation_deadline_status'],'exceeded')

    def test_real_cli_entry_uses_one_capture_supervisor(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            # Exercise the real wrapper and command_main. Only generation is
            # replaced with a quick publication followed by a slow archive.
            script = '''import hashlib, json, runpy, sys, time
from pathlib import Path
from netlist2schematic.flow import run_flow
out=Path(sys.argv[1]); entry=sys.argv[2]
def deliver(arguments):
    native=out/'native.json'; svg=out/'formal.svg'
    native.write_text('{}'); svg.write_text('<svg/>')
    sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
    (out/'flow-result.json').write_text(json.dumps(dict(native_valid=True,
        native_placement=str(native),native_sha256=sha(native),
        display=dict(status='valid',primary_svg=str(svg),svg_sha256=sha(svg)))))
    time.sleep(2.2)
    (out/'archive-finished').write_text('complete')
    return 0
run_flow.main=deliver
sys.argv=[entry,'--time-seconds','2','--capture-candidates']
runpy.run_path(entry,run_name='__main__')
'''
            result=rsi.execute_owned([sys.executable,'-B','-c',script,str(root),str(ROOT/'run_flow.py')],
                ROOT,root/'log',2,delivery_path=root/'flow-result.json',capture_seconds=3)
            self.assertEqual(result['exit_code'],0, (result,(root/'log').read_text()))
            self.assertEqual(result['generation_deadline_status'],'met')
            self.assertEqual(result['capture_finalization']['status'],'complete')
            self.assertTrue((root/'archive-finished').is_file())
            self.assertGreater(result['total_seconds'],2)
            self.assertLess(result['delivery_completed_seconds'],2)

    def test_capture_cannot_extend_a_request_without_confirmed_delivery(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = rsi.execute_owned([sys.executable, '-c', 'import time; time.sleep(10)'],
                ROOT, Path(tmp)/'log', .2, delivery_path=Path(tmp)/'flow-result.json', capture_seconds=10)
        self.assertEqual(result['exit_code'], 124)
        self.assertEqual(result['capture_finalization']['status'], 'not_observed')
        self.assertLess(result['total_seconds'], 5)

    def test_delivery_and_archive_failure_between_polls_keep_the_proof(self):
        with tempfile.TemporaryDirectory() as tmp:
            clock=[0.0];process=MagicMock();process.stdout.__iter__.return_value=iter(())
            def wait(timeout):
                clock[0]=.05
                return 1
            process.wait.side_effect=wait
            proof=dict(written_unix=100.02,delivery_sha256='d',native_sha256='n',svg_sha256='s')
            with patch.object(rsi.subprocess,'Popen',return_value=process), \
                    patch.object(rsi.time,'perf_counter',side_effect=lambda:clock[0]), \
                    patch.object(rsi.time,'time',return_value=100), \
                    patch.object(rsi,'confirmed_delivery',side_effect=lambda _:proof if clock[0] else None):
                result=rsi.execute_owned(['owned'],ROOT,Path(tmp)/'log',2,
                    delivery_path=Path(tmp)/'flow-result.json')
            self.assertEqual(result['exit_code'],1)
            self.assertEqual(result['capture_finalization']['status'],'failed')
            self.assertEqual(result['capture_finalization']['verified_delivery'],proof)
            self.assertIsNone(result['capture_finalization']['seconds'])

    def test_relative_paths_are_resolved_before_child_cwd_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);engine=root/'engine';experiment=root/'experiment'
            engine.mkdir();experiment.mkdir()
            (engine/'run_flow.py').write_text('# frozen',encoding='utf-8')
            source=root/'input.cir';source.write_text('* source',encoding='utf-8')
            manifest,standard=root/'manifest.json',root/'standard.json'
            rsi.save(manifest,{});rsi.save(standard,{})
            rsi.save(experiment/'split.json',{'pilot':['T'],'holdout':[]})
            rsi.save(experiment/'protocol.json',{'manifest':str(manifest),'manifest_sha256':rsi.file_hash(manifest),
                'evaluator':str(standard),'evaluator_sha256':rsi.file_hash(standard),
                'split_sha256':rsi.file_hash(experiment/'split.json'),'resources':{},'parameters':[], 'seconds':120,
                'inputs':{'T':{'source':str(source),'sha256':rsi.file_hash(source),'size_bin':'small','cell':None}}})
            args=SimpleNamespace(experiment=Path('experiment'),engine=Path('engine'),supplement=None,cases='T',
                final=False,label='test',subset='pilot',recovery_experiment='off',power_experiment='off')
            cwd=Path.cwd()
            try:
                os.chdir(root)
                with patch.object(rsi,'execute_owned',return_value={'exit_code':1,'status':'failed','total_seconds':0}) as run, \
                        patch.object(rsi.sys,'path',list(sys.path)):
                    rsi.run_cases(args)
                command,child_cwd=run.call_args.args[:2]
                self.assertEqual(Path(command[5]),engine/'run_flow.py')
                self.assertEqual(child_cwd,engine)
                self.assertEqual(Path(command[-1]),experiment/'runs/test/T/attempt-01')
            finally:
                os.chdir(cwd)


if __name__ == '__main__':
    unittest.main()

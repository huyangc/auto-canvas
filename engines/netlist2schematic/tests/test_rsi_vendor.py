"""Refreshing one experiment must not erase another experiment's provenance."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace


spec = importlib.util.spec_from_file_location('rsi_vendor_tool',
    Path(__file__).resolve().parents[1] / 'tools/rsi_vendor.py')
vendor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vendor)


class VendorTaskSectionTests(unittest.TestCase):
    def test_refreshing_an_old_task_preserves_later_tasks_verbatim(self):
        following = '## RSI-round3 local experiment\n\nKeep this source and hash evidence.\n'
        ledger = '# Provenance\n\n## RSI-eval100 local experiment\n\nOld body.\n\n' + following
        revised = vendor.replace_task_section(ledger, 'RSI-eval100',
            '## RSI-eval100 local experiment\n\nUpdated body.\n')
        self.assertIn('Updated body.', revised)
        self.assertNotIn('Old body.', revised)
        self.assertTrue(revised.endswith(following))

    def test_middle_replacement_preserves_prefix_and_unrelated_suffix(self):
        prefix = '# Provenance\n\n## First\n\nFirst body.\n\n'
        suffix = '## Third\n\nThird body.\n'
        ledger = prefix + '## selected local experiment\n\n### Detail\nOld.\n\n' + suffix
        section = '## selected local experiment\n\nNew.\n'
        revised = vendor.replace_task_section(ledger, 'selected', section)
        self.assertEqual(prefix + section + '\n' + suffix, revised)
        self.assertEqual(revised, vendor.replace_task_section(revised, 'selected', section))

    def test_new_task_appends_without_replacing_existing_tasks(self):
        ledger = '# Provenance\n\n## Existing\n\nKeep.\n'
        section = '## another.task local experiment\n\nAdded.\n'
        revised = vendor.replace_task_section(ledger, 'another.task', section)
        self.assertEqual(ledger + '\n' + section, revised)

    def test_refresh_keeps_later_sections_and_records_explicit_replay_arguments(self):
        with tempfile.TemporaryDirectory() as folder:
            engine = Path(folder)/'engines/netlist2schematic'
            engine.mkdir(parents=True)
            later = '## RSI-round3 local experiment\n\nMust remain unchanged.\n'
            (engine/'LOCAL_CHANGES.md').write_text(
                '# Ledger\n\n## RSI-eval100 local experiment\n\nOld.\n\n' + later, encoding='utf-8')
            (engine/'VENDOR.json').write_text(json.dumps({'files': {}, 'upstream': 'unchanged'}), encoding='utf-8')
            code = b'VALUE = 1\n'
            (engine/'sample.py').write_bytes(code)
            with patch.object(vendor.subprocess, 'check_output', side_effect=[
                    'task-branch\n', 'base-sha\n', 'engines/netlist2schematic/sample.py\n', '']), \
                 patch.object(vendor.subprocess, 'run', return_value=SimpleNamespace(returncode=0)):
                vendor.refresh(engine, 'unused-git', 'base-sha',
                    task='RSI-eval100', branch='task-branch', report='docs/result.md')
            ledger = (engine/'LOCAL_CHANGES.md').read_text(encoding='utf-8')
            manifest = json.loads((engine/'VENDOR.json').read_text(encoding='utf-8'))
            self.assertTrue(ledger.endswith(later))
            for argument in ('--task "RSI-eval100"', '--branch "task-branch"',
                             '--report "docs/result.md"', '--base "base-sha"'):
                self.assertIn(argument, ledger)
            self.assertEqual('unchanged', manifest['upstream'])
            self.assertEqual(hashlib.sha256(ledger.encode()).hexdigest(), manifest['localChangesSha256'])
            self.assertEqual(hashlib.sha256(code).hexdigest(), manifest['files']['sample.py']['local']['sha256'])

    def test_wrong_checkout_old_task_base_and_nonancestor_are_rejected_before_writes(self):
        for mode in ('checkout', 'old_branch', 'old_base', 'nonancestor'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder:
                engine = Path(folder)/'engines/netlist2schematic'
                engine.mkdir(parents=True)
                ledger = '# Ledger\n\n## task local experiment\n\n'
                if mode == 'old_branch':
                    ledger += 'Task branch: `old-branch`.\n'
                elif mode == 'old_base':
                    ledger += 'Task branch: `task-branch`.\n--base "old-base"\n'
                manifest = '{"files": {}}'
                (engine/'LOCAL_CHANGES.md').write_text(ledger, encoding='utf8')
                (engine/'VENDOR.json').write_text(manifest, encoding='utf8')
                outputs = ['wrong-branch\n' if mode == 'checkout' else 'task-branch\n',
                           'base-sha\n', 'old-base-sha\n']
                with patch.object(vendor.subprocess, 'check_output', side_effect=outputs), \
                     patch.object(vendor.subprocess, 'run', return_value=SimpleNamespace(
                         returncode=1 if mode == 'nonancestor' else 0)):
                    with self.assertRaises(ValueError):
                        vendor.refresh(engine, 'unused-git', 'base-sha',
                            task='task', branch='task-branch', report='docs/result.md')
                self.assertEqual((engine/'LOCAL_CHANGES.md').read_text(encoding='utf8'), ledger)
                self.assertEqual((engine/'VENDOR.json').read_text(encoding='utf8'), manifest)


if __name__ == '__main__':
    unittest.main()

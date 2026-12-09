"""Supplemental cases cannot silently alter the frozen main comparison."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parents[1]/'tools'
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location('layout_roster', TOOLS/'rsi_layout_routing.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class FrozenRosterTests(unittest.TestCase):
    def test_supplement_is_distinct_and_all_files_are_immutable(self):
        protocol = dict(inputs={'E001': {}}, manifest_sha256='main', split_sha256='split')
        self.assertIs(runner.frozen_inputs(protocol), protocol['inputs'])
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            case = root/'case'
            case.mkdir()
            (case/'input.cir').write_text('R1 a 0 1k\n', encoding='utf8')
            (case/'gt.svg').write_text('<svg/>', encoding='utf8')
            data = dict(main_manifest_sha256='main', split_sha256='split', cases=[dict(
                tag='S1', folder='case', source=str(case/'input.cir'),
                sha256=runner.file_hash(case/'input.cir'),
                files={n: runner.file_hash(case/n) for n in ('input.cir', 'gt.svg')})])
            path = root/'manifest.json'
            runner.save(path, data)
            self.assertEqual(set(runner.frozen_inputs(protocol, path)), {'S1'})
            data['cases'][0]['tag'] = 'E001'
            runner.save(path, data)
            with self.assertRaisesRegex(ValueError, 'distinct'):
                runner.frozen_inputs(protocol, path)
            data['cases'][0]['tag'] = 'S1'
            runner.save(path, data)
            (case/'gt.svg').write_text('<svg>changed</svg>', encoding='utf8')
            with self.assertRaisesRegex(ValueError, 'changed'):
                runner.frozen_inputs(protocol, path)


if __name__ == '__main__':
    unittest.main()

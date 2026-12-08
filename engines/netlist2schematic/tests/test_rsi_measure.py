import importlib.util
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from rsi_measure import canonical_dependencies


class ResourceRelocationTests(unittest.TestCase):
    def test_only_identical_engine_relative_resources_relocate(self):
        a, b = Path('/frozen/engine').resolve(), Path('/trial/engine').resolve()
        source = {'input.cir':'source_hash'}
        expected = {'source_files':source, 'resource_files':{str(a/'symbol-geometry.json'):'hash'}}
        actual = {'source_files':source, 'resource_files':{str(b/'symbol-geometry.json'):'hash'}}
        self.assertEqual(canonical_dependencies(expected, [a,b]), canonical_dependencies(actual, [a,b]))
        actual['resource_files'][str(b/'symbol-geometry.json')] = 'changed'
        self.assertNotEqual(canonical_dependencies(expected, [a,b]), canonical_dependencies(actual, [a,b]))

    def test_unknown_root_or_renamed_resource_cannot_match_by_hash_alone(self):
        a, b = Path('/frozen/engine').resolve(), Path('/trial/engine').resolve()
        base = {'source_files':{}, 'resource_files':{str(a/'symbol-geometry.json'):'hash'}}
        for path in (b/'renamed.json', Path('/untrusted/engine/symbol-geometry.json').resolve()):
            candidate = {'source_files':{}, 'resource_files':{str(path):'hash'}}
            self.assertNotEqual(canonical_dependencies(base, [a,b]), canonical_dependencies(candidate, [a,b]))


if __name__ == '__main__':
    unittest.main()

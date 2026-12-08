"""Unresolved passive islands reuse existing flexible moves and active locks."""
import contextlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from netlist2schematic.layout.structured_placement import create_candidates

FLAGS=dict(NETLIST2SCHEMATIC_RSI_PARTIAL='known-modules',NETLIST2SCHEMATIC_RSI_BRIDGE='two-ended',
    NETLIST2SCHEMATIC_RSI_POWER='directional')
SOURCE='''Mu out g1 mid 0 NMOS
Ml below g2 0 0 NMOS
Linline mid below 1n
Cload out 0 1p
Ra g1 hub 1k
Rb g2 hub 1k
Rc aux hub 1k
.end
'''


def candidate(source,mode,iterations=0):
    with tempfile.TemporaryDirectory() as temporary:
        path=Path(temporary)/'input.cir';path.write_text(source,encoding='utf-8')
        with patch.dict(os.environ,{**FLAGS,'NETLIST2SCHEMATIC_RSI_DEFERRED':mode}),contextlib.redirect_stdout(io.StringIO()),patch(
                'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A* during layout')):
            return list(create_candidates(path,iterations=iterations,seed=17,passive_skeleton='auto',candidate_ids=[2]))[0]


class DeferredLayoutTests(unittest.TestCase):
    def test_real_candidate_uses_flexible_passives_while_active_rows_stay_locked(self):
        old=candidate(SOURCE,'off');new=candidate(SOURCE,'flexible-core',300)
        self.assertIsNotNone(old[0],old[-1].get('generation_skipped'))
        self.assertIsNotNone(new[0],new[-1].get('generation_skipped'))
        report=new[-1]['passive_skeleton']['deferred_layout']
        self.assertEqual(report['policy'],'flexible')
        self.assertEqual(set(report['movable_ids']),{'Ra','Rb','Rc'})
        self.assertEqual(set(report['fixed_rows']),{'Mu','Ml'})
        self.assertEqual(old[2],new[2])
        self.assertEqual(set(new[3]),{'Mu','Ml','Linline','Cload','Ra','Rb','Rc'})
        self.assertLess(new[0].cell_of[new[3]['Mu']][0],new[0].cell_of[new[3]['Ml']][0])
        self.assertEqual(len(set(new[0].cell_of)),7)

    def test_fully_recognized_modules_keep_original_positions_and_random_stream(self):
        source='\n'.join(line for line in SOURCE.splitlines() if not line.startswith(('Ra ','Rb ','Rc ')))+'\n'
        old=candidate(source,'off',90);new=candidate(source,'flexible-core',90)
        self.assertIsNotNone(new[0])
        self.assertNotIn('deferred_layout',new[-1]['passive_skeleton'])
        self.assertEqual(old[0].cell_of,new[0].cell_of)
        self.assertEqual(old[0].orient,new[0].orient)
        self.assertEqual([old[0].pos_of(i) for i in range(len(old[1]))],
                         [new[0].pos_of(i) for i in range(len(new[1]))])


if __name__=='__main__':unittest.main()

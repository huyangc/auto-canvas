"""Partial recognition preserves known modules without losing unresolved ports."""
from copy import deepcopy
import contextlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tests.test_passive_placement import mos,resistor
from tests.test_series_alignment import PAR
from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.recognition.circuit_structures import analyze_structures
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan
from netlist2schematic.plugins.passive_skeleton.partial_plan import preserve_known_modules
from netlist2schematic.layout.structured_placement import create_candidates

FLAG='NETLIST2SCHEMATIC_RSI_PARTIAL'


def circuit():
    return dict(upper=mos('out','g1','mid'),lower=mos('below','g2'),
        inline=resistor('mid','below'),load=resistor('out','0','C'),
        branch_a=resistor('g1','hub'),branch_b=resistor('g2','hub'),branch_c=resistor('aux','hub'))


def planned(devices,flag):
    doc=to_document(devices)
    with patch.dict(os.environ,{FLAG:flag}):
        return compile_plan(PAR,devices,doc['components'],doc['nets'],analyze_structures(devices))


class PartialModuleTests(unittest.TestCase):
    def test_unknown_island_stays_in_core_and_coverage_denominator_is_unchanged(self):
        devices=circuit();before=deepcopy(devices)
        old=planned(devices,'off');new=planned(devices,'known-modules')
        self.assertFalse(old['applicable']);self.assertTrue(new['applicable'])
        self.assertEqual(new['guest_ids'],old['guest_ids'])
        self.assertEqual(new['guest_count'],5);self.assertEqual(new['covered_count'],2)
        self.assertEqual(new['embedded_guest_ids'],['inline','load'])
        self.assertEqual(set(new['core_ids']),{'upper','lower','branch_a','branch_b','branch_c'})
        self.assertEqual(new['groups'],old['groups']);self.assertEqual(new['skipped'],old['skipped'])
        self.assertEqual(devices,before);self.assertEqual(new['electrical_node_merges'],[])

    def test_off_fully_covered_no_coverage_and_unanchored_cases_are_unchanged(self):
        devices=circuit();doc=to_document(devices);old=planned(devices,'off')
        with patch.dict(os.environ,{FLAG:'off'}):
            self.assertIs(preserve_known_modules(old,doc['components']),old)
        for selected in ({n:d for n,d in devices.items() if not n.startswith('branch_')},
                         {n:d for n,d in devices.items() if n not in ('inline','load')}):
            self.assertEqual(planned(selected,'off'),planned(selected,'known-modules'))
        blocked=deepcopy(old);blocked['groups'][0]['role']='unanchored'
        with patch.dict(os.environ,{FLAG:'known-modules'}):
            self.assertIs(preserve_known_modules(blocked,doc['components']),blocked)

    def test_renaming_reordering_and_polarity_dual_preserve_partition(self):
        original=circuit()
        mapped={n:'new_'+n[::-1] for n in original}
        renamed={mapped[n]:{k:('wire_'+v if k in ('d','g','s','a','b') and v!='0' else
            'PMOS' if k=='type' and v=='NMOS' else v) for k,v in d.items()}
                 for n,d in reversed(list(original.items()))}
        a=planned(original,'known-modules');b=planned(renamed,'known-modules')
        self.assertEqual({mapped[n] for n in a['embedded_guest_ids']},set(b['embedded_guest_ids']))
        self.assertEqual({mapped[n] for n in a['core_ids']},set(b['core_ids']))

    def test_closed_island_keeps_original_candidate_path_and_all_ports(self):
        source='''Mcore out gate 0 0 NMOS
Rload out vdd 1k
Ra xa xb 1k
Rb xb xc 2k
Rc xc xa 3k
.end
'''
        with tempfile.TemporaryDirectory() as temporary:
            path=Path(temporary)/'closed-island.cir';path.write_text(source,encoding='utf-8')
            results=[]
            for mode in ('off','known-modules'):
                with patch.dict(os.environ,{FLAG:mode}),contextlib.redirect_stdout(io.StringIO()),patch(
                        'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A* in layout')):
                    results.append(list(create_candidates(path,iterations=0,seed=17,
                        passive_skeleton='auto',candidate_ids=[2]))[0])
            self.assertEqual(path.read_text(encoding='utf-8'),source)
        old,new=results
        self.assertIsNotNone(old[0],old[-1]);self.assertIsNotNone(new[0],new[-1])
        self.assertEqual(old[0].cell_of,new[0].cell_of)
        self.assertEqual(old[0].orient,new[0].orient)
        self.assertEqual(old[1:4],new[1:4])
        self.assertEqual(set(new[3]),{'Mcore','Rload','Ra','Rb','Rc'})
        self.assertEqual(set(new[2]['xa']),{('Ra','1'),('Rc','2')})
        devices=dict(core=mos('out','gate'),load=resistor('out','vdd'),
            a=resistor('xa','xb'),b=resistor('xb','xc'),c=resistor('xc','xa'))
        for parts in (devices,dict(reversed(list(devices.items())))):
            before=planned(parts,'off');after=planned(parts,'known-modules')
            self.assertFalse(after['applicable']);self.assertEqual(before,after)
            self.assertTrue(any(not row['ports'] for row in after['skipped']))

    def test_public_candidate_preserves_all_original_devices_and_nodes(self):
        source='''Mupper out g1 mid 0 NMOS
Mlower below g2 0 0 NMOS
Rinline mid below 1k
Cload out 0 1p
Ra g1 hub 1k
Rb g2 hub 1k
Rc aux hub 1k
.end
'''
        with tempfile.TemporaryDirectory() as temporary:
            path=Path(temporary)/'mixed.cir';path.write_text(source,encoding='utf-8')
            with patch.dict(os.environ,{FLAG:'known-modules'}),contextlib.redirect_stdout(io.StringIO()),patch(
                    'netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A* in layout')):
                results=list(create_candidates(path,iterations=0,seed=17,passive_skeleton='auto',candidate_ids=[2]))
            self.assertEqual(path.read_text(encoding='utf-8'),source)
        self.assertEqual(len(results),1)
        placement,comps,nets,index,metadata=results[0]
        self.assertIsNotNone(placement,metadata)
        self.assertEqual(set(index),{'Mupper','Mlower','Rinline','Cload','Ra','Rb','Rc'})
        self.assertEqual(len(set(placement.cell_of)),7)
        self.assertEqual(set(metadata['passive_skeleton']['plan']['partial_modules']['deferred']),{'Ra','Rb','Rc'})
        self.assertFalse(metadata['passive_layout']['core_only_sa'])
        self.assertEqual(set(nets['hub']),{('Ra','2'),('Rb','2'),('Rc','2')})


if __name__=='__main__':unittest.main()

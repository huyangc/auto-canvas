from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from types import SimpleNamespace
from unittest.mock import patch

from drafts import make_draft,selection_key,choose_payloads,write_atomic


def payload(candidate='2',complete=False,progress=.5,structure=None):
    return dict(selected_candidate=candidate,source_hash='source',result_kind='complete' if complete else 'editable_draft',
        validation=dict(geometry_valid=True,complete=complete),metrics=dict(bends=50,crossings=10,wirelength=1000),
        draft=dict(structure_rank=structure or [0,0,0,0],connected_terminal_fraction=progress,
            completed_nets=3,remaining_connections=4))


class DraftSelectionTests(unittest.TestCase):
    def test_complete_result_always_outranks_any_partial_progress(self):
        self.assertLess(selection_key(payload(complete=True)),selection_key(payload(progress=1)))

    def test_drafts_compare_structure_then_real_terminal_progress(self):
        self.assertLess(selection_key(payload(progress=.6)),selection_key(payload(progress=.4)))
        self.assertLess(selection_key(payload(progress=.2)),selection_key(payload(progress=.9,structure=[1,0,0,0])))

    def test_holes_break_progress_ties_but_fork_intrusions_still_matter(self):
        more=payload(progress=.7,structure=[0,0,0,3])
        self.assertLess(selection_key(more),selection_key(payload(progress=.4)))
        self.assertLess(selection_key(payload(progress=.7)),selection_key(more))
        intrusion=payload(progress=.9,structure=[0,0,0,0,1,0,0,0])
        self.assertLess(selection_key(more),selection_key(intrusion))
        off_center=payload(progress=.9,structure=[0,0,0,0,0,1,10,50])
        self.assertLess(selection_key(off_center),selection_key(more))
        self.assertLess(selection_key(payload(progress=.9)),selection_key(off_center))

    def test_checkpoint_measures_fork_intrusion_and_stem_position(self):
        # The two leaves span columns 0..2, with a third transistor between
        # them. The stem sits one column beyond their interval.
        names=['left','right','intruder','stem']
        comps=[dict(id=name,symbol='nmos') for name in names]
        index={name:i for i,name in enumerate(names)}
        fork=dict(stem='stem',pin='D',branches=[
            dict(device='left',pin='S'),dict(device='right',pin='S')])
        plan=dict(ownership={},lanes=[],regions=[],original_rows={},
                  coverage=dict(column_devices=0),continuation_edges=[],fork_domains=[fork])
        cells=[(0,0),(0,2),(0,1),(1,3)]
        placement=SimpleNamespace(branch_plan=plan,cell_of=cells,comps=comps,
            pin_world=lambda i,pin:(cells[i][1],cells[i][0]))
        # Only stub the independent wire exporter and scene. Use the real
        # branch validation, fork measurement and checkpoint assembly.
        rules='netlist2schematic.routing.routing_rules.'
        with patch(rules+'build_scene',return_value=SimpleNamespace(pins={})), \
             patch(rules+'static_shape_conflicts',return_value=[]), \
             patch(rules+'analyze_routes',return_value=dict(violations=[])), \
             patch('netlist2schematic.routing.sa_routing.measure_routes',return_value={}), \
             patch('engine_export.export_context',return_value={}):
            result=make_draft(None,(placement,comps,{},index,{}),None,
                              dict(components=names),None,'2')
        self.assertEqual(result['draft']['structure_rank'],[0,0,0,0,1,1,1,2])

    def test_atomic_checkpoints_ignore_incomplete_temporary_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder=Path(temporary)
            write_atomic(folder/'candidate-2-wire-plan.json',payload())
            (folder/'candidate-3-wire-plan.json.tmp').write_text('{',encoding='utf8')
            self.assertEqual(choose_payloads(folder,'source')[0]['selected_candidate'],'2')
            self.assertFalse((folder/'candidate-2-wire-plan.json.tmp').exists())

    def test_foreign_sources_candidate_one_and_unsafe_artifacts_are_rejected(self):
        for change in ('source','candidate','geometry'):
            with self.subTest(change=change),tempfile.TemporaryDirectory() as temporary:
                value=payload()
                if change=='source':value['source_hash']='other'
                elif change=='candidate':value['selected_candidate']='1'
                else:value['validation']['geometry_valid']=False
                write_atomic(Path(temporary)/'candidate-2-wire-plan.json',value)
                with self.assertRaises(ValueError):choose_payloads(temporary,'source')

    def test_empty_checkpoint_set_does_not_invent_a_drawing(self):
        with tempfile.TemporaryDirectory() as temporary:self.assertIsNone(choose_payloads(temporary,'source'))


if __name__=='__main__':unittest.main()

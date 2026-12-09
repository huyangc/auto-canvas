"""Normal module prefilter keeps the real frame and independent safety checks."""
from copy import deepcopy
import os
from time import perf_counter
import unittest
from unittest.mock import patch

from tests.test_terminal_slots import incumbent, OPTIONS
from tests.test_passive_placement import mos, resistor
from tests.test_series_alignment import PAR
from netlist2schematic.plugins.passive_skeleton.normal_choice import refine_modules
from netlist2schematic.plugins.passive_skeleton.module_alternatives import frame_preserved
from netlist2schematic.plugins.passive_skeleton.module_connections import check_guides
from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
from netlist2schematic.routing.sa_routing import final_route

FLAG='NETLIST2SCHEMATIC_RSI_MODULE_ACCESS'


def bridge(rename=False, mirror=False, offset=(0,0)):
    devices=dict(A=mos('left','ga'),B=mos('right','gb'),
                 R=resistor('left','middle'),C=resistor('middle','right','C'))
    cells=dict(A=(1,1),B=(1,5))
    orient=dict(A=0,B=0)
    names={n:('renamed_'+n if rename else n) for n in devices}
    if mirror:
        cells={n:(row,6-col) for n,(row,col) in cells.items()}
        orient={n:o^1 for n,o in orient.items()}
    if rename:
        fields={'d','g','s','bulk','a','b'}
        devices={names[n]:{k:('signal_'+v if k in fields and v not in ('0','vdd') else v)
            for k,v in d.items()} for n,d in reversed(list(devices.items()))}
        cells={names[n]:v for n,v in cells.items()}
        orient={names[n]:v for n,v in orient.items()}
    args=incumbent(devices,cells,orient)
    if offset!=(0,0):
        frame=args[0]
        frame.column_x=[x+offset[0] for x in frame.column_x]
        frame.row_y=[y+offset[1] for y in frame.row_y]
        move=lambda p: tuple(p[k]+offset[k] for k in (0,1))
        for guide in frame.passive_module_guides.values():
            guide['ports']=[move(p) for p in guide['ports']]
            for field in ('routes','internal_routes'):
                guide[field]={n:[(move(a),move(b)) for a,b in segments]
                              for n,segments in guide[field].items()}
    return args


def refine(args,mode='prefilter',**kwargs):
    with patch.dict(os.environ,{FLAG:mode}):
        return refine_modules(PAR,*args,OPTIONS,seconds=kwargs.pop('seconds',1),**kwargs)


class NormalModuleAccessTests(unittest.TestCase):
    def test_complete_series_bridge_preserves_core_and_routes_independently(self):
        args=bridge()
        before=deepcopy(args[0].__dict__)
        with patch('netlist2schematic.routing.orthogonal_router._find_path',side_effect=AssertionError('No A* in placement')):
            after,report=refine(args)
        self.assertEqual(report['pose_filter'],'body-and-fixed-exit-v1')
        self.assertTrue(frame_preserved(args[0],after,args[0].layout_guest_ids))
        self.assertEqual(args[0].passive_local_offsets,before['passive_local_offsets'])
        self.assertEqual(check_guides(PAR,after,args[2],args[3],OPTIONS),[])
        faults=_static_faults(PAR,after,args[2],args[3],OPTIONS,None)
        self.assertFalse(faults['count'] or faults['hard'])
        self.assertTrue(final_route(PAR,args[2],after,args[3],deadline=perf_counter()+5)[2]['valid'])
        self.assertLessEqual(report['trials'],64)
        self.assertTrue(all(m['trials']<=16 for m in report['modules']))

    def test_rename_reorder_mirror_and_translation_keep_the_same_safety_contract(self):
        for changes in (dict(rename=True),dict(mirror=True),dict(offset=(220,340))):
            with self.subTest(changes=changes):
                args=bridge(**changes)
                after,report=refine(args)
                self.assertTrue(frame_preserved(args[0],after,args[0].layout_guest_ids))
                self.assertEqual(check_guides(PAR,after,args[2],args[3],OPTIONS),[])
                self.assertEqual(after.comps,args[0].comps)

    def test_fixed_guests_expiry_and_failed_checks_keep_the_incumbent(self):
        args=bridge()
        for kwargs in (dict(seconds=0),dict(deadline=perf_counter()-1),dict(max_trials=0)):
            after,report=refine(args,**kwargs)
            self.assertIs(after,args[0])
            self.assertFalse(report['applied'])
        faults=dict(count=1,hard={'body_overlap'},violations=[])
        with patch('netlist2schematic.plugins.preflight.placement_preflight._static_faults',return_value=faults):
            after,report=refine(args)
        self.assertIs(after,args[0])
        args[0].fixed={args[3]['R']}
        after,report=refine(args)
        self.assertIs(after,args[0])
        self.assertIn('fixed_guest',[r['reason'] for r in report['skipped']])

    def test_explicit_off_keeps_the_historical_baseline_and_does_not_annotate_new_policy(self):
        args=bridge()
        with patch.dict(os.environ,{'NETLIST2SCHEMATIC_RSI_DEFAULTS':'off'},clear=True):
            before,_=refine_modules(PAR,*args,OPTIONS)
        after,report=refine(args,mode='off')
        self.assertNotIn('pose_filter',report)
        self.assertEqual(before.orient,after.orient)
        self.assertEqual(before.passive_local_offsets,after.passive_local_offsets)
        self.assertEqual(before.passive_module_guides,after.passive_module_guides)


if __name__=='__main__':
    unittest.main()

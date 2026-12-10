"""Real port forks constrain placement, not electrical semantics or routing."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch
from time import perf_counter

from tests.test_branch_organization import frame, mos, prepare
from netlist2schematic.layout import structured_placement as sp
from netlist2schematic.plugins.organization import branch_layout as org, fork_domains as forks


def example():
    devices = dict(a=mos('oa', 'ia', 'tail'), b=mos('ob', 'ib', 'tail'),
                   t=mos('tail', 'bias', '0'), remote=mos('out', 'other', '0'))
    return devices, frame(devices, dict(a=(0,1), b=(0,3), t=(1,7), remote=(0,7)))


class ForkDomainTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {forks.FLAG: 'port-intervals'})
        self.env.start(); self.addCleanup(self.env.stop)

    def test_real_ports_and_projection_preserve_active_frame(self):
        dev, case = example(); pl, cc, nn, ii, ss = case
        plan = org.build_plan(sp.par, pl, cc, nn, ii, dev, ss)
        self.assertEqual(len(plan['fork_domains']), 1)
        self.assertFalse(plan['continuation_edges'])
        relation = plan['fork_domains'][0]
        self.assertEqual(relation['stem'], 't')
        self.assertEqual({p['device'] for p in relation['branches']}, {'a', 'b'})
        pl.branch_plan = plan; pl.branch_index = ii
        old = deepcopy(pl.cell_of); old_ports = deepcopy(nn)
        forks.project(pl, ii, plan['fork_domains'], set())
        self.assertEqual(pl.cell_of[ii['t']], (1, 2))
        self.assertTrue(all(pl.cell_of[ii[n]] == old[ii[n]] for n in ('a','b','remote')))
        self.assertEqual(nn, old_ports)
        self.assertTrue(pl.blocks_contiguous())

    def test_ground_and_control_fanout_are_not_forks(self):
        dev = dict(a=mos('oa','bias','0'), b=mos('ob','bias','0'), t=mos('oc','bias','0'))
        pl,cc,nn,ii,ss=frame(dev, dict(a=(0,1),b=(0,3),t=(1,2)))
        plan=org.build_plan(sp.par,pl,cc,nn,ii,dev,ss)
        self.assertNotIn('fork_domains',plan)

    def test_multiple_stems_mixed_branches_and_tied_ports_skip(self):
        for change in ('second_stem','mixed','tied','same_row'):
            dev,case=example();pos={n:case[0].cell_of[case[3][n]] for n in dev}
            if change=='second_stem':dev['extra']=mos('tail','bias2','0');pos['extra']=(1,4)
            elif change=='mixed':dev['b']['type']='pmos'
            elif change=='tied':dev['a']['d']='tail'
            else:pos['t']=(0,6)
            pl,cc,nn,ii,ss=frame(dev,pos)
            plan=org.build_plan(sp.par,pl,cc,nn,ii,dev,ss)
            self.assertNotIn('fork_domains',plan,change)

    def test_fixed_stem_and_deadline_leave_state_unchanged(self):
        dev,case=example();pl,cc,nn,ii,ss=case
        plan=org.build_plan(sp.par,pl,cc,nn,ii,dev,ss)
        pl.branch_plan=plan;pl.branch_index=ii;before=deepcopy(pl.cell_of)
        forks.project(pl,ii,plan['fork_domains'],{ii['t']})
        self.assertEqual(pl.cell_of,before)
        forks.project(pl,ii,plan['fork_domains'],set(),deadline=perf_counter()-1)
        self.assertEqual(pl.cell_of,before)
        self.assertEqual(pl.comp_at,{p:i for i,p in enumerate(before)})

    def test_bjt_dual_and_rename_translation_equivalence(self):
        for typ in ('nmos','pmos','npn','pnp'):
            dev,case=example();pos={n:case[0].cell_of[case[3][n]] for n in dev}
            for n,d in dev.items():
                d['type']=typ
                if typ in ('npn','pnp'):
                    dev[n]=dict(cls='BJT',type=typ,c=d['d'],b=d['g'],e=d['s'],model=typ)
            names={n:'unit'+str(k) for k,n in enumerate(reversed(list(dev)))}
            changed={names[n]:{k:('renamed_'+v if k in ('d','s','g','c','b','e') and v!='0' else v)
                                for k,v in d.items()} for n,d in reversed(list(dev.items()))}
            pl,cc,nn,ii,ss=frame(changed,{names[n]:p for n,p in pos.items()})
            pl.column_x=[1000+x for x in pl.column_x];pl.row_y=[500+y for y in pl.row_y]
            plan=org.build_plan(sp.par,pl,cc,nn,ii,changed,ss)
            self.assertEqual(len(plan['fork_domains']),1)
            self.assertEqual(plan['fork_domains'][0]['stem'],names['t'])

    def test_sa_preserves_rows_owners_and_rollback_without_astar(self):
        dev,case=example();pl,alignment,report=prepare(dev,case)
        self.assertTrue(report['applied']);self.assertIn('fork_domains',pl.branch_plan)
        rows=list(pl.row_of);contract=deepcopy(pl.branch_plan['terminal_contract'])
        with patch('netlist2schematic.routing.orthogonal_router.route_scene',side_effect=AssertionError('A*')):
            for k in range(300):
                before=deepcopy(pl.cell_of),list(pl.orient)
                old=pl.propose()
                sp._estimate(pl,case[2],case[3],alignment,[])
                self.assertTrue(org.valid(pl));self.assertEqual(pl.row_of,rows)
                if old is not None and k%2:
                    pl.set_state(*old)
                    self.assertEqual((pl.cell_of,pl.orient),before)
                self.assertEqual(pl.comp_at,{p:i for i,p in enumerate(pl.cell_of)})
        self.assertEqual(pl.branch_plan['terminal_contract'],contract)

    def test_switch_off_has_no_fork_fields_or_extra_estimate(self):
        with patch.dict(os.environ,{forks.FLAG:'off'}):
            dev,case=example();pl,alignment,report=prepare(dev,case)
            self.assertNotIn('fork_domains',report['plan'])
            _,m=sp._estimate(pl,case[2],case[3],alignment,[])
            self.assertNotIn('fork_regularization',m)

    def test_mirror_preserves_cost(self):
        dev,case=example();pl,alignment,report=prepare(dev,case);ii=case[3]
        before=forks.score(pl,ii,pl.branch_plan['fork_domains'])[0]
        pl.set_state([(r,pl.cols-1-c) for r,c in pl.cell_of],[1-o for o in pl.orient])
        after=forks.score(pl,ii,pl.branch_plan['fork_domains'])[0]
        self.assertAlmostEqual(before,after)

"""Global block order proposals leave membership and geometry to old guards."""
from copy import deepcopy
import itertools
import os
from time import perf_counter
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.organization.region_order import propose, FLAG


def fixture(names, edges, widths=None):
    widths = widths or dict.fromkeys(names, 1)
    regions = [dict(id=n, members=[n+str(k) for k in range(widths[n])]) for n in names]
    cells = {member: (0, c) for c, r in enumerate(regions) for member in r['members']}
    return dict(regions=regions, region_edges=[dict(a=a,b=b,weight=w) for a,b,w in edges]), cells


def cost(plan, cells, order):
    widths = {r['id']: len(r['members']) for r in plan['regions']}
    centers, x = {}, 0.
    for name in order:
        centers[name] = x + widths[name]/2
        x += widths[name]+1
    return sum(e['weight']*abs(centers[e['a']]-centers[e['b']]) for e in plan['region_edges'])


class RegionOrderTests(unittest.TestCase):
    def test_complete_chain_order_and_original_membership(self):
        plan,cells=fixture('acbd',[('a','b',4),('b','c',4),('c','d',4)])
        original=deepcopy(plan),deepcopy(cells)
        orders,report=propose(plan,cells)
        self.assertIn(orders[0], [('a','b','c','d'),('d','c','b','a')])
        self.assertEqual((plan,cells),original)
        self.assertTrue(report['completed'])
        self.assertEqual(report['electrical_edges_added'],[])

    def test_weighted_width_cost_matches_exhaustive_small_graph(self):
        plan,cells=fixture('abcde',[('a','b',2),('b','c',4),('c','d',4),('b','e',2)],
                           dict(a=1,b=2,c=1,d=3,e=1))
        orders,report=propose(plan,cells,beam_width=64)
        optimum=min(cost(plan,cells,o) for o in itertools.permutations('abcde'))
        self.assertAlmostEqual(cost(plan,cells,orders[0]),optimum)
        self.assertAlmostEqual(report['cost'],optimum)

    def test_deadline_yields_no_incomplete_proposal(self):
        plan,cells=fixture('abcd',[('a','b',4),('b','c',4),('c','d',4)])
        orders,report=propose(plan,cells,deadline=perf_counter()-1)
        self.assertEqual(orders,[]);self.assertFalse(report['completed'])

    def test_shared_control_only_is_not_a_layout_connection(self):
        plan,cells=fixture('abc',[('a','b',0),('b','c',0)])
        self.assertEqual(propose(plan,cells)[0],[])

    def test_renamed_reordered_translated_mirrored_geometry(self):
        plan,cells=fixture('abcd',[('a','b',2),('b','c',6),('c','d',3)])
        original=propose(plan,cells)[1]['cost'];rename=dict(zip('abcd','zyxw'))
        for mirrored in (False,True):
            new=deepcopy(plan)
            for region in new['regions']:
                region['id']=rename[region['id']]
                region['members']=[rename[n[0]]+n[1:] for n in region['members']]
            new['regions'].reverse()
            for edge in new['region_edges']:
                edge['a']=rename[edge['a']];edge['b']=rename[edge['b']]
            positions={rename[n[0]]+n[1:]:(r+5,100+(-c if mirrored else c)) for n,(r,c) in cells.items()}
            self.assertEqual(propose(new,positions)[1]['cost'],original)

    def test_beam_bounds_search_and_returns_every_region_once(self):
        names=[str(i) for i in range(20)]
        plan,cells=fixture(names,[(names[i],names[i+1],4) for i in range(19)])
        orders,report=propose(plan,cells,beam_width=8)
        self.assertEqual(set(orders[0]),set(names))
        self.assertLessEqual(report['expanded'],20*20*8)

    def test_seed_search_respects_existing_guards_and_off_path(self):
        from tests.test_branch_organization import frame, mos, prepare
        from netlist2schematic.plugins.organization import branch_layout as org
        devices = dict(a=mos('x','ia','tail'), b=mos('y','ib','tail'),
                       t=mos('tail','bias','0'), out=mos('o','x','0'),
                       ref=mos('bias','bias','0'))
        positions=dict(a=(0,0),b=(0,1),t=(1,0),out=(0,4),ref=(1,5))
        with patch.dict(os.environ,{FLAG:'off'}), patch(
                'netlist2schematic.plugins.organization.region_order.propose',side_effect=AssertionError('disabled')):
            old,_,report=prepare(devices,frame(devices,positions))
            self.assertNotIn('region_order_search',report)
        with patch.dict(os.environ,{FLAG:'port-cuts'}), patch(
                'netlist2schematic.routing.orthogonal_router.route_scene',side_effect=AssertionError('A*')):
            new,_,report=prepare(devices,frame(devices,positions))
            self.assertIn('region_order_search',report)
            self.assertTrue(org.valid(new));self.assertTrue(new.blocks_contiguous())
            self.assertEqual(new.row_of,old.row_of)

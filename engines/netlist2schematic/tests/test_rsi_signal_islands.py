"""Real geometry transactions for independent passive/source signal groups."""
from copy import deepcopy
import os
import time
import unittest
from unittest.mock import patch

from test_passive_placement import base_placement, resistor, source, mos, structured
from netlist2schematic.plugins.passive_skeleton.signal_islands import separate, signal_groups
from netlist2schematic.plugins.symmetry.symmetry_layout import _static_safe
from netlist2schematic.routing.routing_rules import RoutingOptions


def fixture():
    devices = dict(Ra=resistor('a', 'b'), Ca=resistor('b', '0', 'C'),
                   Rb=resistor('x', 'y'), Cb=resistor('y', '0', 'C'))
    return base_placement(devices, dict(Ra=(0, 0), Ca=(1, 3), Rb=(0, 2), Cb=(1, 1)))


class SignalIslandTests(unittest.TestCase):
    def test_groups_separate_with_real_static_geometry_and_unchanged_rows_pins(self):
        pl, comps, nets, index = fixture()
        original = deepcopy((pl.cell_of, pl.column_x, pl.orient, nets))
        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_ISLANDS='separate'), patch(
                'netlist2schematic.routing.orthogonal_router._find_path', side_effect=AssertionError('No A*')):
            new, report = separate(structured.par, pl, comps, nets, index)
        self.assertTrue(report['applied'], report)
        self.assertEqual(original, (pl.cell_of, pl.column_x, pl.orient, nets))
        self.assertEqual(pl.row_of, new.row_of)
        self.assertEqual(pl.orient, new.orient)
        self.assertTrue(_static_safe(structured.par, new, nets, index, RoutingOptions(), None))
        self.assertLess(max(new.pos_of(index[n])[0] for n in ('Ra', 'Ca')),
                        min(new.pos_of(index[n])[0] for n in ('Rb', 'Cb')))
        for i, comp in enumerate(comps):
            for pin in comp['nodes']:
                oldpoint = pl.pin_world(i, pin)
                newpoint = new.pin_world(i, pin)
                self.assertEqual(oldpoint[1], newpoint[1])
                self.assertAlmostEqual(newpoint[0]-oldpoint[0], new.pos_of(i)[0]-pl.pos_of(i)[0])

    def test_off_fixed_and_timeout_leave_input_untouched(self):
        for mode, fixed, timeout in [('off', False, False), ('separate', True, False), ('separate', False, True)]:
            pl, comps, nets, index = fixture()
            if fixed: pl.fixed = {0}
            with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_ISLANDS=mode):
                new, report = separate(structured.par, pl, comps, nets, index,
                    deadline=time.perf_counter()-1 if timeout else None)
            self.assertIs(new, pl)
            if timeout: self.assertEqual(report['stop_reason'], 'local_deadline')

    def test_signal_bridge_merges_groups_and_active_diagram_bypasses(self):
        devices = dict(Ra=resistor('a', 'b'), Ca=resistor('b', '0', 'C'),
                       Vb=source('VSRC', 'b', 'x'), Rb=resistor('x', '0'))
        pl, comps, nets, index = base_placement(devices, {n:(i, 0) for i,n in enumerate(devices)})
        self.assertEqual(len(signal_groups(structured.par, comps, nets, index)), 1)
        devices['Ma'] = mos('a', 'b')
        pl, comps, nets, index = base_placement(devices, {n:(i, 0) for i,n in enumerate(devices)})
        self.assertEqual(signal_groups(structured.par, comps, nets, index), [])

    def test_renaming_reordering_translation_and_mirror_preserve_partition(self):
        pl, comps, nets, index = fixture()
        expected = {frozenset(comps[i]['id'] for i in g) for g in signal_groups(structured.par, comps, nets, index)}
        for mirror in (False, True):
            names = {c['id']: 'renamed'+str(k) for k,c in enumerate(comps)}
            cc = [dict(c, id=names[c['id']]) for c in reversed(comps)]
            ii = {c['id']:i for i,c in enumerate(cc)}
            nn = {('0' if n=='0' else 'signal_'+n):[(names[name], pin) for name,pin in members]
                  for n,members in reversed(list(nets.items()))}
            groups = signal_groups(structured.par, cc, nn, ii)
            self.assertEqual({frozenset(names[n] for n in g) for g in expected},
                             {frozenset(cc[i]['id'] for i in g) for g in groups})
            shifted = deepcopy(pl)
            shifted.column_x = [x+500 for x in pl.column_x]
            if mirror:
                shifted.cell_of = [(r, pl.cols-1-c) for r,c in pl.cell_of]
                shifted.set_state(shifted.cell_of, shifted.orient)
            with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_ISLANDS='separate'):
                new, report = separate(structured.par, shifted, comps, nets, index)
            self.assertTrue(report['applied'], report)
            self.assertTrue(_static_safe(structured.par, new, nets, index, RoutingOptions(), None))


if __name__ == '__main__': unittest.main()

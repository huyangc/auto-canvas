"""Verify the boundary between the admission tests and optional route preference."""
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.organization.branch_layout import select_results
from netlist2schematic.flow.presentation_eligibility import choose


FLAG = 'NETLIST2SCHEMATIC_RSI_ROUTE_CHOICE'


def result(tag, length, bends, crossings=1, *, error=0, symbol='nmos', valid=True):
    pl = SimpleNamespace(pin_world=lambda i, pin: (13 + i * error, i * 30))
    kinds = [{'symbol': symbol}, {'symbol': symbol}]
    pins = ('S', 'D') if symbol == 'nmos' else ('E', 'C')
    nets = {'x': [('a', pins[0]), ('b', pins[1])]}
    metrics = dict(bends=bends, crossings=crossings, wirelength=length)
    return (None, pl, kinds, nets, {'a': 0, 'b': 1}, {}, ([], metrics, dict(valid=valid)),
            dict(outside_length=30, detour=50), str(tag))


# Simulate an idle clock so a cold geometry import cannot exhaust the 50 ms
# budget. Timeout cases set the deadline explicitly or advance this clock.
@patch('netlist2schematic.flow.route_choice.perf_counter', new=lambda: 0.)
@patch('netlist2schematic.routing.routing_rules.perf_counter', new=lambda: 0.)
@patch.dict(os.environ, {FLAG: 'shorter'})
class RouteChoiceTests(unittest.TestCase):
    def test_bounded_preference_is_stable_and_reversible(self):
        old, new = result(3, 1500, 5), result(2, 1350, 6)
        for values in ([old, new], [new, old]):
            winner, report = select_results(values)
            self.assertIs(winner, new)
            self.assertTrue(report['route_choice']['changed'])
            self.assertTrue(report['relative_wirelength_or_crossing_caps_applied'])
            self.assertEqual(report['selected_metrics']['wirelength'], 1350)
            self.assertEqual(report['candidates'][0]['candidate_id'], '2')
            with patch.dict(os.environ, {FLAG: 'off'}):
                winner, report = select_results(values)
                self.assertIs(winner, old)
                self.assertNotIn('route_choice', report)

    def test_limits(self):
        old = result(2, 2000, 5)
        for new in (result(3, 1801, 6), result(3, 1200, 7), result(3, 1200, 6, 2),
                    result(3, 1200, 6, valid=False), result(1, 900, 6)):
            self.assertIs(select_results([old, new])[0], old)
        self.assertIs(select_results([old])[0], old)
        self.assertEqual(select_results([result(2, 1000, 4), result(3, 851, 5)])[0][8], '2')

    def test_detour_and_outside_evidence(self):
        old = result(2, 2000, 5)
        for key in ('detour', 'outside_length'):
            for value in (None, 100., float('nan')):
                new = result(3, 1300, 6)
                new[7][key] = value
                self.assertIs(select_results([old, new])[0], old)

    def test_supply_markers_do_not_impose_a_series_axis(self):
        for rail in ('vdd', 'VSS!', '0', 'vee'):
            old, new = result(2, 1600, 8), result(3, 1400, 9, error=20)
            for row in (old, new):
                row[3][rail] = row[3].pop('x')
            self.assertIs(select_results([old, new])[0], new, rail)

    def test_no_pin_scan_on_an_expired_publication_reserve(self):
        for mode in ('shorter', 'sparse'):
            old, new = result(2, 1600, 8), result(3, 1400, 9)
            with patch.dict(os.environ, {FLAG: mode}), patch.object(
                    old[1], 'pin_world', side_effect=AssertionError('reserve exhausted')):
                winner, report = select_results([old, new], choice_deadline=0.)
            self.assertIs(winner, old)
            self.assertFalse(report['route_choice']['changed'])

    def test_deadline_during_pin_scan_stops_before_the_next_net(self):
        old, new = result(2, 1600, 8), result(3, 1400, 9)
        old[3]['another'] = old[3]['x']
        with patch.object(old[1], 'pin_world', wraps=old[1].pin_world) as read_pin, patch(
                'netlist2schematic.routing.routing_rules.perf_counter', side_effect=[0, 0, 3]):
            winner, report = select_results([old, new], choice_deadline=1.)
        self.assertEqual(read_pin.call_count, 2)
        self.assertIs(winner, old)
        self.assertFalse(report['route_choice']['changed'])

    def test_preserve_actual_series_pins(self):
        for symbol in ('nmos', 'pnp'):
            old = result(2, 1600, 8, symbol=symbol)
            new = result(3, 1400, 9, symbol=symbol, error=20)
            self.assertIs(select_results([old, new])[0], old)
            for row in (old, new):
                row[3]['x'].append(('c', '1'))
            self.assertIs(select_results([old, new])[0], new)

    @patch.dict(os.environ, {FLAG: 'sparse'})
    def test_close_crossings_are_counted_on_merged_signal_runs(self):
        def drawing(tag, gap):
            row = result(tag, 2000 if tag == 2 else 1500, tag + 1, 2)
            routes = {'bus': [((-20, 0), (0, 0)), ((0, 0), (60, 0))],
                      'a': [((0, -30), (0, 30))], 'b': [((gap, -30), (gap, 30))]}
            return (*row[:6], (list(routes.items()), *row[6][1:]), *row[7:])
        old = drawing(2, 30)
        for gap in (23, 24, 25):
            new = drawing(3, gap)
            winner, report = select_results([new, old])
            self.assertIs(winner, old if gap < 24 else new)
            self.assertEqual(report['route_choice']['crowded'], [0, 2 if gap < 24 else 0])
        new[6][0][1][1].clear()
        self.assertIs(select_results([old, new])[0], old)

    @patch.dict(os.environ, {FLAG: 'sparse'})
    def test_no_crossing_budget_keeps_bend_first_choice(self):
        old, new = result(2, 2000, 5, 2), result(3, 1500, 6, 2)
        with patch('netlist2schematic.postprocess.route_tradeoff.crossing_identities',
                   side_effect=AssertionError('no scan after deadline')):
            winner, report = select_results([old, new], choice_deadline=0.)
        self.assertIs(winner, old)
        self.assertEqual(report['route_choice']['reason'], 'crossing_budget')
        self.assertFalse(report['route_choice']['changed'])

    @patch.dict(os.environ, {FLAG: 'sparse'})
    def test_expired_second_scan_discards_the_partial_comparison(self):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        old, new = result(2, 2000, 5, 2), result(3, 1500, 6, 2)
        timeout = RoutingFailure('time', dict(reason='quality_time_budget'))
        with patch('netlist2schematic.flow.route_choice.crowded_count',
                   side_effect=[0, timeout]) as scan:
            winner, report = select_results([old, new])
        self.assertIs(winner, old)
        self.assertEqual(report['route_choice']['reason'], 'crossing_budget')
        self.assertEqual(scan.call_args_list[0].args[1], scan.call_args_list[1].args[1])

    @patch.dict(os.environ, {FLAG: 'sparse'})
    def test_presentation_reuses_the_first_pair_comparison(self):
        old, new = result(2, 2000, 5), result(3, 1500, 6)
        with patch('netlist2schematic.flow.route_choice.crowded_count', return_value=0) as scan:
            winner, report = choose([old, new], select_results, lambda row: dict(status='valid'))
        self.assertIs(winner, new)
        self.assertEqual(scan.call_count, 2)
        self.assertEqual(report['presentation_eligibility']['selected_candidate'], '3')

    @patch.dict(os.environ, {FLAG: 'sparse'})
    def test_presentation_failure_still_excludes_preferred_drawing(self):
        old, new = result(2, 1600, 8), result(3, 1400, 9)
        checked = []
        def check(row):
            checked.append(row[8])
            return dict(status='failed' if row is new else 'valid')
        chosen, report = choose([old, new], select_results, check)
        self.assertIs(chosen, old)
        self.assertEqual(checked, ['3', '2'])
        self.assertEqual(report['selected_candidate'], '2')
        self.assertEqual(report['selected_metrics']['wirelength'], 1600)
        self.assertNotIn('route_choice', report)
        initial = report['presentation_eligibility']['initial_route_choice']
        self.assertTrue(initial['changed'])
        self.assertEqual(initial['reason'], 'shorter')
        self.assertEqual(initial['crowded'], [0, 0])

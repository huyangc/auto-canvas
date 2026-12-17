"""Reproduce the QA convention on exported coordinates, independent of routing."""
from copy import deepcopy
from unittest import TestCase

from tools.measure_supply_corridor import measure


def drawing(lines):
    return dict(validation={'valid': True},
                components=[dict(pins=[dict(net='vdd', at=[50, 24]),
                                       dict(net='vss', at=[50, 76])])],
                power=[dict(net='vdd', symbol='vdd-port', origin=[50, 0]),
                       dict(net='vss', symbol='ground', origin=[50, 100], anchor=[50, 80])],
                routes={'x': lines})


class MeasureCorridorTests(TestCase):
    def test_native_library_ground_uses_outermost_bar_and_respects_real_pin(self):
        pic = drawing([((0, 70), (0, 106)), ((0, 106), (70, 106)), ((70, 106), (70, 70))])
        pic['power'][0]['anchor'] = [50, 20]
        pic['power'][1]['anchor'] = [50, 90]
        ground = dict(pins=[dict(at=dict(y=-10))], primitives=[
            {'kind': 'line', 'from': {'y': y}, 'to': {'y': y}} for y in (11, 5, 0)])
        profile = dict(net_names={'high': 'vdd', 'low': 'vss'}, definitions={'ground': dict(symbol=ground)})
        plan = dict(powerMarkers=[dict(netId='high', style='positive-cap'), dict(netId='low', style='ground')])
        actual = measure(pic, plan=plan, profile=profile)
        self.assertEqual(actual['symbol_returns'], [])
        self.assertEqual(actual['signal_returns'][0]['ref'], 100)
        pic['power'][1].update(net='0', origin=[50, 100])
        pic['components'][0]['pins'][1]['net'] = '0'
        self.assertEqual(measure(pic)['symbol_returns'], [])

    def test_measure_compact_glyph_at_actual_bar_instead_of_nominal_origin(self):
        pic = drawing([((0, 70), (0, 100)), ((0, 100), (70, 100)), ((70, 100), (70, 70))])
        pic['power'][0]['anchor'] = [50, 20]
        pic['power'][1]['anchor'] = [50, 90]
        profile = dict(net_names={'high': 'vdd', 'low': 'vss'})
        def endpoint(x, y):
            return {'fallbackPosition': dict(x=x, y=y)}
        bar = {'id': 'bar', 'anchor': endpoint(50, 90), 'from': endpoint(44, 94), 'to': endpoint(56, 94)}
        glyph = dict(netId='low', style='negative-cap', strokes=[dict(objectId='bar')])
        plan = dict(powerMarkers=[dict(netId='high', style='positive-cap')],
                    powerPresentation=dict(glyphs=[glyph]),
                    edits=[dict(kind='upsert_drafting_object', object=bar)])
        actual = measure(pic, plan=plan, profile=profile)
        self.assertEqual(actual['symbol_returns'][0]['ref'], 94)
        self.assertEqual(actual['signal_returns'], [])
        bar['anchor'] = endpoint(50, 89)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            measure(pic, plan=plan, profile=profile)

    def test_excludes_ports_disjoint_outings_and_boundary_wires(self):
        pic = drawing([((0, 12), (0, -40)), ((100, -20), (100, 20)),
                       ((0, 0), (100, 0))])
        self.assertEqual(measure(pic)['signal_returns'], [])
        pic['routes']['x'].extend([((0, -20), (60, -20)), ((50, -20), (100, -20))])
        trace, = measure(pic)['signal_returns']
        self.assertEqual((trace['length'], trace['depth'], trace['width']), (160, 40, 100))
        self.assertEqual((trace['through_length'], trace['through_depth']), (140, 20))

    def test_port_spur_does_not_change_the_measured_through_path(self):
        path = [((0, 1), (0, -5)), ((0, -5), (20, -5)), ((20, -5), (20, 0))]
        spur = [((10, -50), (10, -12)), ((10, -12), (10, -5))]
        for lines, total in [(path, 30), (path+spur, 75), (spur+path[::-1], 75)]:
            trace, = measure(drawing(lines))['signal_returns']
            self.assertEqual(trace['length'], total)
            self.assertEqual((trace['through_length'], trace['through_depth']), (30, 5))

    def test_moving_a_symbol_cannot_claim_routing_savings(self):
        pic = drawing([((0, 86), (0, 110)), ((0, 110), (70, 110)), ((70, 110), (70, 100))])
        moved = deepcopy(pic)
        moved['power'][1]['origin'][1] += 15
        moved['power'][1]['anchor'][1] += 15
        self.assertEqual(measure(pic)['signal_returns'], measure(moved)['signal_returns'])
        self.assertEqual(measure(pic)['symbol_returns'][0]['length'], 90)
        self.assertEqual(measure(moved)['symbol_returns'], [])

    def test_independent_and_shared_vss_have_the_same_native_cap_at_one_contact(self):
        pic = drawing([((0, 70), (0, 105)), ((0, 105), (70, 105)), ((70, 105), (70, 70))])
        cap = pic['power'][1]
        cap['anchor'] = [50, 90]  # independent tap, engine ground origin at 100
        independent = measure(pic)
        self.assertEqual(independent['symbol_returns'], [])
        self.assertEqual(independent['signal_returns'][0]['ref'], 100)
        cap['origin'] = [50, 110]  # same contact, now exported as a shared rail
        self.assertEqual(independent, measure(pic))
        cap.update(net='vee', symbol='vee-port', origin=[50, 90])
        pic['components'][0]['pins'][1]['net'] = 'vee'
        self.assertEqual(measure(pic)['symbol_returns'], [])

    def test_resolve_split_ground_by_native_style_without_changing_pin_reference(self):
        pic = drawing([((0, 70), (0, 111)), ((0, 111), (70, 111)), ((70, 111), (70, 70))])
        pic['power'][0]['anchor'] = [50, 20]
        pic['power'][1].update(anchor=[50, 90], origin=[50, 110])
        profile = dict(net_names={'high': 'vdd', 'low': 'vss'})
        marker = dict(netId='low', style='negative-cap')
        plan = dict(powerMarkers=[dict(netId='high', style='positive-cap'),
                                  dict(netId='low', style='formal-power-port')],
                    powerPresentation=dict(glyphs=[marker]))
        cap = measure(pic, plan=plan, profile=profile)
        self.assertEqual(cap['symbol_returns'][0]['ref'], 110)
        marker['style'] = 'ground'
        ground = measure(pic, plan=plan, profile=profile)
        self.assertEqual(ground['symbol_basis'], 'native-plan')
        self.assertEqual(ground['symbol_returns'], [])
        self.assertEqual(ground['signal_returns'], cap['signal_returns'])
        self.assertEqual(measure(pic)['symbol_basis'], 'nominal')
        plan['powerPresentation']['glyphs'] = []
        with self.assertRaisesRegex(ValueError, 'marker counts'):
            measure(pic, plan=plan, profile=profile)

    def test_supply_lines_are_excluded_and_distinct_domains_remain_separate(self):
        pic = drawing([])
        pic['power'].append(dict(net='gnd', symbol='ground', origin=[110, 105]))
        pic['routes']['gnd'] = [((10, 10), (10, 120)), ((10, 120), (100, 120)),
                                ((100, 120), (100, 20))]
        self.assertEqual(measure(pic)['signal_returns'], [])
        self.assertEqual(len(measure(pic)['supplies']), 3)
        pic['validation']['valid'] = False
        with self.assertRaises(ValueError):
            measure(pic)

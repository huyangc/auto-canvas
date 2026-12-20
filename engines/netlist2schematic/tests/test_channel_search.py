"""Routing proposals must be reproducible from ports, never from saved artwork."""
from copy import deepcopy
from dataclasses import replace
from math import inf
import os
from time import perf_counter
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.composition import signal_slot
from netlist2schematic.plugins.composition.tracks import Tracks, track_order
from netlist2schematic.routing import channel_search, interior
from netlist2schematic.routing.routing_rules import (
    Pin, RoutingOptions, Scene, analyze_routes, build_scene, canonical_topology, check_deadline,
)
from netlist2schematic.routing.sa_routing import validate_final_routes
from tests.test_supply_corridor import fixture


class InteriorTests(unittest.TestCase):
    def test_short_return_can_reserve_time_when_crossings_pay_for_the_added_turns(self):
        base = dict(wirelength=900, crossings=4, bends=8)
        verified = dict(wirelength=876, crossings=2, bends=10)
        settled = channel_search._settled
        self.assertTrue(settled((0, 71), base, verified, 12))
        self.assertFalse(settled((72, 0), base, verified, 12))
        self.assertFalse(settled((0, 71), base, verified, 10))
        self.assertFalse(settled((0, 71), base, dict(verified, crossings=3), 12))
        self.assertFalse(settled((0, 71), base, dict(verified, wirelength=901), 12))
        self.assertTrue(settled((0, 60), base, dict(base, crossings=5), 12))

    def test_aligned_supplies_only_share_an_unobstructed_approach(self):
        api, nets, pl, index, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        band = interior.plan(api, scene)
        self.assertEqual(len(band.links), 1)
        (a, b), = band.links
        actual = [('VDD', [(a, b)])]
        self.assertEqual(band.obstructed(actual, scene, None), 0)
        actual.append(('drive', [((60, 0), (60, 80)), ((100, 12), (100, 56))]))
        self.assertEqual(band.obstructed(actual, scene, None), 1)
        actual[1] = 'drive', [((60, 0), (60, a[1] - scene.options.center_spacing))]
        self.assertEqual(band.obstructed(actual, scene, None), 0)
        scene.body_rects.append((2, (98, 12, 126, 44)))
        self.assertFalse(interior.plan(api, scene).links)
        scene.body_rects.pop()
        scene.fixed_segments['VDD'][1] = ((200, 60), (200, 36))
        self.assertFalse(interior.plan(api, scene).links)

    def test_supply_hint_does_not_override_safety_or_crossing_caps(self):
        old = dict(wirelength=1900, bends=14, crossings=0)
        alt = dict(wirelength=1910, bends=12, crossings=3)

        def merit(after, n, remaining=0):
            return channel_search.merit(old, after, (340, 0), (remaining, 0), RoutingOptions(), n)
        self.assertFalse(merit(alt, 1))
        self.assertFalse(merit(alt, 2, 12))
        self.assertGreater(merit(alt, 2), 0)
        self.assertFalse(merit(dict(alt, bends=14), 2))
        self.assertFalse(merit(dict(alt, crossings=4), 2))

    def test_extra_room_needs_actual_approach_clearance_and_fewer_turns(self):
        base = dict(wirelength=3400, crossings=4, bends=16)
        trial = dict(wirelength=3520, crossings=6, bends=14)
        def improved(proposal, opened=2, remaining=0, original=440, provisional=False):
            return channel_search.merit(base, proposal, (original, 0), (remaining, 0),
                                        RoutingOptions(), opened, provisional=provisional) > 0
        self.assertTrue(improved(trial))
        self.assertFalse(improved(trial, opened=1))
        self.assertFalse(improved(trial, remaining=40))
        self.assertFalse(improved(trial, original=220))
        self.assertFalse(improved(dict(trial, bends=16)))
        self.assertFalse(improved(dict(trial, wirelength=3540)))
        jogs = dict(trial, wirelength=3200, bends=20)
        self.assertTrue(improved(jogs, provisional=True))
        self.assertFalse(improved(jogs))

    def test_smaller_independent_sides_can_pay_for_supply_access(self):
        options = RoutingOptions(crossing_cost=150)
        old = dict(wirelength=3600, crossings=4, bends=16)
        new = dict(old, wirelength=3420, crossings=6, bends=17)

        def merit(released, trial=new):
            return channel_search.merit(old, trial, (480, 0), (370, 0), options, released)

        self.assertGreater(merit(1), 0)
        self.assertFalse(merit(0))
        self.assertFalse(merit(2, dict(new, wirelength=3500)))
        self.assertFalse(merit(2, dict(new, bends=18)))

    def test_transverse_budget_requires_clearance_distance_for_every_crossing(self):
        old = dict(wirelength=9500, crossings=16, bends=44)
        new = dict(wirelength=9290, crossings=20, bends=43)

        def merit(trial, run=780, left=60, released=1):
            return channel_search.merit(old, trial, (run, 0), (left, 0),
                                        RoutingOptions(crossing_cost=150), released)
        self.assertGreater(merit(new), 0)
        self.assertFalse(merit(new, released=0))
        self.assertFalse(merit(new, run=640))
        self.assertFalse(merit(new, run=1150, left=400))
        self.assertFalse(merit(dict(new, crossings=21)))
        self.assertFalse(merit(dict(new, bends=45)))
        self.assertFalse(merit(dict(new, wirelength=9500)))

    def test_completely_internal_trunk_must_pay_for_every_extra_crossing(self):
        base = dict(wirelength=6000, crossings=5, bends=30)
        trial = dict(wirelength=4400, crossings=9, bends=30)

        def merit(before=(600, 450), after=(0, 0), price=150, **changes):
            return channel_search.merit(base, dict(trial, **changes), before, after,
                                        RoutingOptions(crossing_cost=price))
        self.assertGreater(merit(), 0)
        self.assertFalse(merit(before=(0, 450)))
        self.assertFalse(merit(before=(600, 0)))
        self.assertFalse(merit(after=(0, 1)))
        self.assertFalse(merit(wirelength=4802))
        self.assertFalse(merit(price=210))
        self.assertFalse(merit(bends=31))
        self.assertFalse(merit(crossings=11, wirelength=3900))

    def test_reduced_total_cannot_hide_another_net_or_side_wrapping(self):
        api, nets, pl, index, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        region = replace(interior.plan(api, scene), lower=180)
        scene.pins['second'] = [replace(p, net='second') for p in scene.pins['drive']]
        y = region.upper - 30
        def run(net, length, row=y):
            return net, [((20, row), (length + 20, row))]
        distance, old = region.exposure([run('drive', 540)], scene)
        for other in (run('second', 72), run('drive', 72, 250)):
            smaller, new = region.exposure([run('drive', 60), other], scene)
            self.assertLess(smaller[0], distance[0])
            self.assertTrue(interior.moved_return(old, new, 12))
        self.assertFalse(interior.moved_return(old, {('second', 1): 12}, 12))

    def test_deep_return_on_unguarded_side_cannot_win_by_switching_sides(self):
        api, nets, pl, index, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        net = next(n for n, ps in scene.pins.items() if len(ps) >= 2)
        for axis in (0, 1):
            points = [p[axis] for pin in scene.pins[net] for p in pin.stub]

            def track(depth, width=72):
                far = max(points) + depth if depth >= 0 else min(points) + depth
                a, b, c = [(far, u)[::(1 if not axis else -1)] for u in (0, 28, width)]
                return interior.far_tracks([(net, [(b, a), (b, c)])], scene)

            self.assertTrue(interior.deepened(track(-96), track(144), 12))
            self.assertFalse(interior.deepened(track(-96), track(108), 12))
            self.assertFalse(interior.deepened(track(0), track(84), 12))
            self.assertFalse(interior.deepened(track(0), track(144, width=70), 12))
            self.assertTrue(interior.deepened({}, track(-96), 12))

    def test_open_side_and_real_terminal_beyond_boundary(self):
        api, nets, pl, index, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        band = interior.plan(api, scene)
        self.assertEqual(band.lower, inf)
        tips = [p.escape for p in scene.pins['drive']]
        y = band.upper - 16
        scene.pins['drive'][0] = replace(scene.pins['drive'][0], escape=(tips[0][0], y))
        # A signal with a real outlying contact can use the entire approach.
        self.assertEqual(band.distance([('drive', [((40, y), (180, y))])], scene), (0, 0))
        self.assertEqual(band.distance([('drive', [((40, y-2), (180, y-2))])], scene), (140, 0))
        self.assertEqual(band.distance([('drive', [((40, 240), (180, 240))])], scene), (0, 0))

    def test_over_limit_grid_does_not_start_opening_or_search(self):
        api, nets, pl, index, *_ = fixture()
        scene = build_scene(api, nets, pl, index, options=RoutingOptions(max_nodes=1))
        band = interior.plan(api, scene)
        with patch('netlist2schematic.routing.channel_window.windows',
                   side_effect=AssertionError('oversized board')) as cuts:
            plans = channel_search._boards(
                api, nets, pl, index, scene, band, {}, False, None, {('drive', 1): 900}, [])
            self.assertFalse(list(plans))
            cuts.assert_not_called()

    def test_exposure_is_invariant_under_slicing(self):
        api, nets, pl, index, result, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        band = interior.plan(api, scene)
        self.assertEqual(band.distance(result[0], scene), (120, 0))
        a, b = (40, -30), (160, -30)
        segments = [(a, (100, -30)), ((100, -30), b)]
        self.assertEqual(band.distance([('drive', segments)], scene), (120, 0))
        self.assertEqual(band.distance([('drive', [((-200, 20), (-200, 100))])], scene), (0, 80))

    def test_negative_supply_uses_actual_contact_and_signal_exits_remain_legal(self):
        api, nets, pl, index, *_ = fixture(1)
        nets['VEE'] = nets.pop('VSS')
        scene = build_scene(api, nets, pl, index)
        tip = max(record['anchor'][1] for record in scene.negative_connections)
        band = interior.plan(api, scene)
        self.assertEqual((band.upper, band.lower), (-inf, tip))
        h, v, *_ = band.prices(scene.pins['drive'], ([-200, 60], [0, tip, tip+20]), 24)
        self.assertEqual(h[:2], (1, 1))
        self.assertTrue(1 < h[-1] < inf)
        self.assertTrue(1 < v[0] < inf)
        self.assertEqual(v[-1], 1)

    def test_bent_supply_stays_attached_and_only_its_terminal_sets_the_limit(self):
        from tests.test_directional_power import PAR, source_case

        for net, angle in [('vdd', 2), ('0', 0)]:
            with self.subTest(net=net), patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_POWER='directional'):
                pl, _, nets, index = source_case('ISRC', net, '+', angle)
                scene = build_scene(PAR, nets, pl, index)
                anchors = deepcopy(scene.power_connections)
                self.assertGreater(len(anchors[0]['segments']), 1)
                band = interior.plan(PAR, scene)
                self.assertEqual(band.upper if net == 'vdd' else band.lower, anchors[0]['anchor'][1])
                self.assertEqual(band.links, ())
                for compose in (True, False):
                    with patch('netlist2schematic.routing.channel_window.windows',
                               side_effect=AssertionError('changed pose')):
                        choices = list(channel_search._boards(
                            PAR, nets, pl, index, scene, band, {}, compose, None, {}, ()))
                    self.assertGreater(len(choices), 0)
                    self.assertTrue(all(pose is pl and gap == 0 and trial is scene
                                        for pose, trial, _, _, _, gap, _ in choices))
                self.assertEqual(anchors, scene.power_connections)

    def test_unrecognized_or_unsupported_scenes_have_no_implicit_borders(self):
        api, nets, pl, index, *_ = fixture()
        custom = build_scene(api, nets, pl, index, options=RoutingOptions(grid_step=4))
        self.assertIsNone(interior.plan(api, custom))
        no_signals = build_scene(api, {'VDD': nets['VDD']}, pl, index)
        self.assertIsNone(interior.plan(api, no_signals))
        del nets['VDD']
        self.assertIsNone(interior.plan(api, build_scene(api, nets, pl, index)))


class SideAccessTests(unittest.TestCase):
    @staticmethod
    def setup_board(sign, offset, net):
        lo, hi = sorted([sign * 40, -sign * 48])
        pins = [Pin(net, 0, 'G', (offset - 18, 0), (offset, 0), (1, 0)),
                Pin(net, 1, 'G', (offset + 118, 0), (offset + 100, 0), (-1, 0))]
        scene = Scene(body_rects=[(2, (offset + 24, lo, offset + 76, hi))],
                      pins={net: pins}, all_pins={net: [p.point for p in pins]},
                      bounds=(offset - 20, -64, offset + 120, 64))
        band = interior.Interior(-36 if sign < 0 else -inf, 36 if sign > 0 else inf,
                                 offset - 40, offset + 140)
        return scene, band, pins

    def test_one_access_budget_per_signal_even_when_the_middle_tap_has_two_neighbors(self):
        scene, band, pins = self.setup_board(1, 0, 'fanout')
        pins.append(replace(pins[1], component=3, point=(218, 0), escape=(200, 0)))
        scene.body_rects.append((4, (124, -40, 176, 48)))
        for order in (pins, list(reversed(pins))):
            scene.pins['fanout'] = order
            offers = interior.lateral_access(scene, band)
            charges = [interior.approach(offers, 'fanout', b.escape, [a.stub], 150, 15)
                       for a, b in zip(order, order[1:])]
            self.assertEqual([q[2] for q in charges], [97.5, 97.5])
            self.assertIsNone(interior.approach(offers, 'fanout', order[0].escape,
                                                [order[-1].stub], 150, 15))

    def test_compressed_graph_prices_one_excursion_but_does_not_forbid_it(self):
        from netlist2schematic.routing.orthogonal_router import _find_path

        for sign, offset, net in ((-1, 0, 'alpha'), (1, -480, 'door')):
            for blocked in (False, True):
                scene, band, pins = self.setup_board(sign, offset, net)
                a, b = pins if sign == -1 else list(reversed(pins))
                occupied = {'other': [((offset + 14, -10 * sign), (offset + 14, -150 * sign))]}
                if blocked:
                    occupied.clear()
                    lo, hi = sorted([-44 * sign, -240 * sign])
                    scene.body_rects.append((3, (offset - 240, lo, offset + 340, hi)))
                for enabled in (False, True):
                    with self.subTest(sign=sign, blocked=blocked, enabled=enabled):
                        if enabled:
                            scene.lateral_access = interior.lateral_access(scene, band)
                        stats = dict(expanded_states=0, graph_nodes=0, attempts=0)
                        path, _ = _find_path(scene, net, b.escape, [a.stub], occupied,
                                             150, [], stats)
                        self.assertIsNotNone(path)
                        self.assertEqual(stats.get('lateral_searches', 0), int(enabled))
                        result = [(net, [a.stub, b.stub, *path]), *occupied.items()]
                        audit = analyze_routes(result, scene)
                        self.assertFalse(audit['violations'])
                        self.assertEqual(audit['crossings'], int(enabled and not blocked))
                        self.assertEqual(band.distance(result, scene)[0] > 0, blocked or not enabled)

    def test_channel_grid_accounts_for_the_same_return_with_a_crossing_present(self):
        scene, band, _ = self.setup_board(-1, 0, 'control')
        a, b = (14, 10), (14, 150)
        scene.pins['stem'] = [Pin('stem', 3, 'A', a, a, (0, 1)),
                              Pin('stem', 4, 'B', b, b, (0, -1))]
        scene.all_pins['stem'] = [a, b]
        for active in (False, True):
            board = Tracks(scene, interior=band, landings=True)
            if not active:
                board.access = {}
            routes, failed = board.route(['control'], None, seeds={'stem': [(a, b)]})
            self.assertIsNone(failed)
            audit = analyze_routes(routes, scene)
            self.assertFalse(audit['violations'])
            self.assertEqual(audit['crossings'], int(active))
            self.assertEqual(band.distance(routes, scene)[0] == 0, active)

    def test_an_open_row_a_distant_pair_and_multiple_bodies_are_not_a_single_passage(self):
        scene, band, _ = self.setup_board(-1, 0, 'n')
        self.assertEqual(len(interior.lateral_access(scene, band)), 2)
        scene.body_rects.clear()
        self.assertFalse(interior.lateral_access(scene, band))
        scene.body_rects.append((2, (30, -36, 65, 25)))
        self.assertFalse(interior.lateral_access(scene, band))
        scene.body_rects.append((3, (68, -36, 82, 28)))
        self.assertFalse(interior.lateral_access(scene, band))


class LaneTests(unittest.TestCase):
    def layout(self, flip=1, dx=0):
        # Two outward contacts on a common row. A third device in the
        # neighboring row encroaches on their direct line.
        pl = SimpleNamespace(row_y=[0, 90], comps=[{}, {}, {}])
        pl.pos_of = lambda i: ((10, 250, 100)[i] * flip + dx, 0 if i == 2 else 90)
        def terminal(i):
            x = pl.pos_of(i)[0]
            return Pin('pair', i, 'S', (x, 66), (x, 42), (0, -1))
        box = sorted((80 * flip + dx, 120 * flip + dx))
        scene = SimpleNamespace(
            pins={'pair': [terminal(0), terminal(1)]},
            options=RoutingOptions(), marker_components=[], marker_rects=[],
            body_rects=[(2, (box[0], -50, box[1], 55))])
        return pl, scene, interior.Interior(-30, 190, -250, 300)

    def test_slot_moves_an_intact_row_and_respects_fixed_and_guided_placements(self):
        for flip, dx in ((1, 0), (-1, -126)):
            pl, scene, band = self.layout(flip, dx)
            variants = list(signal_slot.slots(pl, scene, band, None))
            (proposal, gap), (other, pitch) = variants
            self.assertEqual((other.row_y, pitch), ([0, 118], 28))
            self.assertEqual((gap, proposal.row_y, pl.row_y), (16, [0, 106], [0, 90]))
            self.assertIsNot(proposal, pl)
            pl.comps[-1]['fixed'] = True
            self.assertFalse(list(signal_slot.slots(pl, scene, band, None)))
            del pl.comps[-1]['fixed']
            pl.passive_module_guides = {'attached': {}}
            self.assertFalse(list(signal_slot.slots(pl, scene, band, None)))

    def test_slot_must_not_expand_for_an_unrelated_obstacle_or_stationary_blocker(self):
        pl, scene, band = self.layout()
        # The limiting object on the same row is a separate component.
        pl.comps.append({})
        pl.pos_of = lambda i: (i * 40, 0 if i == 2 else 90)
        scene.body_rects.append((3, (16, 36, 22, 64)))
        self.assertFalse(list(signal_slot.slots(pl, scene, band, None)))
        scene.body_rects = [(2, (260, 4, 290, 44))]
        self.assertFalse(list(signal_slot.slots(pl, scene, band, None)))

    def test_bounded_cut_reserves_a_pitch_per_crossing_bundle(self):
        pl, scene, band = self.layout()
        scene.pins['pair'] = [
            Pin('pair', i, 'B', (x - 24, 90), (x, 90), (1, 0))
            for i, x in enumerate((10, 250))]
        scene.body_rects += [(0, (8, 64, 34, 126)), (1, (148, 64, 176, 126))]
        band = replace(band, upper=-100, lower=150)
        for n in range(5):
            asks = signal_slot.demand(pl, scene, band, {}, True, None)
            self.assertEqual([r.gap for r in asks], [0, max(2, min(n, 3)) * 12])
            self.assertEqual(asks[1].shared, n >= 2)
            x = 24 + n * 40
            scene.pins[str(n)] = [Pin(str(n), 2, 'S', (x, 4), (x, 28), (0, 1)),
                                  Pin(str(n), 0, 'D', (x, 108), (x, 84), (0, -1))]
        self.assertEqual([r.gap for r in signal_slot.demand(pl, scene, band, {}, False, None)], [0])

    def test_three_lateral_pins_share_a_lane_and_seeded_nets_are_protected(self):
        pl, scene, band = self.layout()
        pl.comps.append({})
        pl.pos_of = lambda i: (i * 48, 0 if i == 2 else 90)
        scene.pins['pair'] = [
            Pin('pair', i, 'B', (x - 24, 90), (x, 90), (1, 0))
            for i, x in [(0, 10), (1, 200), (3, 250)]]
        scene.body_rects += [(0, (8, 60, 34, 126)), (1, (148, 60, 176, 126))]
        # Reserve a track between the two rows on the nearer rail's inner side.
        band = replace(band, upper=-100, lower=150)
        asks = signal_slot.demand(pl, scene, band, {}, True, None)
        self.assertTrue(asks)
        self.assertEqual(asks[0].net, 'pair')
        self.assertLess(asks[0].y, 90)
        self.assertEqual(signal_slot.demand(pl, scene, band, {'pair': []}, True, None), [])
        scene.body_rects[0] = (2, (80, -50, 120, 65))
        self.assertFalse(signal_slot.demand(pl, scene, band, {}, False, None))


class IndependentChannelSearch(unittest.TestCase):
    def setUp(self):
        modes = patch.dict(os.environ, {interior.FLAG: interior.MODE})
        modes.start()
        self.addCleanup(modes.stop)

    def test_real_solver_rebuilds_an_empty_board_under_reflection_and_net_renaming(self):
        for side, dx, mirror, label in ((-1, 0, 1, 'x'), (1, -72, -1, 'u'), (1, 38, 1, 'q')):
            args = fixture(side, dx, mirror, label)
            original = deepcopy(args[4])
            pose, alt = channel_search.race(*args, None)
            self.assertIs(pose, args[2])
            self.assertEqual(original, args[4])
            self.assertEqual((alt[1]['wirelength'], alt[1]['bends']), (180, 0))
            self.assertEqual(alt[2]['router'], 'channel-tracks-v1')
            self.assertEqual(validate_final_routes(*args[:4], alt[0])[1], alt[1])
            self.assertEqual(channel_search.race(*args[:4], alt, args[5], None)[1], alt)

    def test_seed_is_whole_verified_net_and_cannot_be_ripped_up(self):
        api, nets, pl, index, result, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        board = Tracks(scene, interior=interior.plan(api, scene), landings=True)
        mandatory = dict(result[0])
        order = track_order(scene, False, mandatory)
        self.assertEqual(order, [])
        paths, failed = board.route(order, None, seeds=mandatory)
        self.assertIsNone(failed)
        self.assertEqual(validate_final_routes(api, nets, pl, index, paths)[1], result[1])
        self.assertEqual(canonical_topology(paths[0][1])['runs'],
                         canonical_topology(mandatory['drive'])['runs'])
        pl.passive_module_guides = {'unit': {'routes': mandatory}}
        self.assertEqual(channel_search.race(api, nets, pl, index, result,
                                            scene.options, None)[1][0], result[0])

    def test_deadline_and_opt_out_preserve_original(self):
        args = fixture()
        self.assertIs(channel_search.race(*args, perf_counter() - .1)[1], args[4])
        with patch.dict(os.environ, {interior.FLAG: 'off'}):
            self.assertIs(channel_search.race(*args, None)[1], args[4])
        with patch.object(Tracks, 'route', side_effect=lambda *_a, **_k: check_deadline(0.)):
            pose, out = channel_search.race(*args, None)
        self.assertIs(pose, args[2])
        self.assertEqual(out[:2], args[4][:2])
        self.assertEqual(out[2]['channel_search']['stop_reason'], 'time_budget')

    def test_a_disconnected_optimistic_plan_cannot_replace_the_only_legal_drawing(self):
        args = fixture()
        with patch.object(Tracks, 'route', return_value=([('drive', [((10, 70), (24, 70))])], None)):
            self.assertEqual(channel_search.race(*args, None)[1][:2], args[4][:2])

    def test_guard_controls_bends_crossings_side_returns_and_overspending(self):
        before = dict(wirelength=2400, bends=16, crossings=4)
        alt = dict(wirelength=2170, bends=15, crossings=5)
        def price(after, sides=0):
            return channel_search.merit(before, after, (260, 0), (0, sides), RoutingOptions())
        self.assertGreater(price(alt), 0)
        self.assertFalse(price(alt, 200))
        self.assertFalse(price(dict(alt, bends=35)))
        self.assertFalse(price(dict(alt, crossings=13)))
        self.assertFalse(price(dict(alt, wirelength=2600)))
        before['crossings'] = 0
        self.assertFalse(price(dict(alt, crossings=2)))
        self.assertGreater(price(dict(alt, crossings=1)), 0)

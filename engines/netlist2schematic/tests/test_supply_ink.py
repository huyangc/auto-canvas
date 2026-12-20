"""Real supply strokes and empty marker padding require different treatment."""
from dataclasses import asdict
import unittest

from netlist2schematic.common.sa_saved import saved_routing_options
from netlist2schematic.netlist.netlist_core import to_document
from netlist2schematic.plugins.preflight.placement_preflight import repair_static_ports
from netlist2schematic.plugins.composition.tracks import Tracks
from netlist2schematic.plugins.passive_skeleton.terminal_slots import _access_conflicts
from netlist2schematic.routing.directional_power import experimental_connections
from netlist2schematic.routing.orthogonal_router import route_scene
from netlist2schematic.routing.routing_rules import (
    Pin, RoutingOptions, Scene, analyze_routes, build_scene, segment_hits_rect,
)
from netlist2schematic.routing.supply_ink import _recessed_contacts, barriers, mark_gaps
from tests.test_directional_power import PAR, source_case


class SupplyInkTests(unittest.TestCase):
    def setUp(self):
        self.opts = RoutingOptions(protect_supply_caps=True)

    def test_only_actual_recesses_require_an_axial_departure(self):
        pin = dict(name='probe', at=dict(x=20, y=0))
        box = dict(x=-24, y=-10, width=48, height=20)
        path = dict(kind='path', data='M0 0 Q 10 5 20 0')
        symbol = dict(pins=[pin], viewBox=box, primitives=[path])
        self.assertEqual(_recessed_contacts(symbol), {'probe'})
        for part in (dict(path, bounds=dict(box, width=44)),
                     dict(kind='line', **{'from':dict(x=0, y=0), 'to':pin['at']}),
                     dict(kind='polygon', points=[dict(x=2, y=-4), dict(x=2, y=4)]),
                     dict(kind='circle', center=dict(x=0, y=0), radius=20)):
            self.assertFalse(_recessed_contacts(dict(symbol, primitives=[part])))
        pin['at']['x'] = 24
        self.assertFalse(_recessed_contacts(symbol))

    def test_side_supply_on_recessed_pin_is_resolved_before_search(self):
        for name, net in (('Lax', 'VSS'), ('Lalt', 'vdd'), ('Ltail', '0')):
            for orient in (1, 3):
                with self.subTest(net=net, orient=orient):
                    pl, _, _, _ = source_case(orient=orient)
                    pl.fixed.clear()
                    data = to_document({name:dict(cls='PASSIVE', type='L', a='unknown', b=net)})
                    pl.comps = data['components']
                    idx, nets = {name:0}, data['nets']
                    self.assertFalse(build_scene(PAR, nets, pl, idx).power_stub_faults)
                    first = build_scene(PAR, nets, pl, idx, self.opts)
                    self.assertEqual([e['reason'] for e in first.power_stub_faults], ['turn_inside_symbol'])
                    result, audit = repair_static_ports(PAR, pl, pl.comps, nets, idx, self.opts)
                    self.assertTrue(audit['applied'])
                    self.assertEqual(result.pos_of(0), pl.pos_of(0))
                    self.assertEqual(pl.orient[0], orient)
                    scene = build_scene(PAR, nets, result, idx, self.opts)
                    self.assertFalse(scene.power_stub_faults)
                    self.assertFalse(analyze_routes(list(scene.fixed_segments.items()), scene)['violations'])
                    for locked, cells in (({0}, {}), ({name}, {}), (set(), {0:pl.cell_of[0]})):
                        pl.fixed, pl.fixed_cells = locked, cells
                        fixed = build_scene(PAR, nets, pl, idx, self.opts)
                        self.assertEqual(pl.orient[0], orient)
                        self.assertEqual(len(fixed.power_connections), 1)
                        a, b = fixed.power_connections[0]['segments'][0]
                        self.assertEqual(a[1], b[1])
                        self.assertNotEqual(a[0], b[0])
                        self.assertFalse(analyze_routes(list(fixed.fixed_segments.items()), fixed)['violations'])

    def test_ordinary_horizontal_pin_keeps_short_vertical_drop(self):
        for orient in (1, 3):
            pl, _, nets, index = source_case(rail='vss', orient=orient)
            scene = build_scene(PAR, nets, pl, index, self.opts)
            self.assertIsNone(scene.power_connections)
            self.assertFalse(scene.power_stub_faults)
            a, b = scene.fixed_segments['vss'][0]
            self.assertEqual(a[0], b[0])
            self.assertGreater(b[1], a[1])

    def test_provisional_guide_counts_only_newly_obstructed_runs(self):
        nets = ['control', 'power']
        run, lead = ((6, -48), (6, 6)), ((0, 0), (0, 24))
        scene = Scene(options=self.opts, fixed_segments={'power': [lead]}, power_nets={'power'})
        trial = [('control', [run])]
        before = analyze_routes(trial, scene)['violations']
        self.assertTrue(any(v['kind'] == 'wire_clearance' for v in before))
        scene.cap_rects = list(barriers(PAR, [('power', 'vdd-port', (0, 0))], 2.5))
        after = analyze_routes(trial, scene)['violations']
        self.assertGreater(len(after), len(before))
        self.assertEqual(_access_conflicts(after), len(before))
        self.assertTrue(any(v['kind'] == 'signal_on_supply_ink' for v in after))
        cap = dict(kind='signal_on_supply_ink', nets=nets, segment=run)
        stub = dict(kind='fixed_stub_clearance', nets=nets, segment=run)
        self.assertEqual(_access_conflicts([cap]), 1)
        self.assertEqual(_access_conflicts([cap, stub]), 1)
        self.assertEqual(_access_conflicts([stub, dict(cap, segment=lead)]), 2)
        self.assertEqual(_access_conflicts([stub, dict(cap, nets=['control', 'other'])]), 2)

    def test_positive_and_negative_caps_both_use_the_drawing_origin(self):
        for symbol, x, y, dx, dy in (('vdd-port', 0, 0, 1, 0), ('vee-port', -170, 70, -1, 20)):
            net = 'arbitrary-supply-id'
            scene = Scene(options=self.opts, power_nets={net})
            scene.cap_rects = list(barriers(PAR, [(net, symbol, (x, y))], self.opts.wire_width))
            scene.marker_rects = [(net, (x - 24, y - 16, x + 24, y + 36))]
            with self.subTest(symbol=symbol):
                # The final two grid units carry the path off the ink, even
                # though the signal is still inside the rectangular halo.
                a = x + 24 * dx, y + dy
                for distance in (10, 12):
                    b = x + distance * dx, y + dy
                    self.assertTrue(segment_hits_rect(a, b, scene.marker_rects[0][1]))
                    occ = scene.prepare_occupied({})
                    for indexed in (False, True):
                        if indexed:
                            scene._search_index = True
                            occ.prepare_search(scene)
                        allowed, _, blockers = scene.edge_check('data', a, b, occ)
                        self.assertEqual(allowed, distance == 12)
                        self.assertEqual(blockers, {net} if distance == 10 else set())
                    errs = analyze_routes([('data', [(b, a)])], scene)['violations']
                    self.assertEqual([e['kind'] for e in errs],
                                     ['signal_on_supply_ink'] if distance == 10 else [])

    def test_vss_retains_a_compact_downward_seat_but_not_a_full_symbol_keepout(self):
        for net, x, y in [('VSS', -144, 32), ('vSs!', 114, -48)]:
            bars = list(barriers(PAR, [(net, 'ground', (x, y))], 2.5))
            self.assertEqual(len(bars), 1)
            self.assertEqual(bars[0][0], net)
            # Ground's real contact is 10 units above its origin.
            for side in (-1, 1):
                for distance in (10, 12):
                    xx = x + side * distance
                    self.assertEqual(segment_hits_rect((xx, y-6), (xx, y+12), bars[0][1]),
                                     distance == 10)
            self.assertFalse(segment_hits_rect((x-12, y), (x+12, y), bars[0][1]))
        self.assertFalse(list(barriers(PAR, [('0', 'ground', (0, 0))], 2.5)))

    def test_thick_wire_and_custom_supply_paths_use_actual_shape(self):
        def reaches(width):
            return any(segment_hits_rect((-30, 0), (-12, 0), box) for _, box in
                       barriers(PAR, [('rail', 'vdd-port', (0, 0))], width))
        self.assertFalse(reaches(2.5))
        self.assertTrue(reaches(5))
        pl, _, nets, index = source_case()
        pl.power_connections = experimental_connections(PAR, nets, pl, index, self.opts, enabled=True)
        scene = build_scene(PAR, nets, pl, index, self.opts)
        x, y = scene.power_markers[0]['origin']
        self.assertTrue(any(segment_hits_rect((x - 36, y), (x - 10, y), r)
                            for _, r in scene.cap_rects))
        self.assertFalse(build_scene(PAR, nets, pl, index).cap_rects)

    def test_changing_grid_pitch_does_not_allow_an_edge_between_samples(self):
        for step in (6, 10, 16):
            axis = [0, step, 2 * step]
            mid = step / 2
            self.assertEqual(mark_gaps(axis, axis, [('net', (step - 1, mid - 1, step + 1, mid + 1))]),
                             {(1, 4), (4, 1)})
            self.assertEqual(mark_gaps(axis, axis, [('net', (mid - 1, step - 1, mid + 1, step + 1))]),
                             {(3, 4), (4, 3)})

    def test_both_tree_builders_go_around_an_actual_stroke(self):
        net = 'control'
        pins = [Pin(net, 0, 'P', (-50, 0), (-40, 0), (1, 0)),
                Pin(net, 1, 'P', (50, 0), (40, 0), (-1, 0))]
        scene = Scene(options=self.opts, pins={net: pins}, all_pins={net: [p.point for p in pins]},
                      fixed_segments={net: [p.stub for p in pins]}, power_nets={'supply'},
                      bounds=(-100, -80, 100, 80))
        scene.cap_rects = list(barriers(PAR, [('supply', 'vdd-port', (0, 0))], 2.5))
        # Even a real cap that contains no track samples must stop a jump.
        scene.cap_rects.append(('supply', (4, -12, 6, 12)))
        for paths in (route_scene(scene)[0], Tracks(scene).route([net], None)[0]):
            self.assertTrue(paths)
            self.assertFalse(analyze_routes(paths, scene)['violations'])
            self.assertTrue(any(a[1] != b[1] for a, b in dict(paths)[net]))

    def test_old_files_retain_their_policy_and_new_files_replay_the_guard(self):
        old = asdict(self.opts)
        del old['protect_supply_caps']
        self.assertFalse(saved_routing_options(dict(validation=dict(parameters=old))).protect_supply_caps)
        self.assertEqual(saved_routing_options(dict(validation=dict(parameters=asdict(self.opts)))), self.opts)
        with self.assertRaises(ValueError):
            RoutingOptions(protect_supply_caps=1)

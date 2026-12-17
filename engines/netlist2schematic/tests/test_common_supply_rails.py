"""Topology and safety checks for independently reconstructed supply rails."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.power_rails import rail_core as core
from netlist2schematic.plugins.power_rails.common_rails import build_common_view
from netlist2schematic.routing.routing_rules import RoutingOptions, Scene


def supply_pair(xs=(0, 150), *, bottom=True, heights=None, names=None):
    scene = Scene(options=RoutingOptions())
    terminals = []
    dy = 1 if bottom else -1
    for i, x in enumerate(xs):
        y = heights[i] if heights else 100
        net = names[i] if names else ('VSS' if bottom else 'VDD')
        port = dict(component_id='unit'+str(i), component=i, pin='pin', net=net,
                    symbol='ground' if bottom else 'vdd-port', direction=(0, dy),
                    point=(x,y), escape=(x,y+14*dy), stub=((x,y),(x,y+24*dy)),
                    marker_rect=(x-24,y+24*dy-22,x+24,y+24*dy+22))
        terminals.append(port)
        scene.body_rects.append((i, (x-20, y-50 if bottom else y-12,
                                     x+20, y+12 if bottom else y+50)))
        scene.marker_rects.append((net,port['marker_rect']))
        scene.marker_components.append(i)
        scene.fixed_segments.setdefault(net,[]).append(port['stub'])
        scene.all_pins.setdefault(net,[]).append(port['point'])
        scene.power_nets.add(net)
    return (scene, [], terminals, dict(pin=(0,20),box=(-12,-2,12,24)),
            dict(component_text=[],supply_text=[],port_text=[],text_obstacles=[]))


class CommonRailsTests(unittest.TestCase):
    def test_dense_obstacle_scan_observes_deadline_during_one_track(self):
        from netlist2schematic.plugins.power_rails import common_rails as planner
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        scene, _, ports, _, _ = supply_pair()
        obstacles = [(-1, (700, 700, 800, 800))] * 1000
        with patch('netlist2schematic.routing.routing_rules.perf_counter',
                   side_effect=[0, 0, 2]), patch.object(planner, 'segment_hits_rect',
                                                       return_value=False) as test:
            with self.assertRaises(RoutingFailure):
                list(planner._runs(ports, 1, 130, obstacles, 100, scene.options, 600, deadline=1))
        self.assertEqual(test.call_count, 64)

    def plan(self, values, seconds=2):
        previous = deepcopy(values)
        with patch('netlist2schematic.routing.orthogonal_router._find_path',
                   side_effect=AssertionError('No signal search')):
            view = build_common_view(*values, scale=100, seconds=seconds)
        self.assertEqual(previous, values)
        self.assertTrue(self.audit(values, view)['valid'])
        self.assertLessEqual(view['diagnostics']['audits'], 16)
        self.assertLessEqual(view['diagnostics']['attempted'], core.MAX_TRIALS)
        return view

    def audit(self, data, view):
        scene, lines, terminals, geometry, hints = data
        return core.validate_view(scene, lines, terminals, geometry, view, hints, scale=100)

    def test_both_directions_real_cap_and_unequal_levels(self):
        for bottom in (True, False):
            with self.subTest(bottom=bottom):
                values = supply_pair((-151, 9, 171), bottom=bottom, heights=(30, 32, 90))
                group, = self.plan(values)['groups']
                self.assertEqual(len(group['ports']), 3)
                self.assertEqual(group['side'], 'bottom' if bottom else 'top')
                ports = {(p['component_id'],p['pin']):p for p in values[2]}
                shape = core._group_geometry(group, ports, values[3], values[0].options, 100)
                self.assertEqual(shape['rotation'], 180 if bottom else 0)
                self.assertEqual(shape['origin'][1]-shape['anchor'][1], 20 if bottom else -20)
                self.assertEqual(shape['entry'][0],shape['anchor'])

    def test_long_coplanar_row_is_one_rail_with_reflected_translated_pins(self):
        for dx,sign in ((0,1),(233,-1)):
            values = supply_pair([dx+sign*i*140 for i in range(9)], bottom=False)
            one = self.plan(values)
            self.assertEqual(one['groups'],self.plan(values)['groups'])
            self.assertEqual(self.audit(values,one)['markers_after'],1)

    def test_tight_inserted_grid_preserves_an_unobstructed_wide_row(self):
        values = supply_pair((0,218,436,654))
        scene, lines, ports, geometry, hints = values
        view = build_common_view(*values, scale=46, seconds=2)
        checked = core.validate_view(scene,lines,ports,geometry,view,hints,scale=46)
        self.assertEqual(checked['markers_after'],1)

    def test_different_native_nets_and_unrelated_ground_are_not_coalesced(self):
        for names in (['VSS','0'], ['GND','GND'], ['0','0'], ['vss','vss!'], ['VEE','VEE']):
            with self.subTest(names=names):
                self.assertFalse(self.plan(supply_pair(names=names))['groups'])
        self.assertFalse(self.plan(supply_pair(bottom=False, names=['AVDD','DVDD']))['groups'])

    def test_blocked_middle_gives_two_connected_groups(self):
        data = supply_pair((-200,-50,90,230))
        data[1].append(('foreign',[((0,40),(0,500))]))
        plan = self.plan(data)
        self.assertEqual([len(g['ports']) for g in plan['groups']],[2,2])
        self.assertEqual(self.audit(data, plan)['merged_terminals'],4)

    def test_obstacles_beyond_the_rail_allow_gap_seats_then_subgroups(self):
        for sign in (-1, 1):
            for count in (3, 5):
                xs = [150*i for i in range(count)]
                data = supply_pair(xs, bottom=sign == 1)
                # Horizontal rail is clear; only the cap seats face barriers.
                # With five taps also close both central gaps, leaving a
                # usable seat only beside a smaller group on either end.
                for x in xs + ([225, 375] if count == 5 else []):
                    data[1].append((str(x), [((x, 100+sign*62), (x, 100+sign*180))]))
                plan = self.plan(data)
                checked = self.audit(data, plan)
                if count == 3:
                    self.assertEqual(checked['markers_after'], 1)
                else:
                    self.assertLess(checked['markers_after'], count)
                    self.assertGreater(checked['markers_after'], 1)
                self.assertLessEqual(plan['diagnostics']['attempted'], core.MAX_TRIALS)
                self.assertLessEqual(plan['diagnostics']['audits'], 16)

    def test_side_entry_body_label_and_remote_paths_do_not_merge(self):
        a,b,c,d = (supply_pair() for _ in range(4))
        a[2][0]['direction']=(1,0)
        b[0].body_rects.append((3,(25,0,110,600)))
        c[4]['component_text']=[dict(bounds=(25,0,110,600), text='load')]
        d[1].append(('signal',[((0,150),(150,150)),((70,150),(70,92))]))
        for trial in (a,b,c,d,supply_pair(heights=(0,410)),supply_pair((0,900))):
            self.assertEqual(self.plan(trial)['groups'],[])

    def test_tampered_side_wire_and_net_are_rejected_on_revalidation(self):
        data = supply_pair()
        view = self.plan(data)
        for corrupt in (lambda g:g.update(side='top'), lambda g:g.pop('side'),
                        lambda g:g.update(net='0'), lambda g:g['segments'].pop(),
                        lambda g:g.update(anchor=[0,30])):
            trial = deepcopy(view)
            corrupt(trial['groups'][0])
            with self.assertRaises(ValueError):
                self.audit(data,trial)

    def test_interrupted_acceptance_retains_last_committed_geometry(self):
        data = supply_pair((-250,-80,90,260))
        data[1].append(('wall',[((0,40),(0,500))]))
        audits = []
        def audit(*args, **kwargs):
            audits.append(1)
            if len(audits)>1:
                core.check_deadline(0.000001,'interrupted')
            return core.validate_view(*args,**kwargs)
        with patch('netlist2schematic.plugins.power_rails.common_rails.validate_view',audit):
            trial = self.plan(data)
        self.assertEqual(trial['diagnostics']['stop_reason'],'time_budget')
        self.assertEqual(len(trial['groups']),1)
        self.assertEqual(self.plan(data,0)['groups'],[])

    def test_expiration_at_end_of_successful_audit_does_not_publish_late_trial(self):
        now = [0]
        def audit(*args, **kwargs):
            checked = core.validate_view(*args, **kwargs)
            self.assertTrue(checked['valid'])
            now[0] = 3
            return checked
        module = 'netlist2schematic.plugins.power_rails.common_rails.'
        with patch(module+'validate_view', audit), patch(module+'perf_counter', lambda: now[0]), \
                patch('netlist2schematic.routing.routing_rules.perf_counter', lambda: now[0]):
            view = self.plan(supply_pair())
        self.assertEqual(now[0], 3)
        self.assertEqual(view['groups'], [])
        self.assertEqual(view['diagnostics']['stop_reason'], 'time_budget')

    def test_legacy_checks_still_apply_to_archived_views(self):
        values = supply_pair(bottom=False)
        legacy = core.build_view(*values,scale=100)
        self.assertEqual(legacy['version'],core.VERSION)
        self.assertTrue(self.audit(values,legacy)['valid'])
        legacy['groups'][0]['side']='top'
        with self.assertRaises(ValueError):
            self.audit(values,legacy)

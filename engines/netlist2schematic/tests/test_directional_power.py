from copy import deepcopy
import os
import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tests.test_power_stub_direction import source_case as movable_source_case, PAR
from netlist2schematic.routing.directional_power import experimental_connections
from netlist2schematic.routing.routing_rules import RoutingOptions, build_scene, analyze_routes


def source_case(*args, **kwargs):
    case=movable_source_case(*args, **kwargs)
    case[0].fixed={0}
    return case


class DirectionalPowerTests(unittest.TestCase):
    def test_transistor_mirrors_polarity_duals_and_renaming_preserve_legality(self):
        from netlist2schematic.netlist.netlist_core import to_document
        for kind in ('NMOS','PMOS','NPN','PNP'):
            for orient in (0,1):
                for name in ('original','renamed42'):
                    with self.subTest(kind=kind,orient=orient,name=name):
                        pl,_,_,_=source_case()
                        positive=kind in ('NMOS','NPN')
                        rail='vdd' if positive else '0'
                        if kind in ('NMOS','PMOS'):
                            device=dict(cls='MOS',type=kind,d='output',g='control',s=rail,bulk=rail)
                        else:
                            device=dict(cls='BJT',type=kind,c='output',b='control',e=rail)
                        doc=to_document({name:device});pl.comps=doc['components'];pl.orient=[orient]
                        if name!='original':
                            pl.column_x=[x+80 for x in pl.column_x]
                            pl.row_y=[y-40 for y in pl.row_y]
                        records=experimental_connections(PAR,doc['nets'],pl,{name:0},RoutingOptions(),enabled=True)
                        self.assertIsNotNone(records)
                        pl.power_connections=records
                        scene=build_scene(PAR,doc['nets'],pl,{name:0})
                        self.assertEqual(analyze_routes(scene.fixed_segments,scene)['violations'],[])

    def test_movable_source_keeps_existing_orientation_repair_policy(self):
        pl, comps, nets, index=movable_source_case()
        self.assertIsNone(experimental_connections(PAR,nets,pl,index,RoutingOptions(),enabled=True))
    def test_preflight_uses_real_multisegment_marker_entry_and_still_rejects_bodies(self):
        from netlist2schematic.plugins.preflight.placement_preflight import _static_faults
        pl, comps, nets, index = source_case()
        pl.power_connections = experimental_connections(PAR,nets,pl,index,RoutingOptions(),enabled=True)
        self.assertEqual(_static_faults(PAR,pl,nets,index,RoutingOptions(),None)['count'], 0)
        # Move the return leg into the source body while keeping a connected,
        # orthogonal path and the exact first/last port direction.
        record = pl.power_connections[0]
        pin = tuple(pl.pin_world(0, '+'))
        path = record['segments']
        lane = pin[0]+4
        a, b, c, d = path[0][0],path[0][1],path[1][1],path[2][1]
        record['segments'] = [[a,b],[b,[lane,b[1]]],[[lane,b[1]],[lane,d[1]]]]
        record['anchor'] = [lane,d[1]]
        faults = _static_faults(PAR,pl,nets,index,RoutingOptions(),None)
        self.assertGreater(faults['count'], 0)
        self.assertTrue(any(f['kind']=='power_body' for f in faults['violations']))

    def test_mos_passive_flow_and_formal_redraw_without_experiment_enabled(self):
        from netlist2schematic.flow.run_flow import run
        from netlist2schematic.plugins.formal_output import formal_output
        from netlist2schematic.plugins.power_rails import power_rails
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder); source=root/'case.cir'
            source.write_text('.model modelx PMOS\nMrenamed out gate 0 0 modelx\n'
                              'Rrenamed out 0 1k\n.end\n',encoding='utf8')
            with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_POWER='directional'),redirect_stdout(io.StringIO()):
                run(source, iterations=0, candidate_id='2', quality_seconds=15,
                    fallback='off', simplify_routes='off', out_dir=root/'generated')
            saved=root/'generated/case-placement.json'
            data=json.loads(saved.read_text(encoding='utf8'))
            self.assertTrue(data['validation']['valid'])
            self.assertEqual(data['directional_power']['version'],'opposed-supply-exit-v1')
            with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_POWER='off'):
                result=formal_output.generate(saved,root/'formal')
                replay=formal_output.redraw(result['artifacts']['json'],root/'replay')
                self.assertEqual(Path(result['artifacts']['svg']).read_bytes(),
                                 Path(replay['artifacts']['svg']).read_bytes())
                self.assertTrue(result['validation']['valid'])
                self.assertEqual(result['power_snapshot']['view']['groups'],[])
                context=power_rails._load_context(saved)
                with self.assertRaisesRegex(ValueError,'without merging'):
                    power_rails._validate(context,{'groups':[{}]})

    def test_opposed_supply_leads_are_legal_without_rotating_or_moving_the_device(self):
        for family in ('ISRC', 'VSRC'):
            for rail,pin,orient in (('vdd','+',2),('vdd','-',0),('0','+',0),('0','-',2)):
                with self.subTest(family=family, rail=rail, pin=pin):
                    pl, comps, nets, index = source_case(family, rail, pin, orient)
                    before = deepcopy(pl.__dict__)
                    with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_POWER='directional'), patch(
                            'netlist2schematic.routing.orthogonal_router._find_path', side_effect=AssertionError('A*')):
                        scene = build_scene(PAR, nets, pl, index)
                    self.assertIsNotNone(scene.power_connections)
                    self.assertEqual(analyze_routes(scene.fixed_segments, scene)['violations'], [])
                    self.assertEqual(before, pl.__dict__)

    def test_default_and_previously_legal_directions_keep_legacy_geometry(self):
        for orient in range(4):
            pl, comps, nets, index = source_case('VSRC', 'vdd', '+', orient)
            self.assertIsNone(experimental_connections(PAR,nets,pl,index,RoutingOptions(),enabled=False))
            if orient != 2:
                self.assertIsNone(experimental_connections(PAR,nets,pl,index,RoutingOptions(),enabled=True))

    def test_relocated_connections_replay_with_experiment_off_and_reject_tampering(self):
        pl, comps, nets, index = source_case()
        records = experimental_connections(PAR,nets,pl,index,RoutingOptions(),enabled=True)
        pl.power_connections = records
        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_POWER='off'):
            scene = build_scene(PAR,nets,pl,index)
            self.assertEqual(analyze_routes(scene.fixed_segments,scene)['violations'], [])
            pl.power_connections[0]['net'] = 'wrong'
            with self.assertRaisesRegex(ValueError, 'does not match'):
                build_scene(PAR,nets,pl,index)

    def test_recomputation_tracks_translation_and_respects_custom_clearance(self):
        pl, comps, nets, index = source_case()
        options = RoutingOptions(halo=18, grid_step=4)
        a = experimental_connections(PAR,nets,pl,index,options,enabled=True)
        pl.column_x = [x+80 for x in pl.column_x]
        pl.row_y = [y-40 for y in pl.row_y]
        b = experimental_connections(PAR,nets,pl,index,options,enabled=True)
        self.assertEqual(tuple(b[0]['anchor']), (a[0]['anchor'][0]+80,a[0]['anchor'][1]-40))
        pl.power_connections = b
        scene = build_scene(PAR,nets,pl,index,options=options)
        self.assertEqual(analyze_routes(scene.fixed_segments,scene)['violations'], [])


if __name__ == '__main__':
    unittest.main()

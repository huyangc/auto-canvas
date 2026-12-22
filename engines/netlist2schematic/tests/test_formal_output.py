"""Formal output is an independent, replayable last-stage display plugin."""
import builtins
from contextlib import ExitStack, redirect_stdout
from copy import deepcopy
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from netlist2schematic.common.sa_common import ROOT, read_json, write_json
from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.formal_output import formal_output as plugin
from netlist2schematic.plugins.power_rails import power_rails as supply


class FormalOutputTests(unittest.TestCase):
    def test_directional_caption_variant_gets_its_own_formal_identity(self):
        view = dict(version='legacy', scale=1, groups=[])
        power = dict(view=view.copy(), original_file_sha256='same', dependencies=[])
        legacy = plugin._identity(power, {}, 'Title')
        self.assertEqual(legacy['power_geometry'], view)
        power['view']['vss_captions'] = 'native-vss-v1'
        tagged = plugin._identity(power, {}, 'Title')
        self.assertNotEqual(supply._digest(tagged), supply._digest(legacy))

    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory(prefix='formal-output-tests-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root=Path(cls.temp.name)
        cls.include=cls.root/'empty.inc';cls.include.write_bytes(b'')
        cls.source=cls.root/'local.cir'
        cls.source.write_text('.include "empty.inc"\n.model pm PMOS\n'
            'M1 drain g1 VDD VDD pm\nM2 drain g2 VDD VDD pm\n.end\n',encoding='utf8')
        original_import=builtins.__import__
        def guard(name,*args,**kwargs):
            if name.startswith(('netlist2schematic.plugins.formal_output','netlist2schematic.plugins.power_rails')):
                raise AssertionError('Explicit formal-output off must not import display plugins')
            return original_import(name,*args,**kwargs)
        with patch('builtins.__import__',side_effect=guard),redirect_stdout(io.StringIO()):
            run_flow.run(cls.source,iterations=0,candidate_id='1',seed=17,
                quality_seconds=10,fallback='off',simplify_routes='off',formal_output='off',out_dir=cls.root/'native')
        cls.saved=cls.root/'native/local-placement.json'
        cls.original=cls.saved.read_bytes()

    def setUp(self):
        self.case=tempfile.TemporaryDirectory(prefix='case-',dir=self.root)
        self.addCleanup(self.case.cleanup)
        self.folder=Path(self.case.name)

    def generate(self,**kwargs):
        return plugin.generate(self.saved,self.folder/'formal',**kwargs)

    def test_deep_staging_keeps_long_public_names_and_replay(self):
        # The formal plugin nests a second fingerprint and a temporary
        # directory. Check both the Windows path limit and the public name.
        saved = self.folder / ('long_' + 'cell_' * 10 + 'a-placement.json')
        saved.write_bytes(self.original)
        staged = []
        overlay = supply._overlay_svg

        def check(path, *args, **kwargs):
            staged.append(Path(path))
            return overlay(path, *args, **kwargs)

        with patch.object(supply, '_overlay_svg', side_effect=check):
            result = plugin.generate(saved, self.folder / 'recorded')
        self.assertTrue(staged)
        self.assertTrue(all(len(p.name) <= 12 for p in staged))
        base = result['power_snapshot']['base']
        self.assertTrue(base.startswith('long_'))
        for key, filename in result['power_snapshot']['artifacts'].items():
            path = Path(filename)
            self.assertTrue(path.is_file(), key)
            self.assertTrue(path.name.startswith(base + '-power-rails'))
        replay = plugin.redraw(result['artifacts']['json'], self.folder / 'verified')
        self.assertEqual(result['svg_sha256'], replay['svg_sha256'])

    def test_untagged_ground_archive_uses_its_original_strokes_and_exact_hash(self):
        source = self.folder/'ground.cir'
        source.write_text('.model nm NMOS\nM1 out in 0 0 nm\n.end\n', encoding='utf8')
        with redirect_stdout(io.StringIO()):
            run_flow.run(source, iterations=0, candidate_id='1', seed=17,
                         quality_seconds=10, fallback='off', simplify_routes='off',
                         formal_output='off', out_dir=self.folder/'native')
        saved = self.folder/'native/ground-placement.json'
        # Simulate an archive written before contact-aware ground drawing.
        with patch('netlist2schematic.rendering.ground_ink.fit_ground',
                   side_effect=lambda shape, origin, wires: (shape, origin)) as fit:
            old = plugin.generate(saved, self.folder/'original', power_rails='off')
        self.assertTrue(fit.called)
        power = old['power_snapshot']
        self.assertEqual(power['view'].pop('ground_ink'), 'contact-fit-v1')
        power['view_sha256'] = supply._digest(power['view'])
        power['fingerprint'] = supply._digest(dict(
            version=power['version'], original=power['original'],
            dependencies=power['dependencies'], seconds=power['policy']['seconds']))
        old['fingerprint'] = plugin._digest(plugin._identity(power, old['policy'], old['title']))
        old['snapshot_sha256'] = plugin._digest(plugin._snapshot(old))
        path = self.folder/'untagged.json'
        write_json(path, old)
        with patch('netlist2schematic.rendering.ground_ink.fit_ground',
                   side_effect=AssertionError('A legacy replay must keep the original strokes')):
            replay = plugin.redraw(path, self.folder/'replay')
        self.assertEqual(replay['svg_sha256'], old['svg_sha256'])
        self.assertEqual(replay['fingerprint'], old['fingerprint'])
        old['svg_sha256'] = '0'*64
        old['snapshot_sha256'] = plugin._digest(plugin._snapshot(old))
        write_json(path, old)
        with self.assertRaisesRegex(ValueError, 'differs from the saved'):
            plugin.redraw(path, self.folder/'invalid')
        self.assertFalse(list((self.folder/'invalid').rglob('*.svg')))

    def test_unsupported_ground_artwork_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'ground artwork'):
            supply._fingerprint(dict(version=supply.VERSION, ground_ink='unknown'), {}, {}, 1)

    def test_common_supply_collision_retries_original_taps_only(self):
        draw = plugin.formalize_svg
        selected = []
        def clash(source, dest, context, view, **kwargs):
            selected.append(view['version'])
            if view['groups']:
                raise plugin.FormalTextCollision('No safe label seat')
            return draw(source, dest, context, view, **kwargs)
        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_COMMON_RAILS='project'), \
                patch.object(plugin, 'formalize_svg', side_effect=clash):
            outcome = self.generate()
        self.assertEqual(selected, [supply.COMMON_VERSION, supply.COMMON_VERSION])
        self.assertEqual(outcome['power_snapshot']['view']['groups'], [])
        referenced = (set(outcome['artifacts'].values()) |
                      set(outcome['power_snapshot']['artifacts'].values()))
        published = {str(p) for p in (self.folder/'formal').rglob('*') if p.is_file()}
        self.assertEqual(published, referenced)
        record = read_json(outcome['artifacts']['power_json'])
        self.assertTrue(all(Path(p).is_file() for p in record['artifacts'].values()))
        plugin.redraw(outcome['artifacts']['json'], self.folder/'redraw')

    def test_retry_keeps_named_vss_distinct_from_ground_and_seats_the_entire_text(self):
        from netlist2schematic.rendering.sa_render import _text_box
        source = self.folder/'tap.cir'
        source.write_text('.model nm NMOS\nM1 out a VSS! VSS! nm\n'
                          'M2 out b VSS! VSS! nm\nM3 out c 0 0 nm\n.end\n', encoding='utf8')
        with redirect_stdout(io.StringIO()):
            run_flow.run(source, iterations=0, candidate_id='1', seed=17,
                         quality_seconds=10, fallback='off', simplify_routes='off',
                         formal_output='off', out_dir=self.folder/'native')
        draw = plugin.formalize_svg

        def clash(src, dest, context, view, **kwargs):
            self.assertEqual([h['text'] for h in context['hints']['supply_text']
                              if h['net'] == 'vss!'], ['VSS!', 'VSS!'])
            if view['groups']:
                raise plugin.FormalTextCollision('No safe label seat')
            return draw(src, dest, context, view, **kwargs)

        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_COMMON_RAILS='project'), \
                patch.object(plugin, 'formalize_svg', side_effect=clash):
            outcome = plugin.generate(self.folder/'native/tap-placement.json', self.folder/'result')
        power = outcome['power_snapshot']
        self.assertEqual(power['view']['diagnostics']['stop_reason'], 'formal_label_collision')
        clean = ET.parse(power['artifacts']['clean_svg'])
        supplies = [t for t in clean.iter() if t.get('data-presentation-kind') == 'supply']
        self.assertCountEqual([t.text for t in supplies], ['GND', 'VSS!', 'VSS!'])
        for label in supplies:
            bounds = _text_box(float(label.get('x')), float(label.get('y')), label.text,
                               label.get('text-anchor'))
            for actual, expected in zip(label.get('data-label-box').split(), bounds):
                self.assertAlmostEqual(float(actual), expected, places=2)
        self.assertEqual([t['text'] for t in outcome['style']['labels'] if t['kind']=='supply'],
                         ['VSS!', 'VSS!'])
        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_COMMON_RAILS='off'):
            plugin.redraw(outcome['artifacts']['json'], self.folder/'redraw')

    def test_disposable_corridor_render_includes_real_formal_labels(self):
        from netlist2schematic.flow.corridor_check import verify
        before = self.saved.read_bytes()
        candidate = self.folder/'candidate-placement.json'
        candidate.write_bytes(before)
        labels = verify(candidate, 'auto', 'Labels', 10.)
        self.assertEqual({label['component'] for label in labels if label['kind']=='component'},
                         {'M1', 'M2'})
        self.assertEqual(candidate.read_bytes(), before)

    def test_common_supply_failure_does_not_mask_invalid_inputs(self):
        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_COMMON_RAILS='project'), \
                patch.object(plugin, 'formalize_svg', side_effect=ValueError('corrupt data')) as draw:
            with self.assertRaisesRegex(ValueError,'corrupt data'):
                self.generate()
        self.assertEqual(draw.call_count, 1)

    def test_owner_without_slot_can_retry_independent_supplies(self):
        draw = plugin.formalize_svg
        def reject_shared(source, dest, context, view, **kwargs):
            if view['groups']:
                raise plugin.LabelAssignmentError('blocked owner')
            return draw(source, dest, context, view, **kwargs)
        with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_COMMON_RAILS='project'), \
                patch.object(plugin, 'formalize_svg', side_effect=reject_shared) as attempt:
            outcome = self.generate()
        self.assertEqual(attempt.call_count, 2)
        self.assertFalse(outcome['power_snapshot']['view']['groups'])

    def test_generate_never_calls_search_or_changes_native(self):
        with ExitStack() as stack:
            for name in ('netlist2schematic.routing.orthogonal_router._find_path',
                         'netlist2schematic.routing.sa_routing.final_route',
                         'netlist2schematic.layout.structured_placement._anneal'):
                stack.enter_context(patch(name,side_effect=AssertionError('No new search')))
            result=self.generate()
        self.assertTrue(result['validation']['valid'])
        self.assertEqual('merged',result['power_snapshot']['view']['status'])
        self.assertEqual(1,result['validation']['power']['markers_removed'])
        self.assertEqual(self.original,self.saved.read_bytes())
        self.assertEqual(json.loads(self.original),result['power_snapshot']['original'])
        document=ET.parse(result['artifacts']['svg']).getroot()
        self.assertEqual(plugin.STYLE_VERSION,document.get('data-style-profile'))
        self.assertTrue(all(v==0 for v in result['style']['text_validation'].values()))

    def test_off_keeps_all_power_markers_but_applies_typography(self):
        result=self.generate(power_rails='off')
        self.assertEqual([],result['power_snapshot']['view']['groups'])
        self.assertEqual(0,result['validation']['power']['markers_removed'])
        self.assertEqual(15.116,result['style']['font_size'])

    def test_no_temporary_artifact_paths_are_saved(self):
        result=self.generate()
        for path in result['artifacts'].values():self.assertTrue(Path(path).is_file())
        power=read_json(result['artifacts']['power_json'])
        for path in power['artifacts'].values():self.assertTrue(Path(path).is_file())
        self.assertNotIn('.formal-stage-',Path(result['artifacts']['json']).read_text(encoding='utf8'))

    def test_redraw_preserves_exact_svg_and_never_replans_supplies(self):
        result=self.generate()
        before=Path(result['artifacts']['svg']).read_bytes()
        with patch.object(supply,'generate',side_effect=AssertionError('Do not reselect VDD')):
            replay=plugin.redraw(result['artifacts']['json'],self.folder/'replay')
        self.assertEqual(before,Path(replay['artifacts']['svg']).read_bytes())
        self.assertEqual(result['native_metrics'],replay['native_metrics'])
        self.assertEqual(result['power_snapshot']['view'],replay['power_snapshot']['view'])

    def test_old_redraw_does_not_inherit_new_label_search_setting(self):
        result=self.generate()
        with patch.dict(os.environ,{'NETLIST2SCHEMATIC_RSI_LABEL_SLOTS':'boundary'}), \
             patch.object(plugin,'formalize_svg',wraps=plugin.formalize_svg) as renderer:
            replay=plugin.redraw(result['artifacts']['json'],self.folder/'replay')
        self.assertEqual('off',renderer.call_args.kwargs['slot_completion'])
        self.assertEqual(result['svg_sha256'],replay['svg_sha256'])

    def test_unknown_saved_label_search_version_is_rejected(self):
        result=self.generate()
        path=Path(result['artifacts']['json'])
        altered=read_json(path)
        altered['style']['label_assignment']['slot_completion']={'version':'future-unknown'}
        altered['snapshot_sha256']=plugin._digest(plugin._snapshot(altered))
        write_json(path,altered)
        with self.assertRaisesRegex(ValueError,'Unsupported nearby label completion'):
            plugin.redraw(path,self.folder/'replay')

    def test_redraw_does_not_require_historical_native_json(self):
        copy=self.folder/'copy-placement.json';copy.write_bytes(self.original)
        result=plugin.generate(copy,self.folder/'formal')
        copy.unlink()
        replay=plugin.redraw(result['artifacts']['json'],self.folder/'replay')
        self.assertEqual(result['svg_sha256'],replay['svg_sha256'])

    def test_include_change_is_rejected(self):
        result=self.generate()
        self.include.write_bytes(b'* changed\n')
        try:
            with self.assertRaisesRegex(ValueError,'dependency changed'):
                plugin.redraw(result['artifacts']['json'],self.folder/'rejected')
        finally:self.include.write_bytes(b'')

    def test_bad_native_connectivity_is_not_rescued(self):
        data=json.loads(self.original);data['routes']={}
        path=self.folder/'broken.json';write_json(path,data)
        with self.assertRaises(ValueError):plugin.generate(path,self.folder/'rejected')
        self.assertFalse((self.folder/'rejected').exists())

    def test_rehashed_wrong_supply_net_still_fails_independent_geometry(self):
        result=self.generate();data=deepcopy(result);power=data['power_snapshot']
        power['view']['groups'][0]['net']='wrong'
        power['view_sha256']=supply._digest(power['view'])
        data['fingerprint']=plugin._digest(plugin._identity(power,data['policy'],data['title']))
        data['snapshot_sha256']=plugin._digest(plugin._snapshot(data))
        changed=self.folder/'changed-formal.json';write_json(changed,data)
        with self.assertRaises(ValueError):plugin.redraw(changed,self.folder/'rejected')
        self.assertFalse(list((self.folder/'rejected').rglob('*-formal.svg')))

    def test_failed_text_export_preserves_previously_successful_artifacts(self):
        result=self.generate()
        before={p:sha256(Path(p).read_bytes()).hexdigest() for p in result['artifacts'].values()}
        with patch.object(plugin,'formalize_svg',side_effect=ValueError('no safe text spot')):
            with self.assertRaisesRegex(ValueError,'safe text'):self.generate()
        self.assertTrue(all(sha256(Path(p).read_bytes()).hexdigest()==h for p,h in before.items()))
        self.assertEqual(self.original,self.saved.read_bytes())

    def test_hook_failure_keeps_native_success(self):
        ctx=supply._load_context(self.saved)
        with patch.object(plugin,'generate',side_effect=ValueError('formal failure')),redirect_stdout(io.StringIO()):
            result=run_flow._finish(deepcopy(ctx['data']),ctx['par'],ctx['placement'],ctx['comps'],
                ctx['nets'],ctx['index'],'local',self.folder/'flow',
                routed_result=(ctx['routed'],ctx['metrics'],ctx['validation']),
                simplify_routes='off',formal_output='auto')
        self.assertTrue(result['validation']['valid'])
        self.assertEqual(read_json(self.saved)['routes'],json.loads(json.dumps(result['routes'])))
        self.assertTrue(read_json(self.folder/'flow/formal/plugin-diagnostics.json')['native_result_preserved'])

    def test_hook_runs_after_native_success_is_saved(self):
        ctx=supply._load_context(self.saved);calls=[];generate=plugin.generate
        def hook(path,**kwargs):
            self.assertTrue(Path(path).is_file())
            self.assertTrue(Path(path).with_name('local-clean.svg').is_file())
            calls.append(generate(path,**kwargs));return calls[-1]
        with patch.object(plugin,'generate',side_effect=hook),redirect_stdout(io.StringIO()):
            result=run_flow._finish(deepcopy(ctx['data']),ctx['par'],ctx['placement'],ctx['comps'],
                ctx['nets'],ctx['index'],'local',self.folder/'flow',
                routed_result=(ctx['routed'],ctx['metrics'],ctx['validation']),
                simplify_routes='off',formal_output='auto')
        self.assertEqual(1,len(calls));self.assertTrue(calls[0]['validation']['valid'])
        self.assertEqual(read_json(self.folder/'flow/local-placement.json'),calls[0]['power_snapshot']['original'])

    def test_cli_default_auto_and_explicit_policies_for_all_input_modes(self):
        modes=[(['input.cir'],'run'),(['--reroute-placement','saved.json'],'reroute_placement'),
               (['--simplify-placement','saved.json'],'simplify_placement')]
        for arguments,method in modes:
            for options in ([],['--formal-output','off'],['--formal-output','auto'],['--formal-output','auto','--formal-power-rails','off']):
                with self.subTest(method=method,options=options),patch.object(run_flow,method,return_value={}) as call:
                    self.assertEqual(0,run_flow.main(arguments+options))
                    self.assertEqual('off' if options==['--formal-output','off'] else 'auto',call.call_args.kwargs['formal_output'])
                    self.assertEqual('off' if '--formal-power-rails' in options else 'auto',call.call_args.kwargs['formal_power_rails'])

    def test_standalone_cli_works_from_another_directory(self):
        command=[sys.executable,'-X','utf8','-B',str(ROOT/'netlist2schematic/plugins/formal_output/formal_output.py'),
            '--placement',str(self.saved),'--out-dir',str(self.folder/'external'),'--power-rails','off']
        result=subprocess.run(command,cwd=self.folder,capture_output=True,text=True,encoding='utf8',timeout=15,
                              creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        self.assertEqual(0,result.returncode,result.stderr)
        self.assertEqual(1,len(list((self.folder/'external').rglob('*-formal.svg'))))


if __name__=='__main__':unittest.main()

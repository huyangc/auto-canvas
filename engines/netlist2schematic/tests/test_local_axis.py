"""Synthetic evidence, protected columns and transaction boundaries."""
from copy import deepcopy
import json
import os
from pathlib import Path
import tempfile
from time import perf_counter
import unittest
from unittest.mock import patch

from netlist2schematic.layout import local_axis as axis
from netlist2schematic.routing.routing_rules import RoutingOptions
from tests.test_passive_placement import base_placement, source as ideal_source
from tests.test_series_alignment import device, PAR


def fixture(symbol='nmos', mirror=False):
    drain, source = axis.CHANNELS[symbol]
    upper = symbol in ('pmos', 'pnp')
    devices = {'L': device(symbol, 'x', 'p', 'shared'),
               'R': device(symbol, 'y', 'q', 'shared'),
               'T': device(symbol, 'shared', 'v', 'vdd' if upper else '0')}
    positions = dict(L=(1, 2), R=(1, 4), T=(0 if upper else 2, 2))
    if mirror:
        devices = dict(reversed(list(devices.items())))
        positions = {name: (r, 6-c) for name, (r, c) in positions.items()}
    pl, comps, nets, index = base_placement(devices, positions)
    structs = [dict(kind='differential_pair', confidence='high',
                    roles=dict(left='L', right='R', tail=['T']))]
    ports = [dict(source='formal', net=n, role='control') for n in ('p', 'q')]
    return pl, comps, nets, index, structs, ports


def run_case(case, *, stop=None, limit=4, edges=()):
    pl, comps, nets, idx, structs, ports = case
    alignment = dict(trials=0, relations=edges)
    pairs = axis.confirmed_pairs(comps, nets, structs, ports)
    out = axis.refine(PAR, pl, nets, idx, pairs, alignment, RoutingOptions(),
                      perf_counter()+3 if stop is None else stop, limit)
    return out, alignment['local_axis']


class LocalAxisTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop('NETLIST2SCHEMATIC_RSI_DEFAULTS', None)
        os.environ.pop('NETLIST2SCHEMATIC_RSI_LOCAL_AXIS', None)

    def test_historical_group_rollback_and_single_override(self):
        os.environ['NETLIST2SCHEMATIC_RSI_DEFAULTS'] = 'off'
        _, comps, nets, _, structs, ports = fixture()
        with patch('netlist2schematic.rendering.presentation.prepare_presentation',
                   return_value={'named_ports': ports}) as presentation:
            self.assertEqual(axis.input_pairs('unused', 'top', comps, nets, structs), ())
            presentation.assert_not_called()
            os.environ['NETLIST2SCHEMATIC_RSI_LOCAL_AXIS'] = 'centered'
            dev = {c['id']: device(c['symbol'], c['nodes']['D'], c['nodes']['G'], c['nodes']['S'])
                   for c in comps}
            self.assertTrue(axis.input_pairs('unused', 'top', comps, nets, structs, devices=dev))
            presentation.assert_called_once()

    def test_hidden_terminals_disqualify_apparently_exclusive_junctions(self):
        from netlist2schematic.netlist.netlist_core import to_document
        from netlist2schematic.layout.structured_placement import _structures

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'bulk.cir'
            for extra in ('Mx z bias vss {} N', 'Qx z bias vss {} Q'):
                for net in ('vss', 'pos', 'neg', 'tail'):
                    with self.subTest(extra=extra, net=net):
                        path.write_text('.subckt top pos neg vss bias x y z\n.model N nmos\n.model Q npn\n'
                                        'Ml x pos tail vss N\nMr y neg tail vss N\nMt tail bias vss vss N\n'
                                        + extra.format(net) + '\n.ends top\n', encoding='ascii')
                        devices = axis.parse_netlist(path, cell='top')
                        doc = to_document(devices)
                        args = path, 'top', doc['components'], doc['nets'], _structures(devices)
                        self.assertEqual(len(doc['nets']['pos']), 1)
                        self.assertEqual(len(doc['nets']['tail']), 3)
                        self.assertEqual(bool(axis.input_pairs(*args)), net == 'vss')
                        self.assertEqual(bool(axis.input_pairs(*args, devices=devices)), net == 'vss')

    def test_channel_guard_checks_time_and_scans_stationary_fanout_once(self):
        n = 100
        dev = {str(i): device('nmos', 'bus', 'g', '0') for i in range(n)}
        pl, _, nets, idx = base_placement(dev, {name: (0, i) for i, name in enumerate(dev)})
        fanout = {'bus': nets['bus']}
        with patch.object(axis, 'check_deadline') as check, patch.object(pl, 'pin_world',
                                                                        return_value=(20, 10)) as pin:
            self.assertTrue(axis._keeps_straight_channels(PAR, pl, pl, fanout, idx))
            self.assertLessEqual(pin.call_count, 2*n)
            self.assertGreaterEqual(check.call_count, 2)
        with patch('netlist2schematic.routing.routing_rules.perf_counter', side_effect=[0, 0, 2]):
            with self.assertRaises(axis.RoutingFailure) as error:
                axis._keeps_straight_channels(PAR, pl, pl, fanout, idx, deadline=1)
        self.assertEqual(error.exception.diagnostics['stage'], 'local_axis_channels')

    def test_external_ports_skeleton_budget_and_roundtrip_for_both_primary_candidates(self):
        from netlist2schematic.common.sa_saved import load_placement
        from netlist2schematic.flow.run_flow import _saved_positions
        from netlist2schematic.layout.structured_placement import create_candidates

        def runs(mode):
            with patch.dict(os.environ), \
                 patch('netlist2schematic.routing.orthogonal_router._find_path',
                       side_effect=AssertionError('placement must not route')):
                if mode is None:
                    os.environ.pop('NETLIST2SCHEMATIC_RSI_LOCAL_AXIS', None)
                else:
                    os.environ['NETLIST2SCHEMATIC_RSI_LOCAL_AXIS'] = mode
                return list(create_candidates(src, cell='top', candidate_ids=[2, 3], iterations=0,
                                              passive_skeleton='auto', branch_layout='auto'))

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp)/'input.cir'
            src.write_text('.subckt top gainP gainN vdd vss ref\n.model N nmos\n.model P pmos\n'
                           'Ml a gainP s vss N\nMr b gainN s vss N\nMt s ref vss vss N\n'
                           'Mup a ref vdd vdd P\nMdown b ref vdd vdd P\nRout b vss 10k\n.ends top\n',
                           encoding='ascii')
            with patch.object(axis, 'refine', side_effect=AssertionError('disabled refinement')):
                original = runs('off')
            results = runs(None)
            explicit = runs('centered')
            self.assertEqual([x[4]['candidate_id'] for x in results], [2, 3])
            for disabled, default, centered in zip(original, results, explicit, strict=True):
                pl, comps, _, _, meta = default
                with self.subTest(candidate=meta['candidate_id']):
                    self.assertNotIn('local_axis', disabled[4]['layout_pin_alignment'])
                    self.assertEqual(_saved_positions(pl, comps), _saved_positions(*centered[:2]))
                    report = meta['layout_pin_alignment']['local_axis']
                    self.assertTrue(report['centered'])
                    self.assertTrue(report['pairs'])
                    budget = meta['passive_skeleton']['shared_local_budget']
                    self.assertLessEqual(report['trials'], budget['active_trials'])
                    self.assertLessEqual(budget['completed_trials'], 128)
                    out = Path(tmp)/'saved.json'
                    out.write_text(json.dumps(dict(source_netlist=str(src), source_cell='top',
                        layout_grid=meta['layout_grid'], placement=_saved_positions(pl, comps))), encoding='utf-8')
                    with patch.object(axis, 'refine', side_effect=AssertionError('no movement on load')):
                        _, _, _, restored, _, _, index = load_placement(out)
                    for i, comp in enumerate(comps):
                        for pin in comp['nodes']:
                            self.assertEqual(pl.pin_world(i, pin), restored.pin_world(index[comp['id']], pin))

    def test_active_only_flow_refines_candidate_two_and_keeps_reference_unchanged(self):
        from netlist2schematic.flow.aesthetic_flow import select_layout
        from netlist2schematic.flow.run_flow import _saved_positions

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp)/'pair.cir'
            src.write_text('.subckt top up down vdd vss bias\n.model N nmos\n.model P pmos\n'
                           'Ml a up s vss N\nMr b down s vss N\nMt s bias vss vss N\n'
                           'Mup a bias vdd vdd P\nMdown b bias vdd vdd P\n.ends top\n', encoding='ascii')

            def run(cid, **env):
                with patch.dict(os.environ, env):
                    return select_layout(src, cell='top', iterations=0, candidate_id=cid,
                                         column_layout='auto', passive_skeleton='off', quality_seconds=10)

            with patch.object(axis, 'refine', side_effect=AssertionError('unexpected refinement')):
                reference = run('1')
                original = run('1', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='off')
                disabled = run('2', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='off')
            self.assertEqual(_saved_positions(*reference[:2]), _saved_positions(*original[:2]))
            self.assertNotIn('local_axis', disabled[4]['layout_pin_alignment'])
            with patch.object(axis, 'refine', wraps=axis.refine) as refine:
                result = run('2')
                refine.assert_called_once()
            self.assertEqual(result[4]['candidate_id'], 2)
            report = result[4]['layout_pin_alignment']['local_axis']
            self.assertTrue(report['centered'])
            self.assertEqual(set(report['pairs'][0]['members']), {'Ml', 'Mr'})
            outward = run('2', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='outward')
            self.assertFalse(outward[4]['layout_pin_alignment']['local_axis']['centered'])

    def test_default_centers_tail_and_outward_only_preserves_tail(self):
        pl, _, _, index, _, _ = case = fixture()
        with patch.dict(os.environ):
            os.environ.pop('NETLIST2SCHEMATIC_RSI_LOCAL_AXIS', None)
            default, details = run_case(case)
            os.environ['NETLIST2SCHEMATIC_RSI_LOCAL_AXIS'] = 'outward'
            outward, gates = run_case(case)
        self.assertEqual([a['kind'] for a in details['pairs'][0]['actions']], ['outward', 'tail_center'])
        self.assertEqual([a['kind'] for a in gates['pairs'][0]['actions']], ['outward'])
        self.assertNotEqual(default.pos_of(index['T']), pl.pos_of(index['T']))
        self.assertEqual(outward.pos_of(index['T']), pl.pos_of(index['T']))

    @patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='outward')
    def test_recognition_survives_renaming_reordering_and_mirror(self):
        for kind in axis.CHANNELS:
            for mirror in (False, True):
                pl, comps, nets, index, structs, ports = case = fixture(kind, mirror)
                structs[0]['kind'] = 'bjt_differential_pair' if kind in ('pnp', 'npn') else 'differential_pair'
                new, report = run_case(case)
                order = sorted((index['L'], index['R']), key=new.pos_of)
                self.assertEqual([new.pin_dir(i, axis.CONTROLS[kind]) for i in order], ['west', 'east'])
                self.assertEqual(new.cell_of, pl.cell_of)
                self.assertEqual(new.pos_of(index['T']), pl.pos_of(index['T']))
                for i in order:
                    for pin in axis.CHANNELS[kind]:
                        self.assertEqual(pl.pin_world(i, pin), new.pin_world(i, pin))
                self.assertEqual(report['trials'], 1)
        # Only connectivity and the declared control ports carry evidence.
        repl = {'L': 'a7', 'R': 'b12', 'T': 'c', 'shared': 'sn', 'p': 'U', 'q': 'V'}
        pl, comps, nets, _, roles, ports = fixture()
        for c in comps:
            c['id'] = repl[c['id']]
            c['nodes'] = {p: repl.get(n, n) for p, n in c['nodes'].items()}
        nets = {repl.get(n, n): [(repl[name], p) for name, p in pts] for n, pts in nets.items()}
        roles[0]['roles'] = dict(left='a7', right='b12', tail=['c'])
        for p in ports:
            p['net'] = repl[p['net']]
        self.assertEqual(axis.confirmed_pairs(comps, nets, roles, ports),
                         (axis.InputPair(('a7', 'b12'), 'c', 'D'),))

    def test_ambiguous_or_non_external_is_not_an_input(self):
        for reason in ('feedback', 'clock_stack', 'cross', 'shared', 'unknown', 'only_one_port', 'weak'):
            _, comps, nets, _, structs, ports = fixture()
            if reason == 'feedback':
                nets['q'].append(('load', 'D'))
            elif reason == 'clock_stack':
                structs.append(dict(kind='differential_pair', confidence='high',
                                    roles=dict(left='X', right='Y', tail=['R'])))
            elif reason == 'cross':
                structs.append(dict(kind='cross_coupled', devices=['R', 'L']))
            elif reason == 'shared':
                nets['shared'].append(('extra', 'S'))
            elif reason == 'unknown':
                ports[0]['role'] = 'signal'
            elif reason == 'weak':
                structs[0]['confidence'] = 'relation'
            else:
                ports.pop()
            self.assertFalse(axis.confirmed_pairs(comps, nets, structs, ports), reason)

    def test_no_source_reads_when_disabled_or_flat(self):
        with patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='off'):
            self.assertFalse(axis.input_pairs('missing', 'top', [], {}, []))
        with patch.dict(os.environ):
            os.environ.pop('NETLIST2SCHEMATIC_RSI_LOCAL_AXIS', None)
            self.assertFalse(axis.input_pairs('missing', None, [], {}, []))

    @patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='centered')
    def test_fixed_input_blocks_flip_but_allows_an_independent_tail_move(self):
        pl, _, _, idx, _, _ = case = fixture()
        pl.fixed.add(idx['R'])
        out, report = run_case(case)
        for side in ('L', 'R'):
            self.assertEqual(out.pos_of(idx[side]), pl.pos_of(idx[side]))
            self.assertEqual(out.orient[idx[side]], pl.orient[idx[side]])
        self.assertEqual([a['kind'] for a in report['pairs'][0]['actions']], ['tail_center'])
        self.assertNotEqual(out.pos_of(idx['T']), pl.pos_of(idx['T']))

    @patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='outward')
    def test_failure_and_deadline_are_transactional(self):
        for reason in ('expired', 'count', 'fixed', 'unsafe', 'deadline', 'column'):
            pl, _, _, idx, _, _ = case = fixture()
            if reason == 'fixed':
                pl.fixed.add(idx['R'])
            original = deepcopy(pl)
            kwargs = {'limit': 0} if reason == 'count' else {'stop': 0} if reason == 'expired' else {}
            failure = axis.RoutingFailure('timeout', {'reason': 'quality_time_budget'})
            with patch.object(axis, '_static_faults', return_value=dict(count=1, hard=[]),
                              side_effect=failure if reason == 'deadline' else None) as check, \
                 patch.object(axis, 'preserves_columns', return_value=reason != 'column'):
                new, report = run_case(case, **kwargs)
                if reason in ('expired', 'count', 'fixed', 'column'):
                    check.assert_not_called()
                if reason in ('expired', 'count', 'deadline'):
                    self.assertEqual(report['stop_reason'], 'local_budget')
            self.assertIs(new, pl)
            self.assertEqual(new.orient, original.orient)
            self.assertFalse(hasattr(new, 'offset_x'))

    @patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='centered')
    def test_center_uses_real_ports_for_both_polarities_and_does_not_move_pair(self):
        for symbol in axis.CHANNELS:
            for mirrored in (True, False):
                pl, comps, nets, idx, structs, ports = case = fixture(symbol, mirrored)
                pl.column_x = [v+34 for v in pl.column_x]
                pl.orient[idx['L' if mirrored else 'R']] = 1
                before = deepcopy(pl)
                new, report = run_case(case)
                actions = report['pairs'][0]['actions']
                self.assertTrue(actions, (symbol, report))
                change = actions[-1]
                self.assertEqual(change['kind'], 'tail_center')
                drain, source = axis.CHANNELS[symbol]
                target = sum(pl.pin_world(idx[n], source)[0] for n in ('L', 'R')) / 2
                self.assertEqual(target, change['target'])
                self.assertLess(abs(new.pin_world(idx['T'], drain)[0]-target), abs(change['from_x']-target))
                self.assertEqual(new.orient, before.orient)
                for n in ('L', 'R'):
                    self.assertEqual(new.pos_of(idx[n]), before.pos_of(idx[n]))
                self.assertEqual(pl.pos_of(idx['T']), before.pos_of(idx['T']))

    @patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='centered')
    def test_center_shares_budget_and_honors_fixed_and_opposite_order(self):
        pl, comps, nets, idx, structs, ports = case = fixture()
        out, report = run_case(case, limit=1)
        self.assertEqual(report['stop_reason'], 'local_budget')
        self.assertEqual(report['trials'], 1)
        self.assertEqual(out.pos_of(idx['T']), pl.pos_of(idx['T']))
        pl.fixed.add(idx['T'])
        self.assertEqual(run_case(case)[1]['pairs'][0]['tail_skip'], 'fixed_tail')
        pl.fixed.clear()
        pl.cell_of[idx['T']] = (0, 2)
        self.assertEqual(run_case(case)[1]['pairs'][0]['tail_skip'], 'tail_order')

    def test_only_the_exact_mirrored_pair_may_change_origin_span_at_locked_ports(self):
        pl, comps, nets, idx, structs, ports = fixture()
        pl.column_plan = dict(local_groups=[dict(id='pair', members=['L', 'R'])],
                              edges=[], columns=[], corresponding_paths=[], side_accesses=[],
                              covered_active_count=2, active_count=3)
        trial = axis._outward(pl, [idx['L'], idx['R']], idx, [], set(), 2, 0.)
        self.assertFalse(axis.preserves_columns(pl, trial, idx))
        self.assertFalse(axis.preserves_columns(pl, trial, idx, pin_locked_pair=['T', 'R']))
        self.assertTrue(axis.preserves_columns(pl, trial, idx, pin_locked_pair=['R', 'L']))
        trial.offset_x[idx['R']] += 2
        self.assertFalse(axis.preserves_columns(pl, trial, idx, pin_locked_pair=['R', 'L']))
        trial.offset_x[idx['R']] -= 2
        pl.column_plan['local_groups'].append(dict(id='next', members=['T', 'R']))
        self.assertFalse(axis.preserves_columns(pl, trial, idx, pin_locked_pair=['R', 'L']))

    def test_valid_fixed_strokes_do_not_imply_a_clear_initial_turn(self):
        pl, _, nets, idx, _, _ = fixture()
        with patch.object(axis, 'build_scene') as make:
            scene = make.return_value
            scene.pins = {'shared': [scene.start, scene.other]}
            scene.vertex_check.return_value = (False, 0, {'p'})
            self.assertEqual(axis._guard(PAR, pl, pl, nets, idx, [], 10000,
                                         RoutingOptions(), perf_counter()+2), 'blocked_escape')
            scene.vertex_check.assert_called_once_with('shared', scene.start.escape,
                                                        scene.prepare_occupied.return_value)

    @patch.dict('os.environ', NETLIST2SCHEMATIC_RSI_LOCAL_AXIS='outward')
    def test_slide_only_after_obstruction_never_moves_a_fixed_stack(self):
        pl, comps, nets, idx, structs, ports = case = fixture()
        # A slide is allowed here because neither input lines up with the tail.
        pl.orient[idx['T']] = 1
        with patch.object(axis, '_static_faults', side_effect=[
                dict(count=1, hard=[]), dict(count=1, hard=[]), dict(count=1, hard=[]),
                dict(count=0, hard=[])]):
            out, report = run_case(case)
        self.assertEqual(report['trials'], 4)
        self.assertEqual(report['pairs'][0]['actions'][0]['translation'], 2)
        for n in ('L', 'R'):
            i = idx[n]
            self.assertEqual(out.pin_world(i, 'D')[0]-pl.pin_world(i, 'D')[0], 2)
        self.assertFalse(axis._slide_stacks(out, [idx['L'], idx['R']], idx, [], {idx['L']}, 2, 2))
        opts = RoutingOptions()
        self.assertLessEqual(max(map(abs, axis._translations(opts))), opts.center_spacing)

    def test_outward_trial_keeps_aligned_tail_even_if_centering_is_pending(self):
        for mode in ('outward', 'centered'):
            pl, _, _, idx, _, _ = case = fixture()
            # Move the tail under the input that needs flipping.
            t, r = idx['T'], idx['R']
            del pl.comp_at[pl.cell_of[t]]
            pl.cell_of[t] = (2, 4)
            pl.comp_at[pl.cell_of[t]] = t
            self.assertEqual(pl.pin_world(t, 'D')[0], pl.pin_world(r, 'S')[0])
            with patch.dict(os.environ, NETLIST2SCHEMATIC_RSI_LOCAL_AXIS=mode), \
                 patch.object(axis, '_static_faults', side_effect=[
                     dict(count=1, hard=[]), dict(count=0, hard=[])]):
                new, report = run_case(case, limit=3)
            self.assertIs(new, pl)
            self.assertEqual(report['pairs'][0]['rejected'], ['static_geometry', 'direct_join', 'direct_join'])

    def test_center_keeps_the_opposite_join_of_a_series_current_source(self):
        dev = dict(L=device('nmos', 'a', 'p', 'shared'), R=device('nmos', 'b', 'q', 'shared'),
                   T=ideal_source('ISRC', 'shared', 'mid'), B=ideal_source('ISRC', 'mid', '0'))
        pl, comps, nets, idx = base_placement(dev, dict(L=(1, 2), R=(1, 4), T=(2, 2), B=(3, 2)), {'R': 1})
        _, _, _, _, structs, ports = fixture()
        self.assertEqual(pl.pin_world(idx['T'], '-')[0], pl.pin_world(idx['B'], '+')[0])
        new, report = run_case((pl, comps, nets, idx, structs, ports))
        self.assertEqual(report['pairs'][0]['tail_skip'], 'direct_join')
        self.assertIs(new, pl)

    def test_escape_deadline_discards_trial_before_next_pin(self):
        pl, _, _, _, _, _ = case = fixture()
        clock = [0]

        def check_first(*args):
            clock[0] += 2
            return True, 0, set()

        with patch.object(axis, 'build_scene') as make, \
             patch.object(axis, '_static_faults', return_value=dict(count=0, hard=[])), \
             patch('netlist2schematic.routing.routing_rules.perf_counter', side_effect=lambda: clock[0]), \
             patch.object(axis, 'perf_counter', side_effect=lambda: clock[0]):
            scene = make.return_value
            scene.pins = {'shared': [scene.start, scene.other]}
            scene.vertex_check.side_effect = check_first
            new, report = run_case(case, stop=1)
            scene.vertex_check.assert_called_once()
            scene.prepare_occupied.return_value.prepare_search.assert_called_once_with(scene)
        self.assertEqual(report['stop_reason'], 'local_budget')
        self.assertIs(new, pl)

    def test_centering_does_not_split_a_previously_aligned_fork(self):
        for symbol in ('nmos', 'npn'):
            devices = dict(L=device(symbol, 'x', 'p', 'shared'),
                           R=device(symbol, 'y', 'q', 'shared'),
                           T=device(symbol, 'shared', 'bias', 'fork'),
                           A=device(symbol, 'fork', 'v', '0'),
                           B=device(symbol, 'fork', 'w', '0'))
            pl, comps, nets, index = base_placement(devices,
                dict(L=(1, 2), R=(1, 4), T=(2, 2), A=(3, 2), B=(3, 4)))
            pl.orient[index['R']] = 1
            _, _, _, _, structs, ports = fixture(symbol)
            trial, report = run_case((pl, comps, nets, index, structs, ports))
            self.assertEqual(report['pairs'][0]['tail_skip'], 'direct_join')
            self.assertIs(trial, pl)
            drain, source = axis.CHANNELS[symbol]
            self.assertEqual(trial.pin_world(index['T'], source)[0],
                             trial.pin_world(index['A'], drain)[0])
            # Translating the aligned neighbors together may still be safe.
            together = deepcopy(pl)
            together.offset_x = [8. if c['id'] in ('T', 'A') else 0. for c in comps]
            junction = frozenset(nets['shared'])
            self.assertTrue(axis._keeps_straight_channels(PAR, pl, together, nets, index, junction))
            together.offset_x[index['A']] = 0.
            self.assertFalse(axis._keeps_straight_channels(PAR, pl, together, nets, index, junction))

    def test_stack_shift_keeps_real_join_and_respects_fixed_member(self):
        pl, _, _, idx = base_placement(
            dict(L=device('nmos', 'a', 'p', 'z'), R=device('nmos', 'b', 'q', 'z'),
                 top=device('pmos', 'b', 'v', 'vdd')),
            dict(L=(1, 1), R=(1, 4), top=(0, 4)))
        edges = [dict(a='top', b='R', pin_a='D', pin_b='D')]
        args = (pl, [idx['L'], idx['R']], idx, edges)
        new = axis._outward(*args, set(), 2, .5)
        self.assertEqual(new.pin_world(idx['R'], 'D')[0], new.pin_world(idx['top'], 'D')[0])
        self.assertIsNone(axis._outward(*args, {idx['top']}, 2, .5))
        join = {'b': [('R', 'D'), ('top', 'D')]}
        self.assertTrue(axis._keeps_straight_channels(PAR, pl, new, join, idx))
        new.offset_x[idx['top']] += 2
        self.assertFalse(axis._keeps_straight_channels(PAR, pl, new, join, idx))

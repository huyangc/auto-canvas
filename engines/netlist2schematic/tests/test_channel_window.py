"""Cut planning must preserve pin identity and complete passive modules."""
from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from netlist2schematic.routing import channel_search, interior
from netlist2schematic.routing.sa_routing import validate_final_routes
from tests.test_supply_corridor import fixture, Row

from netlist2schematic.routing.channel_window import _translate, windows
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import Pin, RoutingOptions, build_scene


class Parts:
    def __init__(self, dx=0, dy=0, mirror=1):
        self.comps = [dict(id=v) for v in ('top', 'bottom', 'first', 'second')]
        self.row_y = [dy, dy + 100]
        self.x = [dx + mirror * x for x in (0, 240, 80, 160)]
        # The two real guests are on the upper side, but one is
        # addressed through a slot in the second logical row.
        self.passive_local_offsets = [[0, 0], [0, 0], [0, 0], [0, -100]]
        self.groups = [dict(id='island', members=['first', 'second'])]
        segment = [((dx, dy + 44), (dx, dy + 62))]
        self.passive_module_guides = dict(island=dict(
            ports=[(dx, dy + 62), (dx + 20, dy)],
            internal_routes={'signal': segment},
            routes={'signal': segment + [((dx, dy + 62), (dx, dy + 100))]}))

    def pos_of(self, i):
        return self.x[i], self.row_y[i % 2] + self.passive_local_offsets[i][1]

    @property
    def index(self):
        return {c['id']: i for i, c in enumerate(self.comps)}


def example(dx=0, dy=0, mirror=1, name='signal'):
    pl = Parts(dx, dy, mirror)
    pins = [Pin(name, i, 'A', pl.pos_of(i), pl.pos_of(i), (1, 0)) for i in (0, 1)]
    bodies = [(j, (x - 20, y - 51, x + 20, y + 51))
              for j, (x, y) in enumerate(pl.pos_of(i) for i in range(4))]
    scene = SimpleNamespace(options=RoutingOptions(), body_rects=bodies,
                            marker_rects=[], marker_components=[], pins={name: pins})
    return pl, scene, {(name, -1): 200}


class ChannelWindowTests(unittest.TestCase):
    def test_priority_changes_only_search_order_not_demand_or_allowed_cuts(self):
        pl, scene, spans = example()
        def offers(wide):
            return [(r.cut, r.gap, r.shared, second)
                    for _, r, second in windows(pl, pl.index, scene, spans, {}, pl.groups, None,
                                                wide_first=wide)]
        compact, wide = offers(False), offers(True)
        self.assertFalse(compact[0][3])
        self.assertTrue(wide[0][3])
        self.assertGreater(wide[0][1], compact[0][1])
        self.assertFalse(any(r[2] for r in wide))
        self.assertCountEqual(compact, wide)

    def test_shared_demand_tries_unchanged_local_tracks_once_before_translation(self):
        api, nets, pl, index, *_ = fixture()
        scene = build_scene(api, nets, pl, index)
        region = interior.plan(api, scene)
        shared = pl, SimpleNamespace(net='drive', shared=True), True
        with patch('netlist2schematic.routing.channel_window.windows', return_value=iter([shared])), \
                patch.object(channel_search, '_opened', return_value=()) as opened:
            plans = channel_search._boards(api, nets, pl, index, scene, region, {}, False, None,
                                            {('drive', 1): 470}, [])
            option = next(plans)
            self.assertIs(option[0], pl)
            self.assertEqual(option[4:6], ('local', 0))
            opened.assert_not_called()
            self.assertNotIn('local', [trial[4] for trial in plans])
            opened.assert_called_once()

    def test_do_not_translate_an_incomplete_module_plan(self):
        for missing in ('routes', 'ports', 'member'):
            pl, scene, _ = example()
            if missing == 'member':
                pl.groups[0]['members'].append('absent')
            else:
                del pl.passive_module_guides['island'][missing]
            original = deepcopy(vars(pl))
            self.assertIsNone(_translate(pl, pl.index, scene, {}, pl.groups, 50, 30))
            self.assertEqual(vars(pl), original)

    def test_translated_mirrored_and_renamed_have_equal_allocation(self):
        signatures = []
        for dx, dy, mirror, name in [(0, 0, 1, 'signal'), (-20, -64, -1, 'bias')]:
            pl, scene, spans = example(dx, dy, mirror, name)
            original = deepcopy(vars(pl))
            offers = list(windows(pl, pl.index, scene, spans, {}, pl.groups, None))
            self.assertEqual(len(offers), 2)
            signatures.append([(r.gap, r.y - dy) for _, r, _ in offers])
            for pose, r, _ in offers:
                self.assertEqual(r.net, name)
                self.assertGreater(r.y - dy, 51)
                self.assertLess(r.y - dy, 49 + r.gap)
                self.assertEqual(pose.pos_of(1)[1], pl.pos_of(1)[1] + r.gap)
                self.assertTrue(all(pose.pos_of(i) == pl.pos_of(i) for i in (0, 2, 3)))
                self.assertLessEqual(r.gap, scene.options.cross_clearance * 5)
            self.assertEqual(vars(pl), original)
        self.assertEqual(*signatures)

    def test_translate_each_module_as_one_body_including_protruding_stub(self):
        pl, scene, spans = example()
        pose, *_ = next(windows(pl, pl.index, scene, spans, {}, pl.groups, None))
        original = pl.passive_module_guides['island']
        guide = pose.passive_module_guides['island']
        self.assertEqual(guide['ports'], original['ports'])
        self.assertEqual(guide['routes'], original['internal_routes'])
        self.assertEqual(guide['internal_routes'], original['internal_routes'])
        self.assertIsNot(guide['ports'], original['ports'])
        self.assertEqual(len(original['routes']['signal']), 2)

    def test_shared_pressure_requires_comparable_parallel_lengths_and_overlap(self):
        pl, scene, spans = example()
        scene.pins['another'] = [Pin('another', i, 'B', (x, y), (x, y), (-1, 0))
                                 for i, (x, y) in enumerate(((120, 0), (260, 100)))]

        def first(side, length, seed=False):
            demand = {**spans, ('another', side): length}
            # A seeded peer on one side is not competing for a new slot.
            seeds = {'another': []} if seed else {}
            return next(windows(pl, pl.index, scene, demand, seeds, pl.groups, None))

        _, request, wide = first(-1, 150)
        self.assertTrue(wide and request.shared)
        self.assertFalse(first(1, 150)[2])
        self.assertFalse(first(-1, 85)[2])
        scene.pins['another'] = [Pin('another', 0, 'B', (x, 10), (x, 10), (-1, 0))
                                 for x in (120, 260)]
        self.assertFalse(first(-1, 150, seed=True)[2])
        scene.pins['another'] = [Pin('another', 0, 'B', (x, 10), (x, 10), (-1, 0))
                                 for x in (270, 390)]
        self.assertFalse(first(-1, 150)[2])

    def test_open_channel_preserves_internal_links_and_expands_only_an_external_lead(self):
        pl, scene, spans = example()
        guide = pl.passive_module_guides['island']
        guide['internal_routes'] = {'signal': [((0, 20), (0, 30))]}
        guide['ports'] = [(0, 20), (0, 30)]
        guide['routes'] = {'signal': [((0, 20), (0, 30)), ((0, 30), (0, 100)),
                                      ((0, 100), (240, 100))]}
        original = deepcopy(vars(pl))
        seeds = {'signal': guide['routes']['signal']}
        posed = _translate(pl, pl.index, scene, seeds, pl.groups, 50, 20)
        result = posed.passive_module_guides['island']
        self.assertEqual(result['ports'], guide['ports'])
        self.assertEqual(result['internal_routes'], guide['internal_routes'])
        self.assertEqual(result['routes']['signal'], [
            ((0, 20), (0, 30)), ((0, 30), (0, 120)), ((0, 120), (240, 120))])
        self.assertEqual(vars(pl), original)
        scene.pins['signal'][1] = Pin('signal', 1, 'A', (240, 60), (240, 40), (0, -1))
        self.assertIsNone(_translate(pl, pl.index, scene, seeds, pl.groups, 50, 20))

    def test_fixed_or_inseparable_modules_never_move(self):
        pl, scene, spans = example()
        def collect():
            return list(windows(pl, pl.index, scene, spans, {}, pl.groups, None))
        self.assertTrue(collect())
        pl.comps[0]['fixed'] = True
        self.assertFalse(collect())
        pl.comps[0]['fixed'] = False
        pl.passive_local_offsets[3][1] = 0
        self.assertFalse(collect())
        self.assertFalse(_translate(pl, pl.index, scene, {}, (), 50, 20))

    def test_complete_guides_cannot_be_cut_or_displaced(self):
        pl, scene, _ = example()
        self.assertIsNone(_translate(pl, pl.index, scene, {'signal': []}, pl.groups, 50, 20))
        del pl.passive_module_guides['island']['internal_routes']
        self.assertIsNone(_translate(pl, pl.index, scene, {}, pl.groups, 50, 20))

    def test_no_excess_no_cut_and_expired_search_keeps_input(self):
        pl, scene, spans = example()
        original = deepcopy(vars(pl))
        self.assertFalse(list(windows(pl, pl.index, scene, {}, {}, pl.groups, None)))
        self.assertFalse(list(windows(pl, pl.index, scene, spans, {'signal': []}, pl.groups, None)))
        with self.assertRaises(RoutingFailure):
            list(windows(pl, pl.index, scene, spans, {}, pl.groups, 0))
        self.assertEqual(vars(pl), original)

    def test_solve_through_real_obstacles_and_validate_shifted_taps(self):
        class Pair(Row):
            def pos_of(self, index):
                return self.x[index], self.row_y[index % 2]

            def pin_dir(self, index, pin):
                if pin == 'P':
                    return 'south' if index % 2 else 'north'
                return super().pin_dir(index, pin)

        api, nets, _, index, _, _ = fixture()
        pl = Pair(-1, 0, 1)
        pl.row_y = [70, 146]
        nets['VSS'] = [nets['VDD'].pop()]
        for name, power in [('T', 'VDD'), ('B', 'VSS')]:
            index[name] = len(pl.comps)
            pl.comps.append(dict(id=name, symbol='island'))
            pl.orient.append(0)
            pl.x.append(100)
            nets[power].append((name, 'P'))
        sc = build_scene(api, nets, pl, index)
        before = deepcopy(vars(pl))
        region = interior.plan(api, sc)
        plans = channel_search._boards(api, nets, pl, index, sc, region, {}, False,
                                       None, {('drive', -1): 160}, [])
        options = [q for q in plans if q[4].startswith('window')]
        self.assertTrue(options)
        pose, scene, board, order, _, gap, seeds = options[0]
        result = channel_search._search(api, nets, pose, index, scene, board, seeds, order, None)
        self.assertEqual(result[1], validate_final_routes(api, nets, pose, index, result[0])[1])
        self.assertEqual(board.interior.distance(result[0], scene), (0, 0))
        self.assertEqual(board.interior.lower, region.lower + gap)
        self.assertEqual(board.interior.upper, region.upper)
        self.assertEqual(vars(pl), before)

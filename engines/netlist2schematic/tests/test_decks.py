"""Graph partitions preserve device identity, feedback loops and conduction arrows."""

import random
import unittest
from collections import defaultdict
from time import perf_counter
from types import SimpleNamespace

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.deck_order import cuts
from netlist2schematic.plugins.composition.decks import alternatives, decks, frames
from netlist2schematic.plugins.composition.tiers import Panel
from netlist2schematic.plugins.composition.topology import compile_model


class PartitionTest(unittest.TestCase):
    def test_contract_touching_drives_before_cut(self):
        m = SimpleNamespace(
            depth=["junction"],
            rails={},
            gates=set(range(8)),
            above={"junction": [0]},
            below={"junction": [3]},
        )
        own = {i: i for i in range(8)}

        def variants(t):
            return cuts(m, own, [1] * 8, own, [((0, 3), 1)], t, [(0, 1), (1, 2), (3, 4), (5, 6)])

        options = variants(perf_counter() + 1)
        self.assertTrue(options)
        for a in options:
            self.assertEqual(a[0], a[1])
            self.assertEqual(a[0], a[2])
            self.assertLessEqual(a[0], a[3])
            self.assertEqual(set(a.values()), {0, 1})
        self.assertFalse(variants(0))

    def test_frame_requires_two_bijective_ties(self):
        pair = Panel((0,), (1,), (4,))
        cols = Panel((2,), (3,))
        for issues in [[(0, 2)], [(0, 2), (1, 2)]]:
            self.assertEqual(len(list(frames(None, [pair, cols], issues))), 2)
        [placed] = list(frames(None, [pair, cols], [(0, 3), (1, 2)]))
        self.assertLess(placed[3], placed[0])
        self.assertGreater(placed[2], placed[1])
        self.assertEqual(placed[4], 0)
        self.assertEqual(
            len(list(frames(None, [pair, Panel((2,), (3,), (5,))], [(0, 3), (1, 2)]))), 2
        )

    def test_move_feed_without_breaking_vertically_ordered_devices(self):
        m = SimpleNamespace(
            gates=set(range(4)),
            vertical={i: (i, i + 1) for i in range(4)},
            below=defaultdict(list, {3: [3]}),
        )
        origin = {0: 0, 1: 0, 2: 0, 3: 1}
        trial = list(alternatives(m, {0: -1, 1: 1, 2: 0, 3: 0}, origin, [(0, 1)]))
        self.assertLess(trial[0][2], trial[0][0])
        self.assertEqual(trial[-1], origin)
        self.assertEqual(origin[2], 0)

    def test_fold_several_copies_without_using_ids(self):
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        cs = []
        for k in range(9):
            a, b = str(k + 143), str(k + 144)
            for sym, power in (("nmos", "0"), ("pmos", "vdd")):
                cs.append(dict(symbol=sym, id=str(len(cs)), nodes={"D": b, "S": power, "G": a}))
        for seed in (1, 2, 3):
            random.Random(seed).shuffle(cs)
            m = compile_model(par, cs)
            g = correspondence(m)
            self.assertEqual(list(decks(par, m, g, 0)), [])
            pl = next(decks(par, m, g, perf_counter() + 1))
            self.assertEqual(len(pl.comp_at), len(cs))
            self.assertEqual(
                len({pl.pos_of(i)[1] for i, t in enumerate(m.types) if t == "pmos"}), 2
            )
            for i, (a, b) in m.vertical.items():
                for k in m.below[b]:
                    self.assertLess(pl.pos_of(i)[1], pl.pos_of(k)[1])

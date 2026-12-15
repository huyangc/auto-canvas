"""Compare actual proposals with the same context, observable losses and deadlines."""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.alternatives import proposal_sets
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.choose import compare
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.plugins.composition.rank_projection import (
    choose,
    control_taps,
    describe_projection,
    priority,
)
from netlist2schematic.plugins.composition.topology import compile_model


class ProjectionSelectionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")
        components = [
            dict(id="a", symbol="nmos", nodes={"D": "a", "G": "p", "S": "x"}),
            dict(id="b", symbol="nmos", nodes={"D": "b", "G": "n", "S": "x"}),
            dict(id="s", symbol="nmos", nodes={"D": "x", "G": "ref", "S": "0"}),
            dict(id="u", symbol="resistor", nodes={"1": "vdd", "2": "ref"}),
            dict(id="d", symbol="resistor", nodes={"1": "ref", "2": "0"}),
            dict(id="y", symbol="resistor", nodes={"1": "vdd", "2": "a"}),
            dict(id="z", symbol="resistor", nodes={"1": "vdd", "2": "b"}),
        ]
        cls.m = compile_model(cls.par, components)
        cls.g = correspondence(cls.m)
        cls.slots = {
            0: (-10, 90, 0),
            1: (130, 90, 1),
            2: (50, 200, 0),
            3: (-130, 90, 0),
            4: (-130, 310, 0),
            5: (0, -20, 0),
            6: (120, -20, 0),
        }

    def layout(self, overrides):
        return placement(self.par, self.m.comps, self.slots | overrides)

    def profile(self, overrides=None, **metrics):
        return describe_projection(
            self.m,
            self.layout(overrides or {}),
            dict(wirelength=1000, bends=5, crossings=1) | metrics,
            self.g,
        )

    def test_divider_need_not_align_to_top_supply_tier(self):
        self.assertEqual(control_taps(self.m, self.layout({})), dict(error=0, support=1))
        self.assertEqual(self.profile({3: (-90, 210, 0)})["tap"], dict(error=1.5, support=1))

    def test_shorter_wiring_cannot_bypass_a_correspondence_inversion(self):
        n = self.profile({5: self.slots[6], 6: self.slots[5]}, wirelength=560, crossings=0, bends=1)
        self.assertEqual(choose(self.profile(), n), "wrong_turn")

    def test_higher_priority_does_not_imply_admissibility(self):
        old = self.profile()
        new = self.profile(wirelength=360, bends=0, crossings=5)
        self.assertLess(priority(new), priority(old))
        self.assertEqual(choose(old, new), "more_crossings")

    def test_expired_deadline_skips_projections(self):
        self.assertFalse(
            any(next(iter(seq), None) for _, seq, _ in proposal_sets(self.par, self.m, self.g, 0))
        )

    def test_no_proposal_without_publish_time_or_with_fixed_poses(self):
        for fixed, seconds, reason in [
            (False, 0.1, "publication_reserve"),
            (True, 30, "fixed_component"),
        ]:
            ctx = SimpleNamespace(remaining=lambda *, reserve: seconds)
            selected = [None, None, [{"fixed": fixed}], None, None, {}, None, None, "2"]
            base = {"selected_candidate": "2"}
            with patch(
                "netlist2schematic.plugins.composition.choose.search", side_effect=AssertionError
            ):
                winner, choice, report = compare(
                    selected, base, self.par, None, None, None, "safe", 1, "strict", object(), ctx
                )
            self.assertIs(winner, selected)
            self.assertIs(choice, base)
            self.assertEqual(report["reason"], reason)
            self.assertEqual(report["choices"], [])

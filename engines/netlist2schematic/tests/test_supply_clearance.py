"""A prefilter for impossible trial rails is not an alternative validation path."""

import random
from copy import deepcopy
from unittest import TestCase, mock

from netlist2schematic.plugins.power_rails import rail_core as rail
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import (
    RoutingOptions,
    Scene,
    analyze_routes,
    merge_runs,
)
from tests.test_power_rail_core import fixture


class SupplyQuickReject(TestCase):
    def test_perpendicular_and_parallel_limits(self):
        supply = [((0, 10), (60, 10))]
        for x in (0, 9, 9.999, 10, 30):
            for candidate in [
                ((15, 10 + x), (25, 10 + x)),
                ((15, 10 + x), (15, 100 + x)),
                ((60 + x, -1), (60 + x, 15)),
            ]:
                self.assertEqual(rail._signal_clearance([candidate], supply, 10), x >= 10)
        with self.assertRaises(RoutingFailure):
            rail._signal_clearance([], supply, 10, deadline=0)

    def test_against_exhaustive_fixed_stubs(self):
        gen = random.Random(456)

        def segments():
            for _ in range(gen.randint(1, 8)):
                a = (gen.randrange(-110, 110), gen.randrange(-110, 110))
                b = list(a)
                b[gen.randrange(2)] = gen.randrange(-110, 110)
                yield a, tuple(b)

        rejected = accepted = 0
        for _ in range(250):
            options = RoutingOptions(
                grid_step=gen.choice([1.0, 2.0, 3.5]), edge_clearance=gen.uniform(0.1, 13.4)
            )
            signal = list(segments())
            raw = list(segments())
            power = rail.canonical_topology(raw)["segments"]
            scene = Scene(options=options, power_nets={"p"}, fixed_segments={"p": power})
            baseline = analyze_routes({"s": signal}, scene)
            reject = any(
                issue["kind"] == "fixed_stub_clearance" for issue in baseline["violations"]
            )
            self.assertEqual(
                rail._signal_clearance(merge_runs(signal), power, options.center_spacing),
                not reject,
            )
            rejected += int(reject)
            accepted += int(not reject)
        self.assertGreater(min(accepted, rejected), 10)

    def test_preflight_only_discards_and_never_approves(self):
        values = fixture((0, 100, 200))
        values[1].append(("conflict", [((150, 110), (150, 25)), ((150, -300), (150, 25))]))
        unchanged = deepcopy(values)
        with mock.patch.object(rail, "validate_view", wraps=rail.validate_view) as checked:
            proposal = rail.build_view(*values, scale=100)
            before = checked.call_count
            self.assertGreater(before, 0)
            self.assertEqual(len(proposal["groups"]), 1)
            self.assertTrue(
                rail.validate_view(*values[:4], proposal, values[4], scale=100)["valid"]
            )
        with (
            mock.patch.object(rail, "_signal_clearance", return_value=True),
            mock.patch.object(rail, "validate_view", wraps=rail.validate_view) as checked,
        ):
            exhaustive = rail.build_view(*values, scale=100)
            self.assertGreater(checked.call_count, before)
        self.assertEqual(exhaustive["groups"], proposal["groups"])
        self.assertEqual(values, unchanged)

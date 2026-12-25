from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import Mock, patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.routing import routing_rules as rules
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis import delivery, inline_seats
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import FAILURES


def example(mirror=False):
    run_flow.configure_resources()
    par = run_flow.load_local("place_and_route", "place-and-route.py")
    raw = ["Ra a vdd 1k", "Cx a b 10p", "Rz b z 1k", "Rb z 0 1k"]
    if mirror:
        raw = [s.replace(" b ", " mid ") for s in reversed(raw)]
    with TemporaryDirectory() as tmp:
        source = Path(tmp) / "input.cir"
        source.write_text("\n".join(["* chain", *raw, ".end", ""]))
        c = Circuit.read(par, source, None, rules.RoutingOptions(protect_supply_caps=True))

    def point(x):
        return (600-x, 240) if mirror else (x, 120)

    pieces = {"Ra": (80, 1), "Cx": (160, 3), "Rz": (264, 3), "Rb": (500, 3)}
    pl = placement(par, c.comps, {c.index[t]: (*point(x), -o % 4 if mirror else o)
                                 for t, (x, o) in pieces.items()})
    lines = [("a", 100, 140), ("mid" if mirror else "b", 180, 244), ("z", 284, 480)]
    wires = [(n, [(point(a), point(b))]) for n, a, b in lines]
    proof = validate_final_routes(par, c.nets, pl, c.index, wires, c.options)
    return c, pl, proof


class Spacing(TestCase):
    def test_chain_reversal_and_net_order_keep_separate_nets(self):
        for mirror in (False, True):
            c, pl, routed = example(mirror)
            old = deepcopy(routed)
            other, session, move = list(inline_seats.refine(c, pl, routed, perf_counter()+1))[-1]
            self.assertEqual(move["axis"], 0)
            self.assertEqual(set(move["shifts"]), {"Cx", "Rz"})
            self.assertEqual(pl.orient, other.orient)
            for name in ("Ra", "Rb"):
                i = c.index[name]
                self.assertEqual(pl.pos_of(i), other.pos_of(i))
            self.assertEqual(routed, old)
            _, metrics, proof = validate_final_routes(c.par, c.nets, other, c.index,
                                                       session[0], c.options)
            self.assertTrue(proof["valid"])
            self.assertEqual(metrics["wirelength"], old[1]["wirelength"])
            self.assertEqual(metrics["bends"], 0)
            self.assertEqual({n for n, _ in old[0]}, {n for n, _ in session[0]})
            for _, segments in session[0]:
                ((u, v),) = segments
                self.assertEqual(abs(u[0]-v[0]), 100)
            self.assertFalse(list(inline_seats.refine(c, other, session, perf_counter()+1)))

    def test_t_junction_and_intersections_are_real_limits(self):
        a = rules.canonical_topology([((0, 80), (300, 80)), ((210, 80), (210, 10))])
        b = rules.canonical_topology([((70, 20), (70, 140))])
        support, = a["adjacency"][0, 80]
        self.assertEqual(support, (210, 80))
        self.assertEqual(inline_seats._barrier({"a": a, "b": b}, "a", (0, 80), support, 0),
                         (70, 80))

    def test_guides_fixed_components_and_deadline(self):
        c, pl, wires = example()
        with self.assertRaises(FAILURES):
            list(inline_seats.refine(c, pl, wires, perf_counter()-1))
        pl.passive_module_guides = {0: {"routes": dict(wires[0])}}
        self.assertFalse(list(inline_seats.refine(c, pl, wires, perf_counter()+1)))
        pl.passive_module_guides = {}
        c.comps[c.index["Cx"]]["fixed"] = True
        self.assertFalse(list(inline_seats.refine(c, pl, wires, perf_counter()+1)))

    def test_other_net_is_a_motion_limit_but_not_a_visual_anchor(self):
        c, pl, wires = example()
        # The existing middle link is crossed near the first capacitor.
        trees = {n: rules.canonical_topology(lines) for n, lines in wires[0]}
        trees["across"] = rules.canonical_topology([((214, 30), (214, 260))])
        m = inline_seats.port_roles(c.par, c.comps)
        strips = list(inline_seats._strips(m, pl, trees, perf_counter()+1))
        chain, = inline_seats._chains(strips)
        self.assertEqual(len(chain), 2)
        self.assertEqual(chain[0].last, (244, 120))
        self.assertFalse(list(inline_seats._offers(m, pl, trees, 12, perf_counter()+1)))
        # On the actual center line the two lead lengths already agree.
        trees.pop("across")
        other, session, _ = next(inline_seats.refine(c, pl, wires, perf_counter()+1))
        trees = {n: rules.canonical_topology(lines) for n, lines in session[0]}
        trees["another"] = rules.canonical_topology([((170, 30), (170, 255))])
        self.assertFalse(list(inline_seats._offers(m, other, trees, 12, perf_counter()+1)))

    def test_shared_rows_include_peers_and_exclude_the_moving_chain(self):
        m = Mock(types=["resistor", "capacitor", "pmos", "nmos", "npn", "resistor"])
        pl = Mock()
        pl.pos_of.side_effect = [(0, 120), (0, 250), (100, 120),
                                (180, 120), (300, 210), (500, 270)].__getitem__
        chain = [Mock(component=i, axis=1) for i in (0, 1)]
        tiers = inline_seats._tiers(m, pl, chain)
        self.assertEqual(tiers, {120, 270})
        self.assertEqual(inline_seats._on_tier(120, 24, tiers, 12), 0)
        self.assertEqual(inline_seats._on_tier(250, 24, tiers, 12), 20)
        self.assertEqual(inline_seats._on_tier(120, 24, {138, 150}, 12), 24)
        self.assertEqual(inline_seats._on_tier(350, -24, {330, 480}, 12), -20)

    def test_nearby_line_cannot_worsen_lead_imbalance_or_push_neighbours(self):
        c, pl, _ = example()
        i = c.index["Cx"]
        strip = inline_seats.Strip(i, 0, ("a", (140, 120)), ("b", (180, 120)),
                                   (100, 120), (232, 120))
        self.assertEqual(inline_seats._offsets([strip], 12, pl, {178}), {})
        self.assertEqual(inline_seats._offsets([strip], 12, pl, {160}), {})

    def test_old_geometry_survives_failed_checks(self):
        c, pl, wires = example()
        before = [pl.pos_of(i) for i in range(len(c.comps))]
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), wires)
        budget = Mock()
        budget.remaining.return_value = 2
        with patch.object(inline_seats, "_clear_markers", return_value=False):
            self.assertIsNone(delivery._space_passives(c, row, None, budget, 0, {}))
        bad = Mock(return_value={"status": "valid", "assignment": {"ambiguous": 1}})
        self.assertIsNone(delivery._space_passives(c, row, bad, budget, 0, {}))
        new = delivery._space_passives(c, row, None, budget, 0, {})
        self.assertTrue(new[5]["inline_seats"]["moves"])
        self.assertNotIn("inline_seats", row[5])
        self.assertEqual(before, [pl.pos_of(i) for i in range(len(c.comps))])

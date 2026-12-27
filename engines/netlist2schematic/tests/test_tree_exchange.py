"""Tests at the immutable result and the formal publication boundary."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.tracks import Tracks
from netlist2schematic.routing import routing_rules as rules
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis import control_contacts, delivery, tree_exchange as links
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import FAILURES
from tests.test_trace_lanes import tee


def amplifier(flip=False):
    run_flow.configure_resources()
    par = run_flow.load_local("place_and_route", "place-and-route.py")
    parts = ["RL vdd out 10k", "Mdev out ctrl 0 0 n", "Ra ctrl 0 1k"]
    signal = "drive" if flip else "ctrl"
    with TemporaryDirectory() as temp:
        path = Path(temp)/"source.cir"
        rows = list(reversed(parts)) if flip else parts
        path.write_text("* gate\n.model n nmos\n" + "\n".join(rows).replace("ctrl", signal) + "\n.end\n")
        c = Circuit.read(par, path, None, rules.RoutingOptions(protect_supply_caps=True))
    centers = {"RL": (210, 80, 0), "Mdev": (220, 220, 1), "Ra": (50, 220, 1)}
    if flip:
        centers = {"RL": (190, 10, 0), "Mdev": (180, 150, 0), "Ra": (350, 150, 3)}
    pl = geometry.placement(par, c.comps, {c.index[key]: point for key, point in centers.items()})
    scene = rules.build_scene(par, c.nets, pl, c.index, c.options)
    paths, _ = Tracks(scene, landings=True).route([signal, "out"], perf_counter()+1)
    return c, pl, validate_final_routes(par, c.nets, pl, c.index, paths, c.options)


class LinkExchange(TestCase):
    def test_interval_projection_and_locked_cuts(self):
        s = ((0, 0), (0, 180))
        t = ((120, 40), (120, 220))
        a, b = s[0], t[1]
        self.assertIn(((0, 110), (120, 110)), list(links._projection(s, t, a, b)))
        rails = [s, (s[1], (120, 180)), t]
        tree = rules.canonical_topology(rails, [a, b, s[1], t[0]])
        self.assertTrue(list(links._cuts(tree, tree["pin_points"], [s, t])))
        self.assertFalse(list(links._cuts(tree, tree["pin_points"], rails)))

    def test_renamed_reflected_tee_is_still_connected(self):
        for flip in [False, True]:
            c, pl, old = tee(flip)
            before = deepcopy(old)
            net, r = list(links.refine(c, pl, old, perf_counter()+2))[-1]
            self.assertEqual(old, before)
            self.assertEqual(net, old[0][0][0])
            _, metrics, proof = validate_final_routes(c.par, c.nets, pl, c.index, r[0], c.options)
            self.assertTrue(proof["valid"])
            self.assertLess(metrics["bends"], before[1]["bends"])
            self.assertEqual(metrics["crossings"], 0)

    def test_move_only_control_and_recheck_real_route(self):
        for flip in [False, True]:
            c, pl, old = amplifier(flip)
            before = deepcopy(old)
            trial, r, group = list(control_contacts.refine(c, pl, old, perf_counter()+2))[-1]
            self.assertEqual(old, before)
            self.assertEqual(group, ["Mdev"])
            self.assertEqual(dict(old[0])["out"], dict(r[0])["out"])
            for i, comp in enumerate(c.comps):
                for pin in comp["nodes"]:
                    if pin == "G":
                        self.assertNotEqual(pl.pin_world(i, pin), trial.pin_world(i, pin))
                    else:
                        self.assertEqual(pl.pin_world(i, pin), trial.pin_world(i, pin))
            _, metrics, proof = validate_final_routes(c.par, c.nets, trial, c.index, r[0], c.options)
            self.assertTrue(proof["valid"])
            self.assertEqual(metrics["bends"], 0)
            self.assertLess(metrics["wirelength"], old[1]["wirelength"])

    def test_control_pair_with_a_third_reference(self):
        m = SimpleNamespace(nodes=[{"D": a, "G": "bias"} for a in ("a", "b", "bias")],
                            peers=[(0, 1, "gate"), (1, 2, "gate")],
                            gates={0: "bias", 1: "bias", 2: "bias"},
                            taps={"bias": [(0, "G"), (1, "G"), (2, "G"), (2, "D")]})
        place = SimpleNamespace(pos_of=lambda i:(100*i, 0), pin_world=lambda i,p:(100*i, 10))
        arms = SimpleNamespace(arms=[SimpleNamespace(members=(0, 1))])
        self.assertEqual(control_contacts._roles(m, place, arms), {0: {1}, 1: {-1}})
        self.assertEqual(control_contacts._roles(m, place), {})

    def test_frozen_layout_timeout_and_rollback(self):
        c, pl, old = amplifier()
        before = deepcopy(old)
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), old)
        budget = Mock()
        budget.remaining.return_value = .01
        self.assertIsNone(delivery._exchange(c, row, None, budget, 0, {}))
        with self.assertRaises(FAILURES):
            list(links.refine(c, pl, old, perf_counter()-1))
        budget.remaining.return_value = 10
        check = Mock(spec=[], return_value={"status": "failed"})
        self.assertIsNone(delivery._exchange(c, row, check, budget, 0, {}))
        self.assertTrue(check.called)
        self.assertNotIn("branch_access", row[5])
        self.assertEqual(old, before)
        c.comps[0]["fixed"] = True
        self.assertFalse(list(control_contacts.refine(c, pl, old, perf_counter()+1)))
        pl.power_connections = {}
        self.assertFalse(list(links.refine(c, pl, old, perf_counter()+1)))
        self.assertFalse(links._benefit(1000, 3, -1))
        self.assertFalse(links._benefit(1000, -1, 2))

"""Independent port columns must never change device terminals or require a DAG."""
from pathlib import Path
from types import SimpleNamespace
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import patch
from copy import deepcopy

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.synthesis.contact_columns import contacts, paths, propose, retains_groups
from netlist2schematic.synthesis.delivery import verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import Frontier


class PortColumnTests(TestCase):
    def test_first_solution_is_published_before_optional_trials_can_use_the_margin(self):
        first, better = SimpleNamespace(score=3), SimpleNamespace(score=2)
        module = 'netlist2schematic.synthesis.contact_columns'
        for seconds, expected in ((.35, first), (2., better)):
            with self.subTest(seconds=seconds):
                attempts = []

                def trials(frontier, end):
                    yield first
                    attempts.append(end)
                    yield better

                f = SimpleNamespace(shortlist=[], stats={})
                with patch(module + '.perf_counter', return_value=0.), patch(
                        module + '._propose', side_effect=trials):
                    propose(f, seconds)
                self.assertIs(f.shortlist[0], expected)
                self.assertEqual(bool(attempts), expected is better)

    def circuit(self, devices):
        run_flow.configure_resources()
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        with TemporaryDirectory() as temp:
            path = Path(temp) / 'stack.cir'
            path.write_text("* private stack\n.model n nmos\n.model p pmos\n"
                            + devices + "\n.end\n", encoding="utf8")
            return Circuit.read(par, path, None, RoutingOptions(protect_supply_caps=True))

    def test_reference_cannot_join_ends_of_a_stack(self):
        devices = ["Ma out bias 0 0 p", "Mb out sense middle 0 n", "Mc middle trim 0 0 n"]
        # The p-device and the two n-devices share a reference. The
        # direct internal handoffs are still ordered by facing terminals.
        for text in ("\n".join(devices), "\n".join(devices[::-1]).replace('middle', 'z')):
            c = self.circuit(text)
            self.assertIsNone(c.incidence)
            m = port_roles(c.par, c.comps)
            windows, joins = contacts(m)
            self.assertEqual(len(joins), 2)
            self.assertEqual(sorted(windows.values()), [(0, 0), (1, 1), (2, 2)])
            self.assertEqual([len(l) for l in paths(m, joins)], [3])

    def test_parallel_part_and_rail_markers_go_through_original_validation(self):
        c = self.circuit("Ma a 0 0 0 p\nMb b 0 a 0 p\nMc b x 0 0 n\nRs b a 20k")
        original = deepcopy(c.nets)
        f = Frontier(c)
        propose(f, perf_counter() + 2)
        self.assertTrue(f.shortlist)
        draft = f.shortlist[0]
        pl = draft.pose.placement
        self.assertEqual(len({pl.pin_world(c.index[k], "D")[0] for k in ("Ma", "Mb", "Mc")}), 1)
        self.assertEqual(pl.pos_of(c.index["Mb"])[1], pl.pos_of(c.index["Rs"])[1])
        _, _, proof = verify(c, draft, perf_counter() + 2)
        self.assertTrue(proof["valid"])
        self.assertEqual(original, c.nets)

    def test_private_cycle_does_not_impose_an_arbitrary_break(self):
        c = self.circuit("Ma a x b 0 n\nMb b y c 0 n\nMc c z a 0 n")
        m = port_roles(c.par, c.comps)
        self.assertFalse(contacts(m)[1])
        f = Frontier(c)
        propose(f, perf_counter() + 1)
        self.assertEqual(f.shortlist, [])

    def test_no_pairing_through_gate_or_ground(self):
        c = self.circuit("Ma a b 0 0 n\nMb b g 0 0 n\nMc c a 0 0 n")
        self.assertFalse(contacts(c.incidence)[1])

    def test_fixed_and_expired_frames_leave_original_available(self):
        c = self.circuit("Ma a b 0 0 p\nMb a x mid 0 n\nMc mid ref 0 0 n")
        f = Frontier(c)
        sentinel = object()
        f.shortlist = [sentinel]
        propose(f, perf_counter() - .01)
        c.comps[0]["fixed"] = True
        propose(f, perf_counter() + 1)
        self.assertEqual(f.shortlist, [sentinel])

    def test_do_not_buy_a_shorter_route_by_breaking_the_pair(self):
        def plan(**roles):
            return SimpleNamespace(detail={"roles": roles})

        aligned = plan(tier=0, axis=0)
        for role in ("axis", "tier", "inner", "flip"):
            broken = plan(**{role: .5})
            self.assertFalse(retains_groups(aligned, broken))
            self.assertTrue(retains_groups(broken, aligned))

"""The contact solver preserves the original tree and the publication contract."""
from copy import deepcopy
from time import perf_counter
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock

from netlist2schematic.plugins.composition.compaction import Slack
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis import contact_alignment as ca, delivery
from netlist2schematic.synthesis.search import FAILURES
from tests.test_trace_lanes import tee
from tests.test_tree_exchange import amplifier


class ContactAlignment(TestCase):
    def test_least_displacements_and_cycles(self):
        g = Slack(0)
        g.tie("pin", 0)
        g.allow(0, 1, 6)
        g.allow("pin", 2, 2)
        g.allow(2, 1, 2)
        g.allow(1, 3, 12)
        g.allow(2, 0, 0)
        self.assertEqual(ca._push(g.distances, "pin", 3, 14),
                         {"pin": 14, 0: 14, 1: 10, 2: 12})
        self.assertIsNone(ca._push(g.distances, "pin", 3, 18))

    def test_mirrored_renamed_branch_with_real_fixed_stubs(self):
        for flip in (True, False):
            c, pl, session = tee(flip)
            initial = deepcopy(session)
            before = [pl.pos_of(i) for i in range(3)]
            (new, revised, changes), = ca.refine(c, pl, session, perf_counter()+1)
            self.assertEqual(changes, {"Ra": [0, 40], "Rb": [0, 40]})
            checked = validate_final_routes(c.par, c.nets, new, c.index, revised[0], c.options)
            self.assertEqual(checked[1]["bends"], 0)
            self.assertEqual(checked[1]["wirelength"], 260)
            self.assertEqual(new.orient, pl.orient)
            self.assertEqual([pl.pos_of(i) for i in range(3)], before)
            self.assertEqual(initial, session)

    def test_resistor_follows_gate_return_without_moving_output_column(self):
        for flip in (True, False):
            c, pl, session = amplifier(flip)
            (new, result, moves), = ca.refine(c, pl, session, perf_counter()+1)
            self.assertEqual(moves, {"Ra": [0, -50]})
            for part in ("Mdev", "RL"):
                i = c.index[part]
                self.assertEqual(new.pos_of(i), pl.pos_of(i))
            self.assertEqual(result[1]["bends"], 2)
            self.assertEqual(result[1]["crossings"], session[1]["crossings"])

    def test_centred_loads_do_not_drift_to_gain_one_corner(self):
        def place(xs):
            return SimpleNamespace(pos_of=lambda i: (xs[i], 20 if i < 2 else 150),
                                   pin_world=lambda i, pin: (xs[i], 110))
        m = SimpleNamespace(nodes=[dict(a="t", b="x"), dict(a="t", b="y"),
                                   dict(D="t"), dict(D="other")],
                            gates={2: "u", 3: "v"}, rails=set(), taps={"t": [(2, "D")]})
        mates = [(0, 1)]
        old = place([-48, 48, 0, 100])
        self.assertFalse(ca._centred_loads(m, mates, old, place([-48, 90, 0, 100]), 12))
        self.assertTrue(ca._centred_loads(m, mates, old, place([-28, 68, 20, 100]), 12))
        m.rails.add("t")
        old = place([-88, 88, -100, 100])
        self.assertFalse(ca._centred_loads(m, mates, old, place([-48, 88, -100, 100]), 12))
        self.assertTrue(ca._centred_loads(m, mates, old, place([-48, 48, -100, 100]), 12))

    def test_fixed_guided_and_expired(self):
        c, pl, session = tee()
        initial = deepcopy(session)
        with self.assertRaises(FAILURES):
            list(ca.refine(c, pl, session, perf_counter()-1))
        pl.passive_module_guides = {1: {"routes": dict(session[0])}}
        self.assertEqual(list(ca.refine(c, pl, session, perf_counter()+1)), [])
        del pl.passive_module_guides
        c.comps[0]["fixed"] = True
        self.assertEqual(list(ca.refine(c, pl, session, perf_counter()+1)), [])
        self.assertEqual(session, initial)

    def test_merge_must_keep_existing_rails_and_readable_labels(self):
        c, pl, session = tee()
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), session)
        budget = SimpleNamespace(remaining=lambda reserve: 2)
        check = Mock()
        for result in [dict(status="valid", shared=[]), dict(status="failed"),
                       dict(status="valid", assignment=dict(ambiguous=1))]:
            check.with_supplies.side_effect = [result, dict(status="valid", shared=[[("Ra", 1), ("Rb", 1)]])]
            self.assertIsNone(delivery._level_contacts(c, row, check, budget, 0, {}))
        self.assertNotIn("contact_alignment", row[5])
        revised = delivery._level_contacts(c, row, None, budget, 0, {})
        self.assertEqual(revised[6][1]["bends"], 0)
        self.assertIn("contact_alignment", revised[5])
        self.assertIsNone(delivery._level_contacts(
            c, row, None, SimpleNamespace(remaining=lambda reserve: .01), 0, {}))
        row[5]["passive_skeleton"] = {"applied": True}
        self.assertIsNone(delivery._level_contacts(c, row, None, budget, 0, {}))

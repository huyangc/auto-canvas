"""A column is a geometric unit defined by real pins, not symbol origins."""
from collections import Counter
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import Mock, patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.synthesis import domains as order
from netlist2schematic.synthesis.delivery import _land_domains, package, verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import sketch, static_pose


def fixture(lines, positions, *, flip=False):
    run_flow.configure_resources()
    par = run_flow.load_local("place_and_route", "place-and-route.py")
    if flip:
        lines = [s.replace(" in ", " bias42 ") for s in lines[::-1]]
    with TemporaryDirectory() as folder:
        src = Path(folder)/"test.cir"
        src.write_text("* source\n.model n nmos\n.model b npn\n"+'\n'.join(lines)+"\n.end\n")
        c = Circuit.read(par, src, None, RoutingOptions(protect_supply_caps=True))
    pos = {c.index[k]: (600-x if flip else x, y, 1-o if flip and k[0] in 'MQ' else o)
           for k, (x, y, o) in positions.items()}
    return c, geometry.placement(c.par, c.comps, pos), port_roles(par, c.comps)


def mirrored(flip=False):
    return fixture(["Ma out in 0 0 n", "Mb out in 0 0 n", "Rc vdd out 1"],
                   {"Ma": (200, 200, 0), "Mb": (400, 200, 1), "Rc": (210, 30, 0)}, flip=flip)


class DomainTests(TestCase):
    def test_strips_move_every_tier_together_and_keep_local_center(self):
        # Two paired stacks with one feed in the middle.
        tracks = (120, 120, 240, 360, 360)
        narrowed = list(order._strips(tracks))
        self.assertTrue(narrowed)
        self.assertTrue(all(a == b < c < d == e for a,b,c,d,e in narrowed))
        self.assertTrue(any(a + e == 2*c and e - a < 210
                            for a,b,c,d,e in narrowed))
        self.assertEqual(list(order._strips((200,200))), [])

    def test_inward_shared_gate_keeps_its_bridge_after_reflection(self):
        for flip in (True, False):
            c, pl, m = fixture(["Mb out in 0 0 n", "Ma a in 0 0 n", "Rc vdd in 1"],
                               {"Ma": (200,200,1), "Mb": (400,200,0),
                                "Rc": (580,20,0)}, flip=flip)
            base = order._bank(m,pl)
            a,b = sorted(m.gates,key=base.__getitem__)
            self.assertEqual(list(order._agreements(m,pl,base,{a:1,b:-1})),[(a,b)])
            self.assertFalse(list(order._agreements(m,pl,base,{a:-1,b:-1})))

    def test_pin_columns_survive_mirror_reorder_and_relabel(self):
        for flip in (False, True):
            c, pl, m = mirrored(flip)
            key = shape(pl)
            initial = deepcopy(c.nets)
            axes = order._bank(m, pl)
            self.assertEqual(axes[c.index["Rc"]], axes[c.index["Ma"]])
            end = perf_counter() + 2
            draft = sketch(c, static_pose(c, "probe", pl, {}, end), end, Counter())
            original = verify(c, draft, end)
            changes = list(order.reorganize(c, pl, original, end))
            self.assertTrue(changes)
            for trial, witness, _ in changes:
                new = trial.pose.placement
                self.assertTrue(witness[2]['valid'])
                self.assertTrue(verify(c, trial, end)[2]['valid'])
                self.assertLess(trial.metrics['wirelength'], draft.metrics['wirelength'])
                self.assertEqual([p[1] for p in key], [p[1] for p in shape(new)])
                col = order._bank(m, new)
                self.assertEqual(col[c.index['Rc']], col[c.index['Ma']])
            self.assertEqual(shape(pl), key)
            self.assertEqual(c.nets, initial)

    def test_only_electrical_contacts_suggest_control_side(self):
        c, pl, m = fixture(["Qa a u 0 b", "Qb b v 0 b", "Qc c w 0 b"],
                           {"Qa": (150, 110, 0), "Qb": (330, 110, 0), "Qc": (500, 110, 1)})
        self.assertFalse(order._requests(m, order._bank(m, pl)))
        self.assertFalse(order._circuits(m))
        c, pl, m = fixture(["Qa a u 0 b", "Qb b u 0 b", "Qc c u 0 b"],
                           {"Qa": (150, 110, 0), "Qb": (330, 110, 0), "Qc": (500, 110, 1)})
        faces = order._requests(m, order._bank(m, pl))
        self.assertEqual(faces, {c.index["Qa"]: 1, c.index["Qc"]: -1})

    def test_independent_inputs_do_not_face_inwards(self):
        c, pl, m = fixture(["Ma a x z 0 n", "Mb b y z 0 n", "Mt z v 0 0 n"],
                           {"Ma": (150, 110, 0), "Mb": (450, 110, 1), "Mt": (290, 270, 0)})
        faces = order._requests(m, order._bank(m, pl))
        self.assertEqual(faces, {c.index["Ma"]: -1, c.index["Mb"]: 1})
        for pose in order._plan(c, m, pl, perf_counter() + 2):
            columns = order._bank(m, pose.placement)
            self.assertLessEqual(abs(columns[c.index["Mt"]]
                                     - (columns[c.index["Ma"]] + columns[c.index["Mb"]])/2), 10)

    def test_presentation_rejects_ambiguous_labels_without_mutation(self):
        c, pl, m = mirrored()
        end = perf_counter() + 2
        draft = sketch(c, static_pose(c, 'probe', pl, {}, end), end, Counter())
        state = (pl, c.comps, c.nets, c.index, {})
        old = package(c, state, verify(c, draft, end))
        backup = shape(pl), deepcopy(old[6])
        budget = Mock()
        budget.remaining.return_value = 2
        check = Mock(return_value={'status': 'valid', 'assignment': {'ambiguous': 1}})
        self.assertIsNone(_land_domains(c, old, check, budget, 0, {}))
        check.assert_called_once()
        check.return_value = {"status": "valid"}
        new = _land_domains(c, old, check, budget, 0, {})
        self.assertTrue(new[6][2]["valid"])
        self.assertEqual(new[5]["layout_grid"]["column_x"], new[1].column_x)
        self.assertEqual(new[5]["domain_plan"]["after"], new[6][1])
        self.assertEqual((shape(pl), old[6]), backup)

    def test_fixed_reserved_and_budget_exhaustion(self):
        c, pl, m = mirrored()
        end = perf_counter() + 2
        draft = sketch(c, static_pose(c, 'probe', pl, {}, end), end, Counter())
        row = package(c, (pl, c.comps, c.nets, c.index, {}), verify(c, draft, end))
        budget = Mock()
        budget.remaining.return_value = 0
        with patch.object(order, 'sketch', side_effect=AssertionError):
            self.assertIsNone(_land_domains(c, row, None, budget, 0, {}))
            budget.remaining.return_value = 2
            row[5]["passive_skeleton"] = {"sealed": True}
            self.assertIsNone(_land_domains(c, row, None, budget, 0, {}))
            c.comps[0]["fixed"] = True
            self.assertFalse(list(order.reorganize(c, pl, row[6], end)))

    def test_illegal_route_cannot_replace_current(self):
        c, pl, m = mirrored()
        end = perf_counter() + 2
        draft = sketch(c, static_pose(c, 'probe', pl, {}, end), end, Counter())
        ok = verify(c, draft, end)
        from netlist2schematic.routing.sa_routing import RoutingValidationError
        with patch.object(order, "verify", side_effect=RoutingValidationError(
                "bad", {"reason": "test"})):
            self.assertFalse(list(order.reorganize(c, pl, ok, end)))
        self.assertTrue(ok[2]["valid"])

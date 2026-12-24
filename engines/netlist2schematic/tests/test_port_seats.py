"""Physical landing trials should preserve complete strips and their real terminals."""
from collections import Counter
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.synthesis import port_seats as seats
from netlist2schematic.synthesis.delivery import _land_contacts, package, verify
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


def off_side(flip=False, kind="V"):
    return fixture(["Ma out in 0 0 n", "Mb out other 0 0 n", f"{kind}a in 0 1"],
                   {"Ma": (300, 180, 0), "Mb": (460, 180, 1), kind+"a": (104, 350, 0)}, flip=flip)


class SeatTests(TestCase):
    def test_mirrored_source_contacts_correct_polarity_and_preserves_all_switches(self):
        for flip in (True, False):
            for kind in ("V", "R", "C"):
                c, pl, m = off_side(flip, kind)
                old, nets = shape(pl), deepcopy(c.nets)
                deadline = perf_counter()+2
                draft = sketch(c, static_pose(c, "sample", pl, {}, deadline), deadline, Counter())
                self.assertIsNotNone(draft)
                base = verify(c, draft, deadline)
                trials = list(seats.refine(c, pl, base, deadline))
                self.assertTrue(trials)
                self.assertEqual(shape(pl), old)
                self.assertEqual(nets, c.nets)
                alt, witness, _ = min(trials, key=lambda row: row[0].score)
                self.assertTrue(witness[2]['valid'])
                trial = alt.pose.placement
                self.assertTrue(verify(c, alt, deadline)[2]["valid"])
                self.assertLess(alt.metrics["wirelength"], draft.metrics["wirelength"])
                for i in m.gates:
                    self.assertEqual(shape(trial)[i], old[i])
                load = c.index[kind+"a"]
                gnd, = (p for p, n in m.nodes[load].items() if n == '0')
                self.assertEqual(trial.pin_dir(load, gnd), "south")

    def test_private_series_port_has_two_independent_anchors(self):
        c, pl, m = fixture(["Qa out in 0 b", "Rx in v 1", "Ry v 0 2"],
                           {"Qa": (260,140,0), "Rx": (150,190,0), "Ry": (50,280,0)})
        sides = seats.targets(m, pl, c.index["Rx"])
        self.assertEqual(len(sides), 2)
        self.assertEqual({pt[:2] for points in sides.values() for pt in points},
                         {pl.pin_world(c.index['Qa'],'B'), pl.pin_world(c.index['Ry'],'1')})

    def test_tail_parallel_bank_and_floating_source_are_not_separated(self):
        c, pl, m = fixture(["Ma a u z 0 n", "Mb b v z 0 n", "It z 0 1",
                            "Ra a 0 1", "Ca 0 a 1", "Vx u v 1"],
                           {"Ma": (200,150,0), "Mb": (400,150,1), "It": (300,300,0),
                            "Ra": (100,300,0), "Ca": (20,300,2), "Vx": (480,240,1)})
        self.assertEqual(list(seats._eligible(m, pl)), [])

    def test_coincident_supply_row_cannot_be_lost(self):
        c, pl, m = fixture(["Ma a in 0 0 n", "Mb a v 0 0 n", "Ra in 0 1"],
                           {"Ma": (300,180,0), "Mb": (460,180,1), "Ra": (50,180,0)})
        i = c.index['Ra']
        contacts = seats.terminal_bank.rail_contacts(m, pl, [i])
        self.assertTrue(contacts)
        trials = list(seats.positions(c, m, pl, perf_counter()+2))
        self.assertTrue(trials)
        for _, p in trials:
            self.assertLessEqual(contacts, seats.terminal_bank.rail_contacts(m, p.placement, [i]))

    def test_untested_suggestion_is_not_a_delivery(self):
        c, pl, m = off_side()
        end = perf_counter()+2
        original = sketch(c, static_pose(c, 'test', pl, {}, end), end, Counter())
        base = verify(c, original, end)
        with patch.object(seats, "sketch", return_value=None):
            self.assertFalse(list(seats.refine(c, pl, base, end)))
        with patch.object(seats, "_search", side_effect=AssertionError):
            self.assertFalse(list(seats.refine(c, pl, base, perf_counter()-1)))
            c.comps[-1]['fixed'] = True
            self.assertFalse(list(seats.refine(c, pl, base, end)))

    def test_near_rail_loses_neither_height_nor_label_room(self):
        c, pl, m = fixture(["Ma a in 0 0 n", "Mb a v 0 0 n", "Ca in 0 1"],
                           {"Ma": (300,180,0), "Mb": (460,180,1), "Ca": (50,186,0)})
        i = c.index["Ca"]
        self.assertTrue(seats._common_supply(m, pl, i, 12))
        near = geometry.placement(c.par, c.comps, {**dict(enumerate(shape(pl))), i:(250,186,0)})
        self.assertFalse(seats._keeps_space(m, pl, near, [i], 12))
        for _, p in seats.positions(c, m, pl, perf_counter()+1):
            self.assertEqual(p.placement.pos_of(i)[1], 186)
            self.assertGreaterEqual(abs(310-p.placement.pos_of(i)[0]), 72)

    def test_matching_loads_shift_together_not_one_at_a_time(self):
        c, pl, m = fixture(["Ma a in 0 0 n", "Mb b v 0 0 n", "Ra a vdd 1", "Rb b vdd 1"],
                           {"Ma": (190,200,0), "Mb": (410,200,1),
                            "Ra": (80,80,2), "Rb": (520,80,2)})
        a, b = c.index['Ra'], c.index['Rb']
        changed = list(seats.positions(c, m, pl, perf_counter()+1))
        self.assertTrue(changed)
        for _, p in changed:
            x, y = p.placement.pos_of(a)[0], p.placement.pos_of(b)[0]
            self.assertLess(x, y)
            self.assertLessEqual(abs((x+y)/2 - 300), 6)
            self.assertNotEqual(x, 80)
            self.assertNotEqual(y, 520)

    def test_shared_return_is_protected_through_equal_private_arms(self):
        for flip in (False, True):
            c, pl, m = fixture(["Ma a x s1 0 n", "Mb b y s2 0 n", "Ra s1 c 1",
                                "Rb s2 c 1", "Ca c d 1", "Ib c 0 2"],
                               {'Ma': (200,100,0), 'Mb': (400,100,1), 'Ra': (200,220,0),
                                'Rb': (400,220,0), 'Ca': (520,350,0), 'Ib': (300,350,0)},
                               flip=flip)
            self.assertTrue(seats._symmetric_load(m, c.index['Ib'], 'c'))
            self.assertNotIn(c.index['Ib'], seats._eligible(m, pl))

    def test_presentation_veto_and_reserved_frames_keep_original(self):
        from unittest.mock import Mock
        budget = Mock()
        budget.remaining.return_value = 2.
        c, pl, _ = off_side()
        end = perf_counter()+2
        draft = sketch(c, static_pose(c, 'sample', pl, {}, end), end, Counter())
        state = (pl, c.comps, c.nets, c.index, {})
        saved = package(c, state, verify(c, draft, end))
        before = shape(pl), deepcopy(saved[6])
        check = Mock(return_value={'status':'valid', 'assignment':{'ambiguous':1}})
        self.assertIsNone(_land_contacts(c, saved, check, budget, 1, {}))
        check.assert_called_once()
        check.return_value = {'status':'valid'}
        new = _land_contacts(c, saved, check, budget, 1, {})
        self.assertEqual(shape(pl), before[0])
        self.assertEqual(saved[6], before[1])
        self.assertNotEqual(shape(new[1]), shape(pl))
        self.assertEqual(new[5]['layout_grid']['column_x'], list(new[1].column_x))
        self.assertEqual(new[5]['contact_plan']['after'], new[6][1])
        saved[5]['passive_skeleton'] = {'sealed':True}
        self.assertIsNone(_land_contacts(c, saved, check, budget, 1, {}))

    def test_sliding_uncrossed_contact_only_moves_authorized_part(self):
        from netlist2schematic.synthesis.contact_islands import coalesce
        from netlist2schematic.routing.routing_rules import build_scene
        from netlist2schematic.routing.sa_routing import validate_final_routes
        for dx in (-20,20):
            c, pl, m = fixture(['Ra vdd n 1', 'Rb n 0 2', 'Cc vdd 0 2p'],
                               {'Ra':(110,0,0),'Rb':(110+dx,220,0),'Cc':(390,0,0)})
            s = build_scene(c.par, c.nets, pl, c.index, c.options)
            n, = s.pins
            a,b = sorted((p.point for p in s.pins[n]), key=lambda t:t[1])
            path = [a, (a[0],110), (b[0],110), b]
            base = validate_final_routes(c.par, c.nets, pl, c.index,
                                         [(n, list(zip(path,path[1:])))], c.options)
            self.assertFalse(list(coalesce(c,pl,base,set(),{n},perf_counter()+2)))
            [(after, paths)] = coalesce(c,pl,base,{c.index['Rb']},{n},perf_counter()+2)
            self.assertEqual(paths[1]['bends'],0)
            self.assertEqual(after.pos_of(c.index['Ra']), (110,0))
            self.assertEqual(after.pos_of(c.index['Rb']), (110,220))
            self.assertEqual(pl.pos_of(c.index['Rb']), (110+dx,220))

    def test_land_then_slide_removes_the_next_jog_without_detaching_the_stack(self):
        """The top symbol and its active tap may move together or stay put."""
        for flip in (False, True):
            for dx in (0, 234):
                c, pl, _ = fixture(
                    ["Ma top in z 0 n", "Mb z in2 0 0 n", "Rc vdd top 1"],
                    {"Ma": (280+dx, 190, 0), "Mb": (300+dx, 362, 0), "Rc": (290+dx, 20, 0)},
                    flip=flip)
                old = shape(pl)
                end = perf_counter() + 2
                draft = sketch(c, static_pose(c, "frame", pl, {}, end), end, Counter())
                routed = verify(c, draft, end)
                self.assertGreater(routed[1]["bends"], 0)
                combine = [alt for alt, _, op in seats.refine(c, pl, routed, end)
                           if op == "land_and_slide"]
                self.assertTrue(combine)
                for trial in combine:
                    self.assertEqual(verify(c, trial, end)[1]["bends"], 0)
                    revised = trial.pose.placement
                    self.assertEqual(len({revised.pin_world(c.index[k], pin)[0]
                                          for k, pin in (("Ma", "D"), ("Rc", "2"),
                                                         ("Mb", "D"))}), 1)
                    for part in ("Ma", "Mb"):
                        self.assertEqual(revised.pos_of(c.index[part])[1], old[c.index[part]][1])
                    self.assertLess(trial.metrics["wirelength"], draft.metrics["wirelength"])
                self.assertEqual(shape(pl), old)

    def test_fork_and_trunk_do_not_drag_an_unrelated_supply_neighbour(self):
        from collections import defaultdict
        from netlist2schematic.synthesis.contact_islands import _hold_centres, _island
        for nmos in (True, False):
            nodes = (["Ma a in z 0 n", "Mb b e z 0 n", "Mc z p 0 0 n", "Md d q 0 0 n"]
                     if nmos else ["Qa a in z b", "Qb b e z b", "Qc z p 0 b", "Qd d q 0 b"])
            symbol = "M" if nmos else "Q"
            for flip in (True, False):
                values = [(200, 150, 0), (400, 150, 1), (290, 300, 0), (600, 300, 0)]
                c, pl, m = fixture(nodes, dict(zip([symbol+k for k in 'abcd'], values)), flip=flip)
                links = defaultdict(set)
                _hold_centres(links, m, pl)
                self.assertEqual(_island(links, c.index[symbol+"b"]),
                                 {c.index[symbol+k] for k in "abc"})

    def test_invalid_slides_or_zero_budget_leave_the_original_untouched(self):
        from netlist2schematic.synthesis import contact_islands
        from netlist2schematic.routing.sa_routing import RoutingValidationError
        c, pl, m = fixture(
            ["Ma top in z 0 n", "Mb z in2 0 0 n", "Rc vdd top 1"],
            {"Ma": (280, 190, 0), "Mb": (300, 362, 0), "Rc": (290, 20, 0)})
        end = perf_counter() + 2
        draft = sketch(c, static_pose(c, "frame", pl, {}, end), end, Counter())
        routed = verify(c, draft, end)
        snapshot = shape(pl), deepcopy(routed)
        error = RoutingValidationError("obstructed", {"reason": "clearance"})
        with patch.object(contact_islands, 'validate_final_routes', side_effect=error) as check:
            self.assertFalse(list(seats._slide_trials(c, m, draft, routed, end)))
            self.assertTrue(check.called)
        self.assertFalse(list(seats.refine(c, pl, routed, perf_counter() - .1)))
        self.assertEqual((shape(pl), routed), snapshot)

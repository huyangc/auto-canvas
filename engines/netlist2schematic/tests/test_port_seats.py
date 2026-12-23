"""Physical landing trials should keep all active pins and the accepted frame."""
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
from netlist2schematic.synthesis.delivery import verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import Frontier, sketch, static_pose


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
                f = Frontier(c)
                deadline = perf_counter()+2
                draft = sketch(c, static_pose(c, "sample", pl, {}, deadline), deadline, Counter())
                self.assertIsNotNone(draft)
                f.shortlist.append(draft)
                seats.propose(f, deadline)
                self.assertEqual(len(f.shortlist), 2)
                self.assertIs(f.shortlist[-1], draft)
                self.assertEqual(shape(pl), old)
                self.assertEqual(nets, c.nets)
                alt = f.shortlist[0]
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
        f = Frontier(c)
        end = perf_counter()+2
        original = sketch(c, static_pose(c, 'test', pl, {}, end), end, Counter())
        f.shortlist.append(original)
        with patch.object(seats, "sketch", return_value=None):
            seats.propose(f, end)
        self.assertEqual(f.shortlist, [original])
        with patch.object(seats, "_search", side_effect=AssertionError):
            seats.propose(f, perf_counter()-1)
            c.comps[-1]['fixed'] = True
            seats.propose(f, end)
        self.assertEqual(f.shortlist, [original])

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

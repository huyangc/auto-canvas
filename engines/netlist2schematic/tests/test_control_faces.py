"""Control access preserves the actual conduction topology and verified alternative."""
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
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.synthesis import control_faces as access
from netlist2schematic.synthesis.delivery import verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import Frontier, sketch, static_pose


def setup(mode="gate", mirror=False, bipolar=False):
    run_flow.configure_resources()
    par = run_flow.load_local("place_and_route", "place-and-route.py")
    wire = dict(gate=("g", "g", "0"), fork=("a", "b", "z"),
                cross=("y", "x", "0"), fan=("g", "g", "0"),
                tap=("y", "in", "z"))
    u, v, node = wire[mode]
    start = 'Q' if bipolar else 'M'
    model = "npn" if bipolar else "nmos"
    end = "n" if bipolar else "0 n"
    rows = [f"{start}a x {u} {node} {end}", f"{start}b y {v} {node} {end}",
            f"{start}t z {'g' if mode == 'fan' else 't'} 0 {end}"]
    if mirror:
        rows = [s.replace(" g ", " ctl ") for s in reversed(rows)]
    with TemporaryDirectory() as t:
        p = Path(t)/"fixture.cir"
        p.write_text("* test\n.model n " + model + "\n" + "\n".join(rows) + "\n.end\n")
        c = Circuit.read(par, p, None, RoutingOptions(protect_supply_caps=True))
    left = int(mirror ^ (mode == 'fork'))
    slots = {}
    for key, x, y, face in [('a', -110, 0, left), ('b', 110, 0, 1-left), ('t', 0, 140, 0)]:
        i = c.index[start+key]
        dx = par.pin_pos(c.comps[i]["symbol"], face, "C" if bipolar else "D")[0]
        slots[i] = 400 + (-x if mirror else x) - dx, 200+y, face
    return c, geometry.placement(par, c.comps, slots)


def board(c, pl):
    stop = perf_counter()+2
    p = static_pose(c, "fixture", pl, {}, stop)
    return sketch(c, p, stop, Counter())


class AccessTests(TestCase):
    def test_one_sided_tap_faces_the_branch_that_drives_it(self):
        for bipolar in (False, True):
            for flip in (False, True):
                c, pl = setup("tap", flip, bipolar)
                m = c.incidence
                start = 'Q' if bipolar else 'M'
                first, second = (c.index[start+suffix] for suffix in "ab")
                expected = -1 if flip else 1
                desired = access._desired(m, pl)
                self.assertEqual(desired[first], {expected})
                self.assertEqual(desired[second], {expected})

    def test_gate_and_base_rotate_without_breaking_either_axis(self):
        for bipolar in (False, True):
            for flip in (False, True):
                c, pl = setup(mirror=flip, bipolar=bipolar)
                m = c.incidence
                old = shape(pl)
                group = next((i, j) for i, j, role in m.peers if role == 'gate')
                trial = access.turn(c, m, pl, group)
                self.assertEqual(old, shape(pl))
                for i in group:
                    for key in ('C', 'E') if bipolar else ('D', 'S'):
                        self.assertEqual(pl.pin_world(i, key), trial.pin_world(i, key))
                    self.assertNotEqual(pl.orient[i], trial.orient[i])
                self.assertEqual(shape(access.turn(c, m, trial, group)), old)

    def test_cross_faces_in_input_faces_out(self):
        for role in ('cross', 'fork'):
            for flip in (False, True):
                c, pl = setup(role, flip)
                m = c.incidence
                group = next((i, j) for i, j, kind in m.peers if kind == role)
                desired = access._desired(m, pl)
                trial = access.turn(c, m, pl, group)
                for i in group:
                    self.assertEqual(desired[i], {2*trial.orient[i]-1})
                p = static_pose(c, 'done', trial, {}, perf_counter()+1)
                self.assertTrue(all(set(group).isdisjoint(other)
                                    for other in access._groups(m, trial, p.scene)))

    def test_short_gate_connection_is_a_verified_option(self):
        for flip in (False, True):
            c, pl = setup(mirror=flip)
            nets = deepcopy(c.nets)
            before = board(c, pl)
            f = Frontier(c)
            f.shortlist = [before]
            access.propose(f, perf_counter()+2)
            after = f.shortlist[0]
            self.assertIs(f.shortlist[-1], before)
            self.assertLess(after.metrics['bends'], before.metrics['bends'])
            self.assertLess(after.metrics['wirelength'], before.metrics['wirelength'])
            self.assertEqual(nets, c.nets)
            self.assertTrue(verify(c, after, perf_counter()+1)[2]['valid'])

    def test_alternate_gate_tree_keeps_unrelated_signals(self):
        c, pl = setup('fan')
        b = board(c, pl)
        scene = b.pose.scene
        jobs = access._control_roots(c.incidence, scene, b.paths)
        self.assertTrue(jobs)
        options = list(access._route(c, b, jobs, (), perf_counter()+2, {'trials': 0}))
        self.assertTrue(options)
        for opt in options:
            self.assertTrue(verify(c, opt, perf_counter()+1)[2]['valid'])
            for n, lines in b.paths:
                if n != 'g':
                    self.assertEqual(set(dict(opt.paths)[n]), set(lines))

    def test_fixed_or_expired_frame_never_rebuilt(self):
        c, pl = setup()
        f = Frontier(c)
        lead = board(c, pl)
        f.shortlist = [lead]
        with patch.object(access, '_search', side_effect=AssertionError):
            access.propose(f, perf_counter()-1)
            c.comps[-1]["fixed"] = True
            access.propose(f, perf_counter()+1)
        self.assertEqual(f.shortlist, [lead])

    def test_failed_search_does_not_mutate_fallback(self):
        c, pl = setup()
        f = Frontier(c)
        lead = board(c, pl)
        f.shortlist = [lead]
        copy = shape(pl), deepcopy(lead.paths)
        with patch.object(access, 'sketch', return_value=None):
            access.propose(f, perf_counter()+1)
        self.assertEqual(f.shortlist, [lead])
        self.assertEqual(copy, (shape(pl), lead.paths))

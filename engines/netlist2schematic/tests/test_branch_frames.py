"""Invariant arm grouping, axis placement and editor exit regressions."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from types import SimpleNamespace
from unittest import TestCase

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.synthesis import branch_frames as frame, entry_tracks, terminal_bank
from netlist2schematic.synthesis.delivery import verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import Frontier, sketch, static_pose


class BranchFrameTests(TestCase):
    def circuit(self, rows):
        run_flow.configure_resources()
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        with TemporaryDirectory() as temp:
            src = Path(temp) / "pair.cir"
            models = ".model n nmos\n.model p pmos\n.model np npn\n.model pp pnp"
            src.write_text("* switch\n" + models + "\n" + "\n".join(rows) +
                           "\n.end\n", encoding="utf8")
            c = Circuit.read(par, src, None, RoutingOptions(protect_supply_caps=True))
            return c, port_roles(c.par, c.comps)

    def pose(self, c, m, cells):
        slots = {c.index[name]: value for name, value in cells.items()}
        for i in m.gates:
            frame._move(c, m, slots, i, slots[i][0])
        return geometry.placement(c.par, c.comps, slots)

    def test_center_and_mirror_by_real_pin_for_both_polarities(self):
        for q, positive in ((False, False), (True, False), (False, True), (True, True)):
            with self.subTest(bipolar=q, upper=positive):
                kind = "p" if positive else "n"
                supply = "vdd" if positive else "0"
                model = ("pp" if positive else "np") if q else supply + " " + kind
                prefix = "Q" if q else "M"
                parts = ["z lo ctrlA middle", "w hi ctrlB middle", "t middle ref " + supply]
                c, m = self.circuit([prefix + part + " " + model for part in parts])
                self.assertIsNotNone(m)
                pl = self.pose(c, m, {prefix+"z": (180, 180, 1),
                                      prefix+"w": (336, 180, 1),
                                      prefix+"t": (210, 180+(-128 if positive else 128), 0)})
                original = shape(pl)
                f, = frame.feeds(m, pl)
                a, b, _, _ = f
                trial = next(p for _, _, p in frame.choices(c, m, pl, perf_counter()+1)
                             if frame.offset(m, p, f) == 0 and not p.orient[a])
                self.assertTrue(trial.orient[b])
                for i in (a, b):
                    self.assertEqual(frame.axis(m, trial, i), frame.axis(m, pl, i))
                self.assertFalse(frame.preserves_axes(m, trial, pl))
                self.assertEqual(shape(pl), original)

    def test_common_rail_shared_feed_and_feed_loop_do_not_own_a_midpoint(self):
        for extra in (["Md mid bias 0 0 n", "Me mid bias2 0 0 n"],
                      ["Md mid bias 0 0 n", "Rtap mid z 1k"]):
            c, m = self.circuit(["Ma a ia mid 0 n", "Mb b ib mid 0 n", *extra])
            pl = self.pose(c, m, {v: (k*112, 110, 0) for v, k in c.index.items()})
            self.assertFalse(list(frame.feeds(m, pl)))
        c, m = self.circuit(["Ma a ia 0 0 n", "Mb b ib 0 0 n", "Mc t g 0 0 n"])
        self.assertFalse(any(kind == "fork" for _, _, kind in m.peers))

    def switch(self, flip=False, extra=(), touch=False):
        rows = ["Ma a g x 0 n", "Mb b h x 0 n", "Mc a h y 0 n", "Md b g y 0 n",
                "Mw x alpha k 0 n", "Mz y beta k 0 n", "Is k 0 1m",
                "Rz vdd a 1k", "Rw vdd b 1k", *extra]
        if touch:
            rows[0] = rows[0].replace(" g ", " solo ")
        pts = {"Ma": (-192, 176, 1), "Mb": (-84, 176, 1),
               "Mc": (84, 176, 0), "Md": (192, 176, 0),
               "Mw": (-84, 300, 0), "Mz": (84, 300, 1),
               "Is": (0, 430, 0), "Rz": (-192, 38, 0), "Rw": (-84, 38, 0)}
        if extra:
            pts["Clink"] = (0, 106, 1)
        if flip:
            pts = {name.replace("Ma", "Mchanged"): (-x, y, 1-o if name.startswith("M") else o)
                   for name, (x, y, o) in pts.items()}
            rows = [row.replace("Ma ", "Mchanged ").replace(" g ", " renamed ")
                    for row in reversed(rows)]
        c, m = self.circuit(rows)
        return c, m, self.pose(c, m, {name: (x+440, y+80, o) for name, (x, y, o) in pts.items()})

    def test_nested_switch_contact_rows_keep_order_and_balance_loads(self):
        for flip in (False, True):
            c, m, pl = self.switch(flip, ["Clink a b 1p"])
            nets = deepcopy(c.nets)
            forks = list(frame.feeds(m, pl))
            self.assertEqual(len(forks), 3)
            layouts = list(frame.shared_stage(c, m, pl, forks, {}))
            self.assertTrue(layouts)
            for slots, _, _ in layouts:
                new = geometry.placement(c.par, c.comps, slots)
                for a, b, _, _ in forks:
                    self.assertLess(frame.axis(m, new, a), frame.axis(m, new, b))
                self.assertTrue(frame._ordered(m, pl, new, set(m.gates), set()))
                self.assertTrue(all(frame.offset(m, new, f) <= 2 for f in forks))
                x = [new.pos_of(c.index[key])[0] for key in ("Rz", "Rw")]
                self.assertEqual(sum(x)/2, new.pos_of(c.index["Clink"])[0])
                self.assertLess(min(x), 440)
                self.assertGreater(max(x), 440)
            self.assertEqual(nets, c.nets)

    def test_only_shared_inputs_and_outputs_constitute_a_repeated_level(self):
        c, m, pl = self.switch(touch=True)
        self.assertFalse(list(frame.shared_stage(c, m, pl, list(frame.feeds(m, pl)), {})))
        c, m, pl = self.switch()
        self.assertFalse(list(frame.access_rows(m, pl, list(frame.feeds(m, pl)))))
        self.assertFalse(list(frame.choices(c, m, pl, perf_counter()-1)))

    def test_verified_trial_preserves_original_connections(self):
        c, m, pl = self.switch()
        deadline = perf_counter()+3
        nets = deepcopy(c.nets)
        f = Frontier(c)
        proof = None
        for slots, _, _ in frame.shared_stage(c, m, pl, list(frame.feeds(m, pl)), {}):
            pose = static_pose(c, "branch_frame", geometry.placement(c.par, c.comps, slots),
                               {}, deadline)
            if pose:
                trial = sketch(c, pose, deadline, f.counts)
                if trial:
                    _, _, proof = verify(c, trial, deadline)
                    break
        self.assertTrue(proof and proof["valid"])
        self.assertEqual(c.nets, nets)

    def test_peer_bank_and_guided_pair_cannot_be_split(self):
        c, m, pl = self.switch()
        ids = {c.index[key] for key in ("Rz", "Rw")}
        proxy = SimpleNamespace(index=c.index, modules={"groups": [
            {"id": "grp", "members": ["Rz", "Rw"]}]})
        pl.passive_module_guides = {"grp": {}}
        mates = frame.companion_pairs(m)
        self.assertIn(ids, [set(pair) for pair in mates])
        for changed in (ids, {c.index["Rz"]}):
            pts = {i: (x, y - 90*int(i in changed), o)
                   for i, (x, y, o) in enumerate(shape(pl))}
            moved = geometry.placement(c.par, c.comps, pts)
            self.assertEqual(terminal_bank.rigid_guides(proxy, pl, moved, changed),
                             changed == ids)
            self.assertEqual(frame.split_pair(mates, pl, moved, changed), changed != ids)
        i = c.index["Rz"]
        pts[i] = (*pts[i][:2], 2)
        moved = geometry.placement(c.par, c.comps, pts)
        self.assertFalse(terminal_bank.rigid_guides(proxy, pl, moved, ids))

    def test_paired_sources_keep_terminal_polarity_and_group_membership(self):
        c, m = self.circuit(["Ma a x mid 0 n", "Mb b y mid 0 n", "Mt mid z 0 0 n",
                             "Vleft 0 x 0.5", "Vright y 0 0.5"])
        pl = self.pose(c, m, {"Ma": (210, 110, 1), "Mb": (330, 110, 1), "Mt": (240, 350, 0),
                              "Vleft": (90, 350, 0), "Vright": (540, 350, 1)})
        f, = frame.feeds(m, pl)
        layout = next(frame.anchored_sources(c, m, pl, f))
        trial = geometry.placement(c.par, c.comps, layout)
        self.assertEqual(trial.pin_dir(c.index["Vleft"], "-"), "north")
        self.assertEqual(trial.pin_dir(c.index["Vright"], "+"), "north")
        self.assertLess(trial.pos_of(c.index["Vleft"])[0], frame.axis(m, trial, f[0]))
        self.assertGreater(trial.pos_of(c.index["Vright"])[0], frame.axis(m, trial, f[1]))
        self.assertEqual(frame.offset(m, trial, f), 0)

    def test_facing_loads_and_ambiguous_feedback_control(self):
        c, m = self.circuit(["Ma a x mid 0 n", "Mb b y mid 0 n", "It mid 0 3m",
                             "Ra x k 1k", "Rb k y 2k"])
        pl = self.pose(c, m, {"Ma": (140, 160, 1), "Mb": (448, 160, 0), "It": (294, 282, 0),
                              "Ra": (246, 170, 3), "Rb": (342, 170, 3)})
        move = frame.paired_taps(m, pl)
        self.assertEqual(set(move), {c.index["Ra"], c.index["Rb"]})
        self.assertEqual({q[1] for q in move.values()}, {160})
        self.assertFalse(frame._face_pair(m, c.index["Ma"], c.index["Mb"]))
        self.assertNotIn(c.index["It"], move)

    def test_array_only_reorders_external_leaves_of_the_same_pair(self):
        rows = ["Ma t g s 0 n", "Mb u h s 0 n", "Mc v g r 0 n", "Md w h r 0 n",
                "Me s ctl a 0 n", "Mf r ctln a 0 n", "Ig a 0 1m"]
        for extra in ([], ["Ra t out 1k"]):
            c, m = self.circuit(rows+extra)
            pl = self.pose(c, m, {k: (x, y, 0) for k, (x, y) in {
                "Ma": (40, 120), "Mb": (152, 120), "Mc": (268, 120), "Md": (366, 120),
                "Me": (152, 242), "Mf": (268, 242), "Ig": (210, 360),
                "Ra": (40, 6)}.items() if k in c.index})
            forks = list(frame.feeds(m, pl))
            layouts = list(frame.switch_tiers(c, m, pl, forks))
            if extra:
                self.assertFalse(layouts)
                continue
            self.assertTrue(layouts)
            for row, _, _ in layouts:
                trial = geometry.placement(c.par, c.comps, row)
                self.assertTrue(all(frame.offset(m, trial, fork) <= 2 for fork in forks))
                self.assertLess(max(frame.axis(m, trial, c.index[key]) for key in ("Ma", "Mb")),
                                min(frame.axis(m, trial, c.index[key]) for key in ("Mc", "Md")))
                self.assertEqual(trial.pin_dir(c.index["Ma"], "G"), "west")

    def test_drawing_uses_openings_for_actual_single_endpoint_ports_only(self):
        c, m, pl = self.switch()
        i = c.index["Mw"]
        x, y = pl.pin_world(i, "G")
        lines = [("other", [((x-56, y-20), (x-56, y+20))])]
        self.assertEqual(entry_tracks.occupied_ports(c, pl, lines, {"alpha", "g"}), {"alpha"})
        self.assertFalse(entry_tracks.occupied_ports(c, pl, lines, {"g"}))

    def test_only_a_control_tightly_bundled_with_both_outputs_needs_another_lane(self):
        def paths(y=170, x=110):
            return [("a", [((108, 182), (312, 182))]),
                    ("b", [((x+204, 194), (x, 194))]),
                    (gate, [((102, y), (284, y))])]
        for flip, gate in ((False, "g"), (True, "renamed")):
            c, m, pl = self.switch(flip)
            self.assertEqual(frame.crowded_controls(m, pl, paths(), c.options), {gate})
            self.assertFalse(frame.crowded_controls(m, pl, paths(314), c.options))
            self.assertFalse(frame.crowded_controls(m, pl, paths(x=282), c.options))
            self.assertFalse(frame.crowded_controls(m, pl, paths()[1:], c.options))
            c, m, pl = self.switch(flip, touch=True)
            self.assertFalse(frame.crowded_controls(m, pl, paths(), c.options))

    def test_preferred_two_arm_pitch_leaves_an_exact_midpoint_for_every_feed(self):
        for flip in (False, True):
            c, m, pl = self.switch(flip)
            forks = list(frame.feeds(m, pl))
            self.assertEqual(len(forks), 3)
            slots, _, _ = next(frame.shared_stage(c, m, pl, forks, {}))
            trial = geometry.placement(c.par, c.comps, slots)
            for fork in forks:
                self.assertEqual(frame.offset(m, trial, fork), 0)

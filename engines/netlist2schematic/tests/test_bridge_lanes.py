"""Series bridges follow real pin exits without changing the host columns."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition import geometry
from netlist2schematic.plugins.composition.search import shape
from netlist2schematic.plugins.composition.topology import port_roles
from netlist2schematic.routing.routing_rules import RoutingOptions
from netlist2schematic.synthesis import bridge_lanes as lanes, terminal_bank
from netlist2schematic.synthesis.delivery import verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import Frontier, static_pose


class BridgeLaneTests(TestCase):
    def circuit(self, lines):
        run_flow.configure_resources()
        par = run_flow.load_local('place_and_route', 'place-and-route.py')
        with TemporaryDirectory() as temp:
            f = Path(temp) / "bridge.cir"
            f.write_text("* test\n.model n nmos\n" + "\n".join(lines) + "\n.end\n",
                         encoding="utf8")
            return Circuit.read(par, f, None, RoutingOptions(protect_supply_caps=True))

    def setup_chain(self, mirror=False):
        items = ["Ma a x 0 0 n", "Mb b y 0 0 n", "Ra x tap 10k", "Ca tap y 2p"]
        if mirror:
            items = [l.replace('tap', 'data95').replace('Ma ', 'Mu ')
                     .replace(' x ', ' port ') for l in reversed(items)]
        c = self.circuit(items)
        s = -1 if mirror else 1
        p = {"Mu" if mirror else "Ma": (-188, 0, int(not mirror)),
             "Mb": (188, 0, int(mirror)), "Ra": (-82, -224, 0), "Ca": (82, -224, 2)}
        slots = {c.index[k]: (410+s*x, y+74, face) for k, (x, y, face) in p.items()}
        return c, geometry.placement(c.par, c.comps, slots)

    def test_mirror_renaming_reorder_and_series_order(self):
        for flip in (True, False):
            c, pl = self.setup_chain(flip)
            m = c.incidence
            original = shape(pl)
            nets = deepcopy(c.nets)
            run, = lanes.bridges(m)
            self.assertEqual({m.names[i] for i, _, _ in run}, {"Ra", "Ca"})
            self.assertEqual(run[0][2], run[1][1])
            _, gain, alt = min(lanes.choices(c, m, pl, perf_counter()+2), key=lambda t: t[0])
            self.assertGreater(gain, 100)
            order = [c.index[n] for n in ("Mu" if flip else "Ma", "Ra", "Ca", "Mb")]
            xs, ys = zip(*(alt.pos_of(i) for i in order))
            self.assertEqual(sorted(xs, reverse=flip), list(xs))
            self.assertEqual(len(set(ys)), 1)
            self.assertTrue(all(shape(alt)[i] == original[i] for i in m.gates))
            self.assertEqual(original, shape(pl))
            self.assertEqual(nets, c.nets)

    def test_rails_shared_junctions_and_parallel_banks_are_boundaries(self):
        for parts, longest in [
            (["Ra x t 2k", "Ca t y 1p", "Rb t 0 5k"], 1),
            (["Ra x 0 2k", "Ca 0 y 1p"], 0),
            (["Ra x y 2k", "Ca x y 1p"], 0),
            (["Ra x t 2k", "Ca t s 1p", "Rb s x 1k"], 0),
            (["Ra x t 2k", "Ca t s 1p"], 0)
        ]:
            c = self.circuit(["Ma a x 0 0 n", "Mb b y 0 0 n", *parts])
            m = port_roles(c.par, c.comps)
            self.assertEqual(max(map(len, lanes.bridges(m)), default=0), longest)

    def test_intersecting_track_is_released_even_for_unrelated_device(self):
        c, pl = self.setup_chain()
        m = c.incidence
        deadline = perf_counter()+2
        _, _, trial = min(lanes.choices(c, m, pl, deadline), key=lambda t: t[0])
        pose = static_pose(c, "probe", trial, {}, deadline)
        f = Frontier(c)
        original = static_pose(c, "before", pl, {}, deadline)
        f.offer(original, deadline)
        lead = f.shortlist[0]
        other = set(lanes.retained(lead, pose))
        self.assertEqual(other, {"a", "b"})
        x, y = trial.pos_of(c.index["Ca"])
        lead.paths = [(n, [((x-112, y), (x+112, y))] if n == "a" else lines)
                      for n, lines in lead.paths]
        self.assertEqual(set(lanes.retained(lead, pose)), {"b"})

    def test_full_verification_and_unchanged_incumbent(self):
        for flip in (True, False):
            c, pl = self.setup_chain(flip)
            initial = shape(pl)
            end = perf_counter()+3
            f = Frontier(c)
            f.offer(static_pose(c, "before", pl, {}, end), end)
            original = f.shortlist[0]
            wires = deepcopy(original.paths)
            terminal_bank.propose(f, end)
            after = f.shortlist[0]
            self.assertEqual(after.pose.family, "bridge_lane")
            self.assertTrue(verify(c, after, end)[2]["valid"])
            self.assertLess(after.metrics["wirelength"], original.metrics["wirelength"])
            self.assertEqual(f.shortlist[1], original)
            self.assertEqual(original.paths, wires)
            self.assertEqual(initial, shape(pl))

    def test_blocked_run_moves_as_one_and_can_fall_back(self):
        c, pl = self.setup_chain()
        m = c.incidence
        run, = lanes.bridges(m)
        both = next(lanes.lanes(c.par, m, run, *[a[0] for a in lanes.contacts(m, pl, run)]))
        i, j = both
        x, y, _ = both[i]
        occupied = {c.index["Mb"]: (x-30, y-24, x+30, y+24)}
        moves = list(lanes.openings(c.par, m, occupied, both, c.options.halo))
        self.assertTrue(moves)
        for each in moves:
            self.assertNotEqual(each[i], both[i])
            self.assertEqual(tuple(each[i][a]-each[j][a] for a in range(2)),
                             tuple(both[i][a]-both[j][a] for a in range(2)))
        occupied[c.index["Mb"]] = (x-300, y-300, x+300, y+300)
        self.assertFalse(list(lanes.openings(c.par, m, occupied, both, c.options.halo)))

    def test_compound_guide_is_protected_even_with_a_second_singleton(self):
        c, pl = self.setup_chain()
        from types import SimpleNamespace
        for malformed in (["flag"], {"unknown": {}}):
            pl.passive_module_guides = malformed
            self.assertIsNone(terminal_bank.guide_locks(c, pl))
        pl.passive_module_guides = {"group": {}, "other": {}}
        proxy = SimpleNamespace(index=c.index, modules={"groups": [
            {"id": "group", "members": ["Ra", "Ca"]},
            {"id": "other", "members": ["Ma"]}]})
        locked = terminal_bank.guide_locks(proxy, pl)
        self.assertEqual(locked, {c.index["Ra"], c.index["Ca"]})

    def test_outer_terminal_on_parallel_bank_has_room_for_native_lead(self):
        for flip in (True, False):
            c = self.circuit(["Ma a x 0 0 n", "Ra x ext 2k", "Ca ext x 1p", "Rf ext VDD 1k"])
            m = c.incidence
            slots = {c.index[k]: (x, y, angle) for k, x, y, angle in (
                ("Ma", 0, 0, int(flip)), ("Ra", 60, 120, 1), ("Ca", 0, 120, 0),
                ("Rf", 320, 0, 2))}
            pl = geometry.placement(c.par, c.comps, slots)
            spec = next(row for row in terminal_bank.leaves(m, pl) if row[2] is None)
            pulls = [trial for trial in terminal_bank.fan_sites(
                c.par, m, pl, *spec, external={"ext"}) if c.index["Rf"] in trial]
            self.assertTrue(pulls)
            for trial in pulls:
                pose = geometry.placement(c.par, c.comps, {**slots, **trial})
                contact = pose.pin_world(c.index["Ca"], "1")
                x = pose.pos_of(c.index["Rf"])[0]
                self.assertGreaterEqual((x-contact[0]) * (1 if flip else -1), 76)

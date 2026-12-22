"""Physical terminal banks must keep their signal identity and host."""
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
from netlist2schematic.synthesis import terminal_bank as dock
from netlist2schematic.synthesis.delivery import verify
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import Frontier


class BankTests(TestCase):
    def setup_bank(self, *, flip=False, other=False, extra=False):
        run_flow.configure_resources()
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        rows = ["Ma d g 0 0 n", "Ca g u 1p", "Ra u g 1k"]
        if other:
            rows.extend(["Cb g v 1p", "Rb v g 1k"])
        if extra:
            rows.append("Mb y u 0 0 n")
        if flip:
            rows = [s.replace(" g ", " gate99 ").replace(" u ", " tap ")
                    for s in rows[::-1]]
        with TemporaryDirectory() as t:
            source = Path(t) / 'bank.cir'
            source.write_text("* synthetic\n.model n nmos\n" + "\n".join(rows) +
                              "\n.end\n", encoding="utf8")
            c = Circuit.read(par, source, None, RoutingOptions(protect_supply_caps=True))
        slots = {c.index[key]: (320 + (1 if flip else -1) * x, 160+y, face)
                 for key, (x, y, face) in {
                     'Ma': (0, 0, int(flip)), 'Ra': (170, 120, 0),
                     'Ca': (96, 8, 0), 'Rb': (170, -120, 2), 'Cb': (190, 0, 1),
                     'Mb': (360, 0, 0)}.items() if key in c.index}
        return c, geometry.placement(par, c.comps, slots)

    def test_fan_uses_one_gate_axis_and_keeps_distinct_far_nodes(self):
        for flip in (True, False):
            c, pl = self.setup_bank(flip=flip, other=True)
            nets = deepcopy(c.nets)
            m = c.incidence
            leaves = list(dock.leaves(m, pl))
            self.assertEqual(len(leaves), 1)
            n, group, rail, hosts = leaves[0]
            self.assertEqual(len(group), 4)
            banks = list(dock.fan_sites(c.par, m, pl, n, group, rail, hosts))
            self.assertTrue(banks)
            change = banks[0]
            self.assertNotIn(c.index["Ma"], change)
            self.assertEqual(len({p[0] for p in change.values()}), 1)
            self.assertTrue(all((x > 320) == flip for x, _, _ in change.values()))
            layout = geometry.placement(c.par, c.comps, {**dict(enumerate(shape(pl))), **change})
            for i in group:
                self.assertEqual(layout.pin_dir(i, dock.pin(m, i, n)),
                                 "west" if flip else "east")
            far = [next(v for v in m.nodes[i].values() if v != n) for i in group]
            self.assertEqual(sorted(Counter(far).values()), [2, 2])
            self.assertEqual(nets, c.nets)

    def test_rejects_a_second_active_host(self):
        c, pl = self.setup_bank(extra=True)
        self.assertEqual(list(dock.leaves(c.incidence, pl)), [])

    def test_check_actual_pin_connectivity_of_reoriented_branch(self):
        c, pl = self.setup_bank()
        original = shape(pl)
        cpy = deepcopy(c.nets)
        deadline = perf_counter()+2
        accepted = False
        for _, _, alt in dock.options(c, c.incidence, pl, deadline):
            pose = dock.static_pose(c, 'terminal_bank', alt, {}, deadline)
            if not pose:
                continue
            draft = dock.sketch(c, pose, deadline, Counter())
            if draft:
                self.assertTrue(verify(c, draft, deadline)[2]['valid'])
                accepted = True
                break
        self.assertTrue(accepted)
        self.assertEqual(original, shape(pl))
        self.assertEqual(cpy, c.nets)

    def test_locked_or_expired_proposal_cannot_mutate_the_frontier(self):
        c, pl = self.setup_bank()
        end = perf_counter()+2
        front = Frontier(c)
        pose = dock.static_pose(c, 'test', pl, {}, end)
        front.offer(pose, end)
        self.assertTrue(front.shortlist)
        lead = front.shortlist[0]
        original = shape(pl)
        dock.propose(front, 0)
        with patch.object(dock, 'choose') as trial:
            c.comps[0]['fixed'] = True
            dock.propose(front, end)
            c.comps[0]['fixed'] = False
            pl.passive_module_guides = [True]
            dock.propose(front, end)
            trial.assert_not_called()
        self.assertEqual(front.shortlist, [lead])
        self.assertEqual(original, shape(pl))

    def test_grounded_load_stays_on_its_real_header(self):
        run_flow.configure_resources()
        par = run_flow.load_local("place_and_route", "place-and-route.py")
        with TemporaryDirectory() as t:
            f = Path(t) / 'rail.cir'
            f.write_text("* synthetic\n.model n nmos\nMa a g 0 0 n\n"
                         "Ca a 0 1p\nRa a 0 2k\n.end\n", encoding="utf8")
            c = Circuit.read(par, f, None, RoutingOptions(protect_supply_caps=True))
        i, j, k = (c.index[name] for name in ("Ma", "Ra", "Ca"))
        for dx in (-160, 144):
            slots = {i: (0, dx, 0), j: (250, dx, 0), k: (400, dx-80, 0)}
            pl = geometry.placement(par, c.comps, slots)
            base = dock.rail_contacts(c.incidence, pl, (j, k))
            self.assertIn((j, i, "south"), base)
            raised = geometry.placement(par, c.comps, {**slots, j: (250, dx-70, 0)})
            self.assertFalse(base <= dock.rail_contacts(c.incidence, raised, (j, k)))
            trials = list(dock.options(c, c.incidence, pl, perf_counter()+1))
            self.assertTrue(trials)
            for _, _, p in trials:
                self.assertTrue(base <= dock.rail_contacts(c.incidence, p, (j, k)))

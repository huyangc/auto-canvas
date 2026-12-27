from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest import TestCase
from unittest.mock import Mock, patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.geometry import placement
from netlist2schematic.routing import routing_rules as rules
from netlist2schematic.routing.sa_routing import validate_final_routes
from netlist2schematic.synthesis import bridge_spans as spans, delivery
from netlist2schematic.synthesis.plan import Circuit
from netlist2schematic.synthesis.search import FAILURES


def example(mirror=False, grounded=False):
    run_flow.configure_resources()
    par = run_flow.load_local("place_and_route", "place-and-route.py")
    branch = ["Ma vdd in 0 0 n", "Ra in mid 1k"]
    if grounded:
        branch += ["Cx mid 0 10p"]
    else:
        branch += ["Mb vdd fb 0 0 n", "Cx fb mid 10p"]
    mid = "joint" if mirror else "mid"
    if mirror:
        branch = [line.replace(" mid ", " joint ") for line in reversed(branch)]
    with TemporaryDirectory() as tmp:
        source = Path(tmp)/"bridge.cir"
        source.write_text("\n".join(["* test", ".model n nmos", *branch, ".end", ""]))
        c = Circuit.read(par, source, None, rules.RoutingOptions(protect_supply_caps=True))

    def point(x, y):
        return (400-x, y-150) if mirror else (x, y)

    x = 140
    parts = {"Ma": (*point(x, 100), int(mirror)),
             "Ra": (*point(10, 100), 3 if mirror else 1)}
    wires = {"in": [(30, 100), (120, 100)]}
    if not grounded:
        parts["Mb"] = (*point(x, 320), int(mirror))
        parts["Cx"] = (*point(10, 320), 3 if mirror else 1)
        wires["fb"] = [(30, 320), (120, 320)]
        wires[mid] = [(-10, 100), (-40, 100), (-40, 320), (-10, 320)]
    else:
        parts["Cx"] = (*point(-110, 240), 0)
        wires[mid] = [(-10, 100), (-110, 100), (-110, 220)]
    pl = placement(par, c.comps, {c.index[t]: pt for t, pt in parts.items()})
    routes = [(n, [(point(*a), point(*b)) for a, b in zip(seq, seq[1:])])
              for n, seq in wires.items()]
    return c, pl, validate_final_routes(par, c.nets, pl, c.index, routes, c.options)


class BridgeSpans(TestCase):
    def test_transverse_requires_two_free_taps_and_an_open_interval(self):
        left = spans.Port((0, 10), (), (((0, 0), (0, 200)),), None)
        right = spans.Port((210, 282), (), (((210, 80), (210, 300)),), None)
        paths = list(spans._transverse(left, right, [(100, 114)], None))
        self.assertIn(((0, 114), (210, 114)), paths)
        self.assertTrue(all(96 <= a[1] == b[1] <= 184 for a, b in paths))
        blocked = spans.Port((0, 200), (), left.fixed, (0, 1))
        self.assertFalse(list(spans._transverse(blocked, right, [], None)))

    def test_mirror_reorder_and_revalidate(self):
        for mirror in (False, True):
            for grounded in (False, True):
                with self.subTest(mirror=mirror, grounded=grounded):
                    c, pl, old = example(mirror, grounded)
                    before = deepcopy(old)
                    changes = list(spans.refine(c, pl, old, perf_counter()+1))
                    self.assertTrue(changes)
                    alt, new, move = changes[-1]
                    self.assertEqual(set(move["parts"]), {"Ra", "Cx"})
                    self.assertEqual(old, before)
                    self.assertEqual(alt.pos_of(c.index["Ra"])[0], alt.pos_of(c.index["Cx"])[0])
                    for t, i in c.index.items():
                        if t.startswith("M"):
                            self.assertEqual(alt.pos_of(i), pl.pos_of(i))
                            self.assertEqual(alt.orient[i], pl.orient[i])
                    self.assertLess(new[1]["wirelength"], old[1]["wirelength"])
                    self.assertEqual(new[1]["crossings"], 0)
                    self.assertEqual(set(dict(new[0])), set(dict(old[0])))
                    validate_final_routes(c.par, c.nets, alt, c.index, new[0], c.options)

    def test_tap_and_pinned_other_legs(self):
        segs = [((0, 0), (0, 200)), ((0, 100), (100, 100))]
        points = [(0, 0), (0, 200), (100, 100)]
        scene = Mock(pins={"x": [Mock(point=p, component=i) for i, p in enumerate(points)]})
        port = spans._port(scene, {"x": rules.canonical_topology(segs, points)}, "x", 2)
        self.assertEqual(port.contact, (0, 100))
        self.assertEqual(rules.merge_runs(port.fixed), segs[:1])
        self.assertIn((0, 60), list(spans._sites(port, (180, 60))))

    def test_fixed_conflict_deadline_and_publication_rollback(self):
        c, pl, wires = example()
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), wires)
        before = deepcopy(wires)
        with self.assertRaises(FAILURES):
            list(spans.refine(c, pl, wires, perf_counter()-1))
        with patch.object(spans, "_clear_markers", return_value=False):
            self.assertFalse(list(spans.refine(c, pl, wires, perf_counter()+1)))
        budget = Mock()
        budget.remaining.return_value = 1
        bad = Mock(spec=[], return_value={"status": "valid", "assignment": {"far": 1}})
        self.assertIsNone(delivery._space_passives(c, row, bad, budget, 0, {}, span=True))
        self.assertTrue(bad.called)
        self.assertNotIn("bridge_spans", row[5])
        self.assertEqual(before, wires)
        c.comps[0]["fixed"] = True
        self.assertFalse(list(spans.refine(c, pl, wires, perf_counter()+1)))

    def test_neither_swap_nor_split_a_real_rail(self):
        pins = [[name, "S"] for name in ("a", "b", "c", "d")]
        old = {"shared": [pins[:2], pins[2:]]}
        self.assertTrue(delivery._retains_rails(old, {"shared": [pins[::-1]]}))
        self.assertFalse(delivery._retains_rails(old, {"shared": [pins[::2], pins[1::2]]}))
        self.assertFalse(delivery._retains_rails(old, {"shared": [pins[2:]]}))

    def test_rejects_breaking_the_shared_feeder_after_a_valid_move(self):
        c, pl, wires = example()
        row = delivery.package(c, (pl, c.comps, c.nets, c.index, {}), wires)
        check = Mock()
        check.with_supplies.side_effect = [
            {"status": "valid", "shared": []},
            {"status": "valid", "shared": [[["Ma", "S"], ["Mb", "S"]]]}]
        budget = Mock()
        budget.remaining.return_value = 2
        report = {}
        self.assertIsNone(delivery._space_passives(c, row, check, budget, 0, report, span=True))
        self.assertEqual(report["span_stop"], "shared_supply")
        self.assertNotIn("bridge_spans", row[5])
        self.assertEqual(check.with_supplies.call_count, 2)

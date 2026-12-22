"""Geometry and counterexamples, no user circuit or network access required."""

from types import SimpleNamespace
from collections import defaultdict
from unittest import TestCase
from n2s_rsi import conventions as m, scoring, reference


def circuit(parts, external=()):
    types = {d: v[0] for d, v in parts.items()}
    net = {(d, p): n for d, (_, nodes) in parts.items() for p, n in nodes.items()}
    pins = defaultdict(list)
    ports = defaultdict(list)
    for p, n in net.items():
        pins[n].append(p)
        ports[p[0]].append(p)
    return SimpleNamespace(
        types=types,
        net=net,
        rails={"vdd", "gnd"},
        external=set(external),
        pins=pins,
        ports=ports,
        active=[d for d, t in types.items() if t in ("nmos", "npn")],
        terminals=lambda d: tuple((d, p) for p in ("DGS" if types[d] == "nmos" else "CBE")),
    )


def env():
    c = circuit(
        {"x": ("nmos", dict(G="a", D="vdd", S="gnd")), "y": ("npn", dict(B="a", C="vdd", E="gnd"))}
    )
    return SimpleNamespace(
        circuit=c,
        proof={},
        supplies=(("vdd", (40, -45, 60, -20)), ("gnd", (40, 110, 60, 125))),
        at={
            ("x", "D"): (0, 10),
            ("x", "S"): (0, 90),
            ("x", "G"): (0, 35),
            ("y", "C"): (100, 10),
            ("y", "E"): (100, 90),
            ("y", "B"): (100, 35),
        },
        power_wires=[
            ((0, 0), (100, 0)),
            ((0, 10), (0, 0)),
            ((100, 10), (100, 0)),
            ((0, 100), (100, 100)),
            ((0, 90), (0, 100)),
            ((100, 90), (100, 100)),
        ],
        wires={"a": [((0, 35), (0, -10)), ((0, -10), (100, -10)), ((100, -10), (100, 35))]},
    )


class Conventions(TestCase):
    def test_exact_clipping_on_both_sides(self):
        v = env()
        m1 = m.supply_overrun(v)
        self.assertEqual([q["origin"] for q in m1["bounds"].values()], ["rail", "rail"])
        self.assertEqual(m1["extra"], 120)
        self.assertEqual(m1["length"], 190)
        self.assertEqual(m1["peak_h"], 0.25)
        v.wires["a"].extend([((37, -10), (0, -10)), ((100, -10), (37, -10))])
        self.assertEqual(m1, m.supply_overrun(v))
        v.wires["a"] = [((0, 35), (0, 110)), ((0, 110), (100, 110)), ((100, 110), (100, 35))]
        self.assertEqual(m.supply_overrun(v)["affected_nets"]["a"]["bottom"], 120)
        v.wires["a"] = [((0, 35), (100, 35))]
        self.assertEqual(m.supply_overrun(v)["extra"], 0)

    def test_one_sided_and_external_terminal(self):
        v = env()
        v.power_wires = []
        v.supplies = (("vdd", (0, -10, 30, 0)),)
        v.proof["ports"] = {"a": [(0, -10)]}
        r = m.supply_overrun(v)
        self.assertEqual(r["raw"], 120)
        self.assertEqual(r["extra"], 0)
        self.assertEqual(list(r["bounds"]), ["top"])
        v.supplies = ()
        self.assertIsNone(m.supply_overrun(v))
        v.proof["diagonal"] = 1
        self.assertIsNone(m.supply_overrun(v))

    def test_private_input_and_mirror(self):
        c = circuit({"q": ("npn", dict(B="abc", C="xyz", E="gnd"))}, ["abc", "xyz"])
        v = SimpleNamespace(circuit=c, at={("q", "B"): (4, 50), ("q", "C"): (84, 0)})
        f = m.direction(v)
        self.assertEqual(f["dx_h"], 2)
        self.assertEqual(set(f["inputs"]), {"abc"})
        v.at = {p: (200 - x, y + 70) for p, (x, y) in v.at.items()}
        self.assertEqual(m.direction(v)["dx_h"], -2)
        self.assertEqual(set(m.direction(v)["outputs"]), {"xyz"})
        c.external.add("bias")
        self.assertIsNone(m.direction(v))

    def test_feedback_is_not_input_and_power_not_signal(self):
        c = circuit(
            {
                "u": ("opamp", {"IN+": "gnd", "IN-": "a", "OUT": "b"}),
                "f": ("resistor", {"1": "a", "2": "b"}),
                "p": ("resistor", {"1": "a", "2": "t"}),
            },
            ["t", "b"],
        )
        _, inputs, targets = m.endpoints(c)
        self.assertEqual([c.net[p] for p in inputs], ["t"])
        self.assertEqual([c.net[p] for p in targets], ["b"])
        c.external.add("clock")
        self.assertIsNone(m.endpoints(c))

    def test_versioned_ceilings_keep_support_fixed(self):
        from n2s_rsi.model import rule

        base = rule("r33")
        patch = dict(base="r33", version="ports-observation-001", trace_max=8)
        study = rule(patch)
        self.assertEqual(study["conventions"], dict(base["conventions"], trace_max=8))
        self.assertNotEqual(study["id"], base["id"])
        self.assertEqual(rule("r33"), base)
        for change in [
            dict(organization_max=7),
            dict(trace_max=True),
            dict(trace_max=16),
            dict(trace_max=-1),
            dict(trace_max=200),
            dict(version="R3.1"),
            dict(support={}),
        ]:
            self.assertRaises(ValueError, rule, dict(patch, **change))

    def test_supported_convention_only(self):
        cfg = scoring.proposal()
        rec = m.facts(env())
        self.assertGreater(scoring.penalties(rec, cfg)["trace"], 0)
        rec["direction"] = dict(kind="pair_two", dx_h=-5)
        self.assertIsNone(scoring.penalties(rec, cfg)["organization"])
        self.assertFalse(
            scoring.eligible(dict(conventions=rec), dict(conventions=rec), "organization", cfg)
        )
        rec["direction"] = dict(kind="pair_one", dx_h=-5)
        self.assertGreater(scoring.penalties(rec, cfg)["organization"], 0)
        rec["direction"]["dx_h"] = 1.5
        self.assertEqual(scoring.penalties(rec, cfg)["organization"], 0)
        self.assertEqual(reference.lower(53, 53), 0.932416)

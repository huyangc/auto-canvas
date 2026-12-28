"""The evaluation program can innovate without touching the solver or promotion logic."""

from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from n2s_judge.measure import HEIGHT as H
from n2s_rsi import assessment, judge_lab, layout_profile, model, rubric, scoring, signals
from n2s_rsi.tests.test_conventions import circuit


SOURCE = layout_profile.SOURCE


class Language(unittest.TestCase):
    def test_self_contained_round_trip_and_new_dimensions(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "policy.py"
            old = model.judge_ref("r31")
            state = SimpleNamespace(current=dict(judge=old), study=Path(folder) / "other")
            result = judge_lab.template(state, path)
            self.assertEqual(result["basis"], "R3.1")
            self.assertEqual(judge_lab.load(path), rubric.spec(SOURCE))
            with self.assertRaises(FileExistsError):
                judge_lab.template(state, path)
            text = path.read_text(encoding="utf-8").replace("4.0-relational", "4.1-port")
            text = text.replace('@layout(8, "organization")', '@layout(6, "organization")')
            text += '\n@layout(2, "order")\ndef new_measure():\n    return clip(60 + dx_h * 12) if dx_h < 2 else 84\n'
            path.write_text(text, encoding="utf-8")
            proposal = model.judge_ref(judge_lab.load(path))
            self.assertNotEqual(old["id"], proposal["id"])
            state.current["judge"] = proposal
            save = path.with_name("next.py")
            judge_lab.template(state, save)
            self.assertEqual(model.judge_ref(judge_lab.load(save)), proposal)
            self.assertIn("new_measure", model.rule(proposal["spec"])["source"])
            self.assertEqual(old, model.judge_ref("r31"))
            state.current["judge"] = old
            state.runs = {"R0001": dict(phase="reading", axis="judge", candidate=proposal)}
            fork = save.with_name("fork.py")
            with self.assertRaises(ValueError):
                judge_lab.template(state, fork, from_round="R0001")
            state.runs["R0001"]["phase"] = "closed"
            self.assertEqual(judge_lab.template(state, fork, from_round="R0001")["basis"], "R3.1")
            self.assertEqual(model.judge_ref(judge_lab.load(fork)), proposal)

    def test_syntax_is_canonical_and_relabeling_is_not_a_change(self):
        spec = rubric.spec(SOURCE)
        self.assertEqual(rubric.spec(SOURCE.replace(" * ", "*") + "# note\n"), spec)
        renamed = dict(spec, version="R4.3")
        self.assertTrue(model.same_policy(model.rule(spec), model.rule(renamed)))
        for change in (dict(hidden_label=5), dict(version="R3.1"), dict(source=spec["source"]+"\n")):
            with self.assertRaises(ValueError):
                model.rule({**spec, **change})

    def test_forbidden_syntax_never_executes(self):
        examples = (
            'open("local-file")', 'block.__class__', 'getattr(flow,"x")', 'x[0]', 'tags',
            'current', 'winner', 'image', 'topology', 'family', 'confidence', 'net_name',
            'trace', 'label', '42', 'True', 'float("nan")', '1e999', 'exec(flow)',
            'flow**99999', '(lambda: flow)()', '[v for v in flow]', 'flow % 3', 'sum(flow)',
            'max(0,flow)', 'clip(x=flow)', 'mean()', 'flow == 10', '__import__("os")',
        )
        for expression in examples:
            with self.subTest(expression=expression), self.assertRaises(ValueError):
                rubric.spec(SOURCE.replace("return flow", "return " + expression))
        for item in (
            "import os\n" + SOURCE, SOURCE + "\nimport os", SOURCE + "\nprint(0)",
            SOURCE.replace("tracking()", "tracking(value=load)"),
            SOURCE.replace("return flow", "flow = 30\n    return flow"),
            SOURCE.replace("return flow", "unused = 30\n    return flow"),
            SOURCE.replace("return flow", "return " + "-" * 40 + "flow"),
            SOURCE.replace("return flow", "while 1:\n        return flow"),
            SOURCE.replace("return flow", "return flow + 1e50"),
            SOURCE.replace("input_to_output", "annotation"),
            SOURCE.replace("10,", "11,", 1),
            SOURCE.replace('layout(8, "organization")', 'layout(8, "trace")'),
            SOURCE + "#" * 20000,
        ):
            with self.subTest(test=item[-28:]), self.assertRaises(ValueError):
                rubric.spec(item)

    def test_bad_math_cannot_become_an_advantage(self):
        src = SOURCE.replace("return flow", "return 1 / dx_h")
        dims = rubric.program(rubric.spec(src)["source"])
        for value in (0, 1e-4, -1):
            out = assessment._measure(dims, dict(dx_h=value, block=87, label=70, trace=50))
            self.assertIn("input_to_output", out["invalid"])
            self.assertIsNone(out["index"])
        self.assertFalse(assessment._measure(dims, dict(dx_h=0.1))["invalid"])
        with self.assertRaises(ValueError):
            judge_lab.controls(model.rule(rubric.spec(SOURCE.replace("return flow", "return 1 / (dx_h - 1)"))))

    def test_control_checks_fail_an_inverted_criterion(self):
        cfg = model.rule(rubric.spec(SOURCE))
        self.assertEqual(set(judge_lab.controls(cfg)), set(judge_lab.CONTROLS))
        bad = rubric.spec(SOURCE.replace("return flow", "return 100 - flow"))
        with self.assertRaisesRegex(ValueError, "input_on_right"):
            judge_lab.controls(model.rule(bad))


class Evidence(unittest.TestCase):
    def setUp(self):
        self.cfg = model.rule(rubric.spec(SOURCE))
        self.program = rubric.program(self.cfg["source"])

    def test_missing_signals_cannot_give_wires_the_layout_budget(self):
        base = dict(block=80, trace=40, label=90)
        item = assessment._measure(self.program, base)
        self.assertEqual(item["effective"], dict(integrity=60, tracking=30, annotation=10))
        self.assertEqual(item["index"], 69)
        self.assertEqual(item["coverage"], 30)
        for group, channel in (("layout", "block"), ("routing", "trace"), ("presentation", "label")):
            d = assessment._measure(self.program, dict(base, **{channel: None}))
            self.assertEqual(d["missing_groups"], [group])
            self.assertIsNone(d["index"])

    def test_high_confidence_input_output_only_and_no_credit_for_stretch(self):
        parent = dict(axes={k: None for k in model.METRICS})
        ref = self.cfg["direction"]
        self.assertIn("pair_one", ref["support"])
        self.assertNotIn("pair_two", ref["support"])

        def read(dx, kind="pair_one"):
            row = dict(kind=kind, dx_h=dx, inputs=[0, 1], outputs=[2])
            item = dict(scope=dict(connections=0), conventions=dict(schema=ref["schema"], direction=row))
            return signals.measure(item, parent, ref)[0].get("flow")

        self.assertEqual(read(1), read(8))
        self.assertEqual(read(1), 100)
        self.assertGreater(read(0), read(-1))
        self.assertEqual(read(-1), read(-8))
        self.assertIsNone(read(1, "pair_two"))
        self.assertIsNone(read(10, "unknown"))

    def test_shared_opportunities_swap_symmetry_and_identity(self):
        def side(**values):
            evidence = dict(trace=75, block=74, label=98, **values)
            return dict(policy=self.cfg["id"], evidence=evidence, domains=dict.fromkeys(evidence, 1),
                        risks=[], frozen_card={})

        with patch.object(assessment.revision, "compare", return_value={
                "direction": "tie", "stage": "full", "audited": True}):
            a, b = side(flow=80, hub_offset=0), side(flow=13, hub_offset=0.7)
            compare = lambda x, y: assessment.compare(x, y, self.cfg)
            self.assertEqual(compare(a, a)["decision"], "tie")
            self.assertEqual(compare(a, b)["decision"], "A")
            self.assertEqual(compare(a, b)["delta"], -compare(b, a)["delta"])
            self.assertAlmostEqual(sum(compare(a, b)["budget"].values()), 100)
            self.assertEqual(compare(a, side())["decision"], "tie")
            b["domains"].update(flow=2, hub_offset=2)
            self.assertEqual(compare(a, b)["decision"], "tie")
            self.assertFalse("input_to_output" in compare(a, b)["budget"])
            b["risks"] = ["bad_geometry"]
            self.assertEqual(compare(a, b)["decision"], "unknown")
            self.assertIsNone(compare(a, b)["delta"])

    def test_different_terminal_evidence_cannot_be_overridden(self):
        v = dict(policy=self.cfg["id"], evidence=dict(block=20, trace=25, label=30), risks=[],
                 frozen_card={}, domains={k: 1 for k in ("trace", "label", "block")})
        w = deepcopy(v)
        w["evidence"]["block"] = 98
        with patch.object(assessment.revision, "compare", return_value={
                "direction": None, "reasons": ["mismatch"], "stage": "full", "audited": False}):
            self.assertIsNone(scoring.paired(v, w, self.cfg, policy=model.source_policy())["delta"])


def sketch(parts, coordinates=None):
    c = circuit(parts)
    c.flow = {d: c.terminals(d)[::2] for d in c.active}
    coords = coordinates or {}
    at = {p: coords.get(p, (0, 0)) for p in c.net}
    return SimpleNamespace(circuit=c, xy={d: at[p[0]] for d, p in c.ports.items()}, at=at)


class Topology(unittest.TestCase):
    def test_bridge_common_current_source_and_separate_arms(self):
        parts = dict(
            m=("nmos", dict(D="a", G="bias", S="gnd")),
            n=("nmos", dict(D="b", G="bias", S="gnd")),
            r=("resistor", dict(a="a", b="junction")),
            s=("resistor", dict(a="b", b="junction")),
            feed=("current-source", dict(p="junction", n="vdd")),
        )
        coords = {("r", "b"): (-H, 0), ("s", "b"): (H, 0), ("feed", "p"): (0, H)}
        score = lambda p, c: signals.geometry(sketch(p, c))["hub_offset"]
        self.assertEqual(score(parts, coords), [1, 0, 0])
        coords["feed", "p"] = (H, H)
        self.assertEqual(score(parts, coords), [1, 1, 1])
        moved = {p: (300 - x, 80 + y) for p, (x, y) in coords.items()}
        self.assertEqual(score(dict(reversed(parts.items())), moved), [1, 1, 1])
        parts["other"] = ("current-source", dict(a="junction", b="vdd"))
        self.assertIsNone(score(parts, coords))
        parts["s"] = ("resistor", dict(a="b", b="different"))
        self.assertIsNone(score(parts, coords))

    def test_direct_bjt_tail_and_ambiguous_source(self):
        parts = dict(left=("npn", dict(C="a", B="l", E="e")), right=("npn", dict(C="b", B="r", E="e")),
                     feed=("current-source", dict(p="gnd", n="e")))
        self.assertEqual(signals.geometry(sketch(parts))["hub_offset"], [1, 0, 0])
        parts["tap"] = ("resistor", dict(p="e", n="ref"))
        self.assertIsNone(signals.geometry(sketch(parts))["hub_offset"])

    def test_branch_geometry_uses_pins_and_skips_rails_and_fanout(self):
        parts = dict(top=("nmos", dict(D="vdd", S="middle", G="gate")),
                     bottom=("npn", dict(C="middle", E="gnd", B="drive")))
        coords = {("top", "S"): (30, 25), ("bottom", "C"): (30+2*H, 18)}
        item = signals.geometry(sketch(parts, coords))
        self.assertEqual(item["through_offset"], [1, 2, 2])
        self.assertEqual(item["tier_inversion"], [1, 1, 1])
        parts["tap"] = ("resistor", dict(p="middle", n="gnd"))
        self.assertIsNone(signals.geometry(sketch(parts, coords))["through_offset"])
        del parts["tap"]
        v = sketch(parts, coords)
        v.circuit.rails.add("middle")
        self.assertIsNone(signals.geometry(v)["through_offset"])
        parts["top"][1]["D"] = parts["bottom"][1]["E"] = "loop"
        self.assertIsNone(signals.geometry(sketch(parts))["through_offset"])

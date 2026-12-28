"""Exercise the GT study at the journal, rendering, registration and replay boundaries."""

from contextlib import ExitStack
from copy import deepcopy
import gzip
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from n2s_judge.evidence import digest, packed
from n2s_judge.release import read
from n2s_rsi import controller, gt_index, gt_review as gt, guidance, model, protocol
from n2s_rsi import reading, run, solver, storage, version_records


def drawing():
    return dict(dev=[["pmos", [0, 10], 0, "none", "P"], ["nmos", [0, 20], 0, "none", "N"],
                     ["resistor", [30, 20], 0, "none", "R"]],
                pins=[[0, "D", 0], [1, "D", 0], [1, "G", 1], [2, "1", 1], [2, "2", 2]],
                net=[["out", "none"], ["x", "none"], ["0", "ground"]])


def example(name, family):
    return dict(name=name, sha=digest(name.encode()), family=family,
                features=gt_index.features(drawing()))


def registry():
    anchors = {"A": example("original", "x"), "B": example("other", "y")}
    rows = [example(name, family) for name, family in
            (("fit0", "x"), ("fit1", "f"), ("fit2", "f"), ("fit3", "g"), ("fit4", "h"))]
    return dict(anchors=anchors, library={r["name"]: r for r in rows})


class Retrieval(unittest.TestCase):
    def test_build_excludes_unseen_and_other_partitions_even_if_topology_is_identical(self):
        with TemporaryDirectory() as tmp, ExitStack() as stack:
            study = Path(tmp)
            src = study / "source.gz"
            split = study / "gt.gz"
            rows = [dict(id=k, family=k + "-family", partition=p) for k, p in (
                ("own", "holdout"), ("known", "fit"), ("hidden", "holdout"),
                ("past", "history"), ("unrelated", "project"))]
            split.write_bytes(gzip.compress(b"\n".join(map(packed, rows))))
            native = [dict(drawing(), id=r["id"], digest=r["id"], docs=1) for r in rows]
            src.write_bytes(gzip.compress(b"\n".join(map(packed, native))))
            assigned = {"A": ["own", "own"]}
            stack.enter_context(patch.object(gt_index.reference, "GT", digest(src.read_bytes())))
            stack.enter_context(patch.object(gt_index.reference, "SPLIT", digest(split.read_bytes())))
            stack.enter_context(patch.object(gt_index.gallery, "ASSIGNMENT", model.fingerprint(assigned)))
            idx = gt_index.build(study, src, assigned)
            self.assertEqual(set(idx["library"]), {"known"})
            self.assertEqual(idx["anchors"]["A"]["name"], "own")
            self.assertRaisesRegex(ValueError, "assignment", gt_index.build, study, src, {})
            split.write_bytes(b"other")
            self.assertRaisesRegex(ValueError, "partition", gt_index.build, study, src, assigned)

    def test_single_device_requires_signal_ports_not_just_a_power_symbol(self):
        single = dict(dev=[["nmos"]], pins=[[0, "G", 0], [0, "D", 1], [0, "S", 2]],
                      net=[["input", "none"], ["output", "none"], ["ground", "ground"]])
        a = gt_index.features(single)
        self.assertEqual(gt_index._same_signal(a, a), ["nmos.D", "nmos.G"])
        single["pins"].pop(0)
        self.assertFalse(gt_index._same_signal(a, gt_index.features(single)))

    def test_terminal_evidence_invariant_to_spelling_order_mirroring_and_passive_end(self):
        raw = drawing()
        before = gt_index.features(raw)
        raw["dev"].reverse()
        for device in raw["dev"]:
            device[1:] = [[-1, 0], 180, "horizontal", "renamed"]
        for pin in raw["pins"]:
            pin[0] = 2 - pin[0]
            if not pin[0]:
                pin[1] = str(3 - int(pin[1]))
        raw["net"][0][0] = "changed"
        raw["pins"].reverse()
        self.assertEqual(before, gt_index.features(raw))
        self.assertIn("nmos.G-resistor", before[3])
        raw["pins"][2][1] = "S"
        self.assertNotEqual(before, gt_index.features(raw))

    def test_one_budget_for_both_cases_deduplicates_families(self):
        idx = registry()
        for cases in (["A"], ["A", "B"]):
            rows = gt_index.select(idx, cases, "access")
            self.assertEqual([r["case"] for r in rows if r["kind"] == "original"], cases)
            self.assertEqual([r["name"] for r in rows[len(cases):]], ["fit1", "fit3", "fit4"])
        self.assertRaises(ValueError, gt_index.select, idx, ["A", "A"], "axis")
        self.assertRaises(ValueError, gt_index.select, idx, ["A", "B", "C"], "axis")
        idx["library"].pop("fit3")
        self.assertEqual(len(gt_index.select(idx, ["A"], "trace")), 3)
        idx["library"].pop("fit4")
        self.assertRaisesRegex(ValueError, "too few", gt_index.select, idx, ["A"], "axis")

    def test_common_power_only_cannot_match_a_signal_connection(self):
        idx = registry()
        raw = drawing()
        for net in raw["net"]:
            net[1] = "ground"
        f = gt_index.features(raw)
        self.assertFalse(f[2])
        for row in idx["library"].values():
            row["features"] = f
        self.assertRaises(ValueError, gt_index.select, idx, ["A"], "axis")

    def test_index_corruption_is_detected(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"N2S_RSI_GALLERY_INDEX": tmp + "/map"}):
            gt_index.path().write_bytes(gzip.compress(packed(registry())))
            self.assertRaisesRegex(ValueError, "changed GT index", gt_index.load)


class LocalReview(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        folder = Path(stack.enter_context(TemporaryDirectory())).resolve()
        self.home = folder
        self.index = registry()
        self.db = stack.enter_context(storage.Ledger(folder, new=True))
        self.init = dict(study=str(folder), framework="f" * 40, gt_review=model.GT_REVIEW,
                         initial=dict(algorithm=dict(basis="study", commit="a" * 40),
                                      judge=model.judge_ref("r31")),
                         env=dict(policy=read(model.CONFIG), registration="0" * 64))
        self.db.record("init", self.init)
        self.state = model.State(self.db)
        stack.enter_context(patch.object(solver, "checkout_id", return_value=self.init["framework"]))
        stack.enter_context(patch.object(gt_index, "load", return_value=self.index))
        stack.enter_context(patch.dict(os.environ, {"N2S_RSI_GALLERY": str(folder)}))
        stack.enter_context(patch.object(gt.gallery, "project", side_effect=lambda _p, n: n.encode()))
        svg = solver.encoded(b'<svg viewBox="0 0 30 50"></svg>')
        self.renderer = stack.enter_context(patch.object(
            gt.web, "node_batch", side_effect=lambda rows, seconds, reference: [
                dict(id=r["id"], digest=digest(solver.decoded(r["raw"])), image=svg) for r in rows
            ] if reference else [],
        ))

    def prepare(self):
        result = gt.prepare(self.db, self.state, ["A"], "axis", "check <private> columns")
        self.path = Path(result["notes"])
        self.note = dict(read(self.path), pattern="common pattern", gap="missing criterion",
                         change="measure terminal offset")
        for key in self.note["observations"]:
            self.note["observations"][key] = "private observation about " + key
        return result

    def propose(self, path=None):
        return controller.begin(self.db, self.state, "judge", "pilot", "inspect offset errors",
                                proposal=dict(version="test-offset", deadband=1.2), gt_notes=path)

    def test_conflict_priority_no_unread_or_judge_holdout(self):
        def trial(key, axis="algorithm", scope="full", kind="AI"):
            return dict(id=key, axis=axis, scope=scope, outcome="rejected",
                        votes=dict(kind=kind, reasons=[],
                                   by_direction={"current": {"mistakes": [key]}}))
        s = self.state
        s.runs = {r["id"]: r for r in [
            trial("R01"), trial("R02", axis="judge"), trial("R03"), trial("R04", scope="pilot"),
            trial("R05", kind="fixture"),
        ]}
        s.human = {"R01": {"disagree": ["R01/cases/A"]}}
        s.human_at = {"R01": "R02"}
        self.assertEqual(list(gt.conflicts(s)[1]), ["A", "R03"])
        self.assertRaises(ValueError, gt.inputs, s, ["R02"])
        s.runs["R06"] = trial("R06", axis="judge")
        self.assertEqual(gt.conflicts(s)[0], "history")

    def test_reference_render_failure_does_not_lock_or_advance(self):
        tip = self.db.tip
        self.renderer.side_effect = lambda *a, **kw: [dict(id="original", digest="wrong")]
        self.assertRaisesRegex(ValueError, "rendering", self.prepare)
        self.assertEqual(tip, self.db.tip)
        self.assertIsNone(self.state.gt_plan)
        self.assertFalse(self.state.runs)

    def test_missing_or_changed_original_prevents_render(self):
        tip = self.db.tip
        with patch.object(gt.gallery, "project", return_value=b"different drawing"):
            self.assertRaisesRegex(ValueError, "fingerprint", self.prepare)
        self.renderer.assert_not_called()
        self.assertEqual(self.db.tip, tip)

    def test_agenda_adds_study_only_when_judge_is_due(self):
        state = self.state
        state.completed = state.policy["judge"]["due_after_rounds"]
        before = state.review_clock()
        advice = guidance.advice(self.db, state)
        self.assertEqual(advice["gt_review"]["action"], "retrieve")
        self.assertEqual(advice["gt_review"]["source"], "coverage")
        self.prepare()
        self.assertEqual(guidance.advice(self.db, state)["gt_review"]["action"], "inspect")
        self.assertEqual(state.review_clock(), before)
        self.assertFalse(state.seen or state.spent or state.runs)

    def test_one_local_set_survives_reopen(self):
        result = self.prepare()
        html = Path(result["page"]).read_text(encoding="utf-8")
        self.assertEqual(html.count("<img "), 4)
        self.assertNotIn("<private>", html)
        self.assertEqual(len(self.renderer.call_args.args[0]), 4)
        tip = self.db.tip
        self.path.write_bytes(packed(self.note))
        state = model.State(self.db)
        self.assertEqual(result, gt.prepare(self.db, state))
        self.assertEqual(read(self.path), self.note)
        self.assertRaisesRegex(ValueError, "sealed", gt.prepare, self.db, state, ["B"])
        self.assertEqual(self.db.tip, tip)
        self.assertEqual(state.review_clock(), self.state.review_clock())

    def test_cannot_skip_or_use_blank_or_wrong_notes(self):
        self.assertRaisesRegex(ValueError, "gt-review", self.propose)
        self.prepare()
        tip = self.db.tip
        self.assertRaisesRegex(ValueError, "observations", self.propose, self.path)
        self.path.write_bytes(packed(dict(self.note, review="other context")))
        self.assertRaisesRegex(ValueError, "not match", self.propose, self.path)
        self.note["observations"].pop("original")
        self.path.write_bytes(packed(self.note))
        self.assertRaisesRegex(ValueError, "not match", self.propose, self.path)
        self.assertRaises(ValueError, self.state.start, self.db, "judge", "pilot", "bad registration", {}, [])
        self.assertEqual(self.db.tip, tip)

    def test_expansion_reuses_sealed_notes_not_editable_files(self):
        self.prepare()
        self.path.write_bytes(packed(self.note))
        pilot = self.propose(self.path)
        self.state.write(self.db, "screen", summary=dict(reasons=[]))
        self.state.write(self.db, "close", outcome="pilot", reasons=["pilot_no_promotion"])
        self.path.write_bytes(b"invalid")
        full = controller.expand(self.db, self.state, pilot)
        self.assertEqual(self.renderer.call_count, 1)
        self.assertEqual(self.db.read(full + "/gt-notes"), self.note)
        self.assertEqual(self.state.runs[pilot]["gt_review"], self.state.active["gt_review"])
        restored = model.State(self.db)
        gt.audit(self.db, restored)
        self.assertEqual(guidance.report(restored.active)["gt_review"]["count"], 4)
        self.assertRaises(ValueError, gt.prepare, self.db, restored)
        self.state.write(self.db, "screen", summary=dict(reasons=["reduced_coverage"]))
        self.state.write(self.db, "close", outcome="rejected", reasons=["reduced_coverage"])
        self.assertIsNone(model.State(self.db).gt_plan)
        self.index["library"]["fit1"]["sha"] = "tampered"
        self.assertRaisesRegex(ValueError, "retrieval changed", gt.audit, self.db, restored)

    def test_blind_order_and_public_record_exclude_notes_and_references(self):
        self.prepare()
        self.path.write_bytes(packed(self.note))
        rid = self.propose(self.path)
        trial = self.state.active
        expected = deepcopy(self.db.events[-1]["data"])
        self.assertEqual(set(expected["meta"]), {"framework", "experiment"})
        expected.pop("seal")
        seed = model.fingerprint(expected)
        questions = {str(i): {"images": [str(i), str(i+1)]} for i in range(12)}
        self.assertEqual(reading.forms(questions, seed, False), reading.forms(questions, trial["seal"], False))
        files = list(version_records.snapshots(self.db, self.state))[-1][-1]
        self.assertEqual(files[f"rounds/{rid}.json"]["gt_review"]["count"], 4)
        for forbidden in ("original", "private", "missing criterion", "fit3", "data:image"):
            self.assertNotIn(forbidden, str(files))
        broken = deepcopy(self.db.events[-1])
        broken["artifacts"] = {}
        previous = type("Replay", (), dict(events=self.db.events[:-1], tip=broken["prev"]))
        self.assertRaisesRegex(ValueError, "missing judge", model.State(previous).apply, broken)

    def test_algorithm_and_legacy_labs_require_no_gt(self):
        self.state.start(self.db, "algorithm", "pilot", "algorithm study", {"commit": "candidate"}, [])
        self.assertNotIn("gt_review", self.state.active)
        self.assertFalse(self.renderer.called)
        self.assertFalse(self.db.events[-1]["artifacts"])
        self.assertRaises(ValueError, gt.prepare, self.db, self.state)

    def test_upgrade_requires_exact_prior_closed_lab(self):
        init = dict(self.init, api_home=str(self.home), transport=model.RETRY_TRANSPORT,
                    framework=protocol.RETRY[0], env=dict(self.init["env"], tool=protocol.RETRY[1]))
        init.pop("gt_review")
        obj = type("DB", (), dict(events=[dict(op="init", data=init)], tip="previous"))
        state = model.State(obj)
        data = dict(from_tip=obj.tip, contract=model.fingerprint(state.env), framework="b"*40,
                    tool=model.source_id(), policy=state.policy, gt_review=model.GT_REVIEW)
        event = dict(op="protocol", prev=obj.tip, data=data)
        for changed in (dict(tool="x"), dict(policy={}), dict(gt_review="other"),
                        dict(transport=model.RETRY_TRANSPORT)):
            self.assertRaises(ValueError, state.apply, dict(event, data=dict(data, **changed)))
        state.apply(event)
        self.assertEqual(state.gt_review, model.GT_REVIEW)
        self.assertTrue(state.retry_enabled)
        self.assertEqual(state.current, self.init["initial"])
        self.assertEqual(run.parser().parse_args(["gt-review", "--cases", "A"]).cases, ["A"])

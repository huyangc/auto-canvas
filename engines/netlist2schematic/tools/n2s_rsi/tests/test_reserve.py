"""No live data or calls. Held-out families must be used at most once."""

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from n2s_judge.evidence import digest, packed
from n2s_judge.release import read
from n2s_rsi import model, reading, reserve, solver


def proof(family):
    raw = [(family + mark).encode() for mark in ("A", "B")]
    return dict(
        inputs=[dict(family=family, stage="final")] * 2,
        pictures=[solver.encoded(b) for b in raw],
        images=[digest(b) for b in raw],
    )


class SealedHoldout(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve()
        self.db = SimpleNamespace(home=self.folder)
        self.cfg = read(model.CONFIG)
        self.info = dict(folder=str(self.folder), families=[], original=44, extra=100)
        self.data = dict(
            scheme=reserve.SCHEME, engine=self.cfg["baseline"], controls=reserve.BUDGET,
            limit=100, eligible=141, attempts={},
        )
        self.state = SimpleNamespace(
            policy=self.cfg, study=self.folder, seen=set(), init={"reserve": self.info}
        )
        for i in range(144):
            f = f"family{i:03}"
            self.info["families"].append(f)
            if i >= 44:
                self.data["attempts"][f"S{i:04}"] = dict(family=f, hash="sealed")
        self.seal()

    def seal(self):
        raw = packed(self.data)
        (self.folder / "seal.json").write_bytes(raw)
        self.info["sha256"] = digest(raw)

    def original(self, state, blocked):
        for i, f in enumerate(self.info["families"][:44]):
            if f not in blocked:
                yield f"T{i}", proof(f)

    @staticmethod
    def supplement(home, folder, key, item):
        return proof(item["family"])

    def draw(self):
        with patch.object(reserve.evidence, "pick_unseen", self.original), patch.object(
            reserve, "pair", self.supplement
        ):
            chosen = reading.select(
                reserve.unseen(self.db, self.state, set()), self.cfg["sample_salt"], 48
            )
        return [v["inputs"][0]["family"] for v in chosen.values()]

    def test_two_reviews_and_a_spare_without_reusing_any_family(self):
        expected = sorted(self.info["families"],
                          key=lambda f: model.fingerprint([self.cfg["sample_salt"], f]))
        for i in range(3):
            sample = self.draw()
            self.assertEqual(sample, expected[i * 48:(i + 1) * 48])
            self.assertEqual(sample, self.draw())
            self.assertFalse(self.state.seen.intersection(sample))
            self.state.seen.update(sample)
        self.assertEqual(self.draw(), [])

    def test_seen_never_reappears_and_minimum_suppresses_an_underfilled_batch(self):
        self.state.seen = set(self.info["families"][:-24])
        self.assertEqual(len(self.draw()), 24)
        self.state.seen.add(self.info["families"][-1])
        self.assertEqual(self.draw(), [])

    def test_manifest_mutation_and_duplicates_fail_closed(self):
        self.data["attempts"]["S0045"]["family"] = "family044"
        self.seal()
        self.assertRaisesRegex(ValueError, "duplicate topology", self.draw)
        (self.folder / "seal.json").write_bytes(b"{}")
        self.assertRaisesRegex(ValueError, "changed reserve seal", self.draw)

    def test_foreign_holdout_or_training_overlap_rejected_before_pairing(self):
        for already_used in (True, False):
            with patch.object(reserve.evidence, "blocked_families", return_value=set()), patch.object(
                reserve.evidence, "pick_unseen", self.original
            ), patch.object(reserve.transfer, "inputs",
                return_value={"1": {"family": "family044"}} if already_used else {}
            ), patch.object(
                reserve, "compressed", return_value=[dict(
                    family="family044", partition="holdout" if already_used else "fit"
                )]
            ), patch.object(reserve, "pair") as pair:
                self.assertRaisesRegex(
                    ValueError, "disjoint", reserve.register, self.folder, self.folder,
                    self.cfg, self.folder, self.info["sha256"],
                )
                pair.assert_not_called()

    def test_unlabelled_native_only_and_hash_verified(self):
        src = ".end"
        path = self.folder / "one.gz"
        expected = dict(source=digest(src.encode()))
        reserve.pack(path, dict(source=src, native=[["x"], ["y"]]))
        expected["hash"] = digest(path.read_bytes())
        one, two = reserve.stored(self.folder, "one", expected)
        self.assertEqual((one, two), (src.encode(), [["x"], ["y"]]))
        reserve.pack(path, dict(source=src, native=[["x"], ["y"]], vote="A"))
        self.assertRaisesRegex(ValueError, "changed independent", reserve.stored,
                               self.folder, "one", expected)
        expected["hash"] = digest(path.read_bytes())
        self.assertRaisesRegex(ValueError, "unlabelled", reserve.stored, self.folder, "one", expected)
        self.assertRaises(ValueError, reserve.stored, self.folder, "../one", expected)

    def test_missing_original_is_not_silently_replaced(self):
        with patch.object(reserve.evidence, "pick_unseen", return_value=[]):
            self.assertRaisesRegex(ValueError, "missing registered", list,
                                   reserve.unseen(self.db, self.state, set()))

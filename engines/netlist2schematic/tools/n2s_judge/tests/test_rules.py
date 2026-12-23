"""Logic tests run without the private gallery. Integration tests opt in via JUDGE_DIR."""
from __future__ import annotations

from copy import deepcopy
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from n2s_judge import aggregate, delivery, replay, revision
from n2s_judge.evidence import packed
from n2s_judge.judge import weighted
from n2s_judge.norms import anchors, band, mix
from n2s_judge.release import activate, champion, challenger, parse, save


class Rules(unittest.TestCase):
    def test_locked(self):
        self.assertEqual(champion(),revision.rules())
        self.assertEqual(challenger("r30")["id"],champion()["parent"])
        self.assertNotEqual(challenger("r32")["id"],champion()["id"])

    def test_copy_isolation(self):
        c=champion()
        c["weights"]["axis"]=-10
        self.assertEqual(champion()["weights"]["axis"],22)

    def test_opportunities(self):
        self.assertEqual(weighted({"a":70,"b":None},{"a":50,"b":50}),70.)
        self.assertIsNone(weighted({"a":None},{"a":50}))
        self.assertIsNone(mix(None))
        self.assertAlmostEqual(mix([2,2,2]),1.25)

    def test_size_conventions(self):
        self.assertEqual([band(n) for n in [5,6,10,11,15,16,20,21]],
                         ["1-5","6-10","6-10","11-15","11-15","16-20","16-20","21+"])
        self.assertRaises(ValueError,band,0)
        self.assertEqual(anchors()["drawings"],4264)
        self.assertEqual(anchors()["families"],3602)

    def test_bad_numbers_and_keys(self):
        for s in ['[NaN]','[Infinity]','[-Infinity]','1e999','{"a":2,"a":3}']:
            with self.assertRaises(ValueError):
                parse(s)

    def test_version_protection(self):
        with TemporaryDirectory() as d:
            for i,change in enumerate(({},{"version":"R3.1"},{"version":"r3.2"},
                                        {"version":"R3.3"},{"version":"R3.3","weights":{}},
                                        {"version":"R3.3","agreement":42},
                                        {"version":"R3.3","deadband":4},
                                        {"version":"R3.3","unlisted":1})):
                p=Path(d)/(str(i)+".json")
                save(p,change)
                self.assertRaises((ValueError,KeyError),challenger,p)
                self.assertRaises(ValueError,save,p,{})
            p=Path(d)/"new.json"
            save(p,dict(version="probe",deadband=1.61))
            q=challenger(p)
            self.assertNotEqual(q["id"],champion()["id"])
            self.assertEqual(q["weights"],champion()["weights"])

    def test_signs(self):
        self.assertIsNone(replay.sign(0,0))
        self.assertAlmostEqual(replay.sign(0,4),.125)
        self.assertEqual(replay.sign(6,6),1)
        self.assertEqual(replay.sign(6,2),replay.sign(2,6))

    def test_coverage(self):
        readings=[dict(target=t,x=e) for t,e in (("A","A"),("A","review"),("B","A"),
                                                ("split","B"),("T","A"),("U",None))]
        result=replay.performance(readings,"x")
        self.assertEqual(result["total"],6)
        self.assertEqual(result["clear"],3)
        self.assertEqual(result["both"],2)
        self.assertEqual(result["forced"],1)
        self.assertEqual(result["abstain"],1)
        self.assertEqual(result["agreement"],.5)
        self.assertEqual(result["net_per_clear"],0)
        self.assertIsNone(replay.performance([],"x")["agreement"])

    def test_cluster_weighting(self):
        rows=[dict(comparison={"d":"A"},family="x") for _ in range(10)]
        rows.append(dict(comparison={"d":"B"},family="y"))
        s=aggregate.contrast(rows,"d")
        self.assertEqual(s["family_net"],0)
        self.assertEqual(s["net"],-9)
        self.assertIsNone(s["family_interval"])

    def test_denominator_for_abstention(self):
        r=[dict(comparison={"d":x},family=i) for i,x in enumerate(["A","B","B","review","unknown"])]
        self.assertEqual(aggregate.contrast(r,"d")["net_per_pair"],.2)

    def test_draft_contract(self):
        draft=dict(sketch=dict(stage="sketch",audit=False),ink={},rank=0)
        for tag in ("finished","ranked","target","title"):
            with self.assertRaises(ValueError):
                revision.order([{**draft,tag:1}],champion())
        self.assertRaises(ValueError,revision.order,[draft,draft],champion())
        self.assertRaises(ValueError,revision.order,[dict(draft,sketch=dict(stage="final"))],champion())
        self.assertEqual(revision.order([],champion())["order"],[])

    def test_presentation_filter(self):
        main=b'<text>VDD</text>'
        first=b'<title id="schematic-title">old</title>'+main
        second=first.replace(b'old',b'new')
        self.assertEqual(delivery.displayed(first),delivery.displayed(second))
        self.assertNotEqual(delivery.displayed(first),delivery.displayed(second.replace(b'DD',b'SS')))


@unittest.skipUnless(os.environ.get('JUDGE_DIR'), 'needs captured drawings')
class Comparisons(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root=Path(os.environ["JUDGE_DIR"])
        activate(cls.root)
        cls.cfg=champion()
        cls.left, cls.right=[delivery.load_pool_image(cls.root/"transfer","X008",tag)
                             for tag in ("incumbent","alt-1")]

    def test_hardware(self):
        self.assertEqual(self.left.proof["metrics"],self.right.proof["metrics"])
        result=delivery.duel(self.left,self.right,experiment=True)
        self.assertEqual(result["judge"]["decision"],"B")
        self.assertEqual(result["drivers"][0]["metric"],"axis")
        self.assertTrue(result["judge"]["audited"])
        self.assertLess(self.right.observation["composition"]["tail"][1],
                        self.left.observation["composition"]["tail"][1])

    def test_neutral(self):
        r=delivery.duel(self.left,self.left,study=self.root)
        self.assertEqual(r["judge"]["decision"],"tie")
        self.assertIsNone(r["suggested"])
        self.assertTrue(r["same_picture"])
        self.assertGreater(r["A"]["relative_to_gt"]["families"],25)

    def test_reciprocal(self):
        a,b=(revision.evaluate(v.observation,self.cfg) for v in (self.left,self.right))
        d=revision.compare(a,b,self.cfg)
        r=revision.compare(b,a,self.cfg)
        self.assertEqual((d["decision"],r["decision"]),("B","A"))
        self.assertAlmostEqual(d["delta"],-r["delta"])
        self.assertAlmostEqual(sum(d["contributions"].values()),b["index"]-a["index"])
        self.assertNotIn("order",d["contributions"])

    def test_unknowns_are_not_wins(self):
        a,b=(revision.evaluate(v.observation,self.cfg) for v in (self.left,self.right))
        ds=revision.compare(a,{**b,"risks":["unsupported"]},self.cfg)
        self.assertEqual(ds["decision"],"unknown")
        self.assertIsNone(ds["direction"])
        self.assertIsNone(ds["delta"])
        for prop in ("policy","stage","topology"):
            self.assertRaises(ValueError,revision.compare,a,{**b,prop:"other"},self.cfg)

    def test_scope_drift(self):
        a,b=(revision.evaluate(v.observation,self.cfg) for v in (self.left,self.right))
        for prop in ("pairs","modules","attached"):
            ds=revision.compare(a,{**b,"scope":dict(b["scope"],**{prop:99})},self.cfg)
            self.assertEqual(ds["decision"],"unknown")

    def test_guard_over_sum(self):
        a,b=(revision.evaluate(v.observation,self.cfg) for v in (self.left,self.right))
        b["facts"]["reliable_split"]=[1,1,1]
        ds=revision.compare(a,b,self.cfg)
        self.assertEqual(ds["direction"],"B")
        self.assertEqual(ds["decision"],"review")
        self.assertIn("reliable_split",ds["reasons"])

    def test_label_data_absence(self):
        from n2s_judge.observed import enhanced
        record=enhanced(self.root/"transfer","X008")["candidates"][0]["sketch"]
        q=revision.evaluate(record,self.cfg)
        self.assertIsNone(q["axes"]["label"])
        self.assertFalse(q["verified_final"])
        self.assertIsNone(q["composition"]["name_rows"])
        entry=deepcopy(record)
        entry["axes"]["label"]=50.
        self.assertRaises(ValueError,revision.evaluate,entry,self.cfg)

    def test_replay_does_not_touch_input(self):
        a,b=self.left.observation,self.right.observation
        before=packed([a,b])
        revision.compare(revision.evaluate(a,self.cfg),revision.evaluate(b,self.cfg),self.cfg)
        self.assertEqual(before,packed([a,b]))

    def test_different_images_and_same_opportunity(self):
        t=delivery.inspect_pool(self.root,"X008")
        self.assertTrue(t["substitution"])
        self.assertFalse(t["applied_to_engine"])
        self.assertEqual(t["incumbent"],0)
        self.assertEqual(t["proposal"]["first"],t["shadow_result"])
        self.assertEqual(len(t["rows"]),len(t["proposal"]["order"]))

    def test_budget_failure(self):
        from n2s_judge.adviser import advise
        r=advise(None,[1,2,3],deadline=0.)
        self.assertEqual(r["proposal"]["order"],[0,1,2])
        self.assertTrue(r["requires_confirmation"])
        self.assertEqual(r["status"],"unchanged")

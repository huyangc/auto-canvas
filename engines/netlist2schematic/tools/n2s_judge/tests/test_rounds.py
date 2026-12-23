"""Tamper tests use copies in TemporaryDirectory. No solver, UI or test set is modified."""
from __future__ import annotations

from copy import deepcopy
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from n2s_judge import aggregate, fresh, rounds, replay, delivery, lab_book
from n2s_judge import sheet
from n2s_judge.evidence import digest, packed
from n2s_judge.release import activate, challenger, read, save


class Registration(unittest.TestCase):
    def test_case_names(self):
        for s in ("../bad","case/1",".","..","a*b","c:/","a.",None,"",1):
            with self.assertRaises(ValueError):
                rounds.case_id(s)

    def test_control_rejections(self):
        for change in (dict(seed="1"),dict(normal=None),dict(iterations=True)):
            c=dict(iterations=10,normal=120,limit=720,seed=1)
            with self.assertRaises(ValueError):
                rounds.complete({"controls":{**c,**change}})

    def test_permutation_and_sham(self):
        deck = [{"id":str(i),"images":[str(i),str(i+1)]} for i in range(37)]
        a,b = [fresh.balanced(deck,w,"seed") for w in "AB"]
        self.assertEqual(a,fresh.balanced(deck[::-1],"A","seed"))
        def original(forms):
            return {r["id"]:r for r in forms.values() if not r.get("repeat") and not r.get("identical")}
        first,second=map(original,(a,b))
        self.assertEqual(len(first),37)
        for k,row in first.items():
            self.assertEqual(second[k]["images"], row["images"][::-1])
            self.assertNotEqual(row["swap"],second[k]["swap"])
        for r in a.values():
            if r.get("repeat"):
                self.assertEqual(first[r["id"]]["images"],r["images"][::-1])
            if r.get("identical"):
                self.assertEqual(r["images"][0],r["images"][1])

    def test_no_immediate_reversals(self):
        for n in (1,2,3,4,5,11,40,100,700):
            records = [{"id":str(i),"images":["a"+str(i),"b"+str(i)]} for i in range(n)]
            for reader in "AB":
                a=list(fresh.balanced(records,reader,"same").values())
                pos={v["id"]:i for i,v in enumerate(a) if not (v.get("repeat") or v.get("identical"))}
                for i,v in enumerate(a):
                    if v.get("identical") or v.get("repeat"):
                        self.assertGreaterEqual(abs(i-pos[v["id"]]),min((n+2)//2,max(3,n//4)))
        self.assertRaises(ValueError,fresh.balanced,records+records[:1],"A","seed")

    def test_incomplete_stats(self):
        only=[dict(id="sample",status="candidate_missing")]
        r=aggregate.summary(only)
        self.assertIsNone(r["decision"]["coverage"])
        self.assertIn("unmatched_rows",r["review_queue"])
        self.assertRaises(ValueError,aggregate.summary,only*2)
        self.assertRaises(ValueError,aggregate.summary,[])


@unittest.skipUnless(os.environ.get("JUDGE_DIR"),"requires the local research pack")
class Evidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.study=Path(os.environ['JUDGE_DIR'])
        activate(cls.study)
        cls.files=delivery.read_zip(cls.study/"transfer","X008","incumbent")
        cls.opposition=delivery.read_zip(cls.study/"transfer","X008","alt-1")

    def setUp(self):
        f=TemporaryDirectory()
        self.addCleanup(f.cleanup)
        self.p=Path(f.name)
        self.src=self.p/"原网表.cir"
        self.src.write_bytes(self.files[0])
        self.base=self.p/"旧版"
        self.other=self.p/"trial"/"s1"
        for root,assets in ((self.base,self.files),(self.other,self.opposition)):
            root.mkdir(parents=True)
            for k,piece in zip(delivery.FILES,assets[1:]):
                (root/k).write_bytes(piece)
        self.pin=self.p/"pin.json"
        self.request=self.p/"request.json"
        save(self.request,dict(baseline="solverA",cases=[
            dict(id="s1",source=self.src.name,base=self.base.name)]))

    def lock(self):
        save(self.pin,rounds.freeze(self.study,cases=self.request))

    def run_check(self):
        return rounds.assess(self.study,self.pin,self.other.parent,"solverB")

    def packet(self):
        self.lock()
        dest=self.p/"deck"
        keys=fresh.collect(self.study,self.pin,self.other.parent,self.run_check(),dest,
                           challenger("r32"))
        return dest,keys["seal"]

    def fill(self,deck,reader="A",*,choice="A",omit=False):
        index=read(deck/"reading"/"comparison"/(reader+"-key.json"))
        answers={}
        for n,line in index.items():
            expected=int(choice=="B")
            vote="L" if expected==line["left"] else "R"
            answers[n]=dict(vote="T" if line.get("identical") else vote)
        if omit:
            answers.pop(next(iter(index)))
        p=self.p/(reader+".json")
        save(p,dict(reader=reader,formHash=digest(packed(index)),answers=answers))
        return p

    def test_inputs(self):
        a=delivery.audit(self.src,self.base)
        b=delivery.audit(self.src,[self.base/x for x in delivery.FILES])
        self.assertEqual(a.proof,b.proof)
        self.assertEqual(a.observation,b.observation)
        self.assertEqual(a.inspect()["axes"],delivery.audit(self.src,self.base,detail=True).inspect()["axes"])

    def test_three_files_protected(self):
        for k in delivery.FILES:
            f=self.base/k
            orig=f.read_bytes()
            f.write_bytes(orig+b" ")
            with self.subTest(name=k):
                if k!="formal.json":
                    self.assertRaises(ValueError,delivery.audit,self.src,self.base)
                else:
                    # Manifest whitespace has no semantics. Change an actual claim.
                    data=read(f)
                    data["validation"]["valid"]=False
                    f.write_bytes(packed(data))
                    self.assertRaises(ValueError,delivery.audit,self.src,self.base)
            f.write_bytes(orig)

    def test_edited_svg_rehashed(self):
        f=self.base/"view.svg"
        f.write_bytes(f.read_bytes().replace(b'stroke="#111"',b'stroke="#f00"',1))
        self.assertNotEqual(f.read_bytes(),self.files[2])
        meta=self.base/"formal.json"
        s=read(meta)
        s["svg_sha256"]=digest(f.read_bytes())
        meta.write_bytes(packed(s))
        self.assertRaises(ValueError,delivery.audit,self.src,self.base)

    def test_self_reported_validity(self):
        f=self.base/"layout.json"
        data=read(f)
        data["validation"]["valid"]=True
        data["routes"]=[]
        f.write_bytes(packed(data))
        meta=self.base/"formal.json"
        s=read(meta)
        s["original_file_sha256"]=digest(f.read_bytes())
        meta.write_bytes(packed(s))
        with self.assertRaises((ValueError,RuntimeError)):
            delivery.audit(self.src,self.base)

    def test_netlist_replaced(self):
        self.src.write_bytes(self.files[0]+b"\n* altered")
        self.assertRaises(ValueError,delivery.audit,self.src,self.base)

    def test_flow_report(self):
        p=self.base/"flow-result.json"
        names=[str(self.base/k) for k in delivery.FILES]
        original=dict(native_valid=True,native_placement=names[0],
                      display=dict(status="valid",primary_svg=names[1],record=names[2]))
        save(p,original)
        self.assertEqual(delivery.audit(self.src,self.base).proof["svg"],digest(self.files[2]))
        original["display"]["record"]=str(self.other/"formal.json")
        p.write_bytes(packed(original))
        self.assertRaises(ValueError,delivery.audit,self.src,self.base)

    def test_registry_substitution(self):
        self.lock()
        seed=read(self.pin)
        seed["payload"]["A"]="internal"
        self.pin.write_bytes(packed(seed))
        self.assertRaises(ValueError,self.run_check)

    def test_baseline_change(self):
        self.lock()
        f=self.base/"view.svg"
        f.write_bytes(self.opposition[2])
        self.assertRaises(ValueError,self.run_check)

    def test_meta_change(self):
        a=delivery.audit(self.src,self.base)
        b=deepcopy(a)
        b.params["controls"]["seed"]+=1
        self.assertRaises(ValueError,delivery.duel,a,b,experiment=True)
        self.assertFalse(delivery.duel(a,b)["matched_controls"])
        b.proof["style"]="changed"
        self.assertRaises(ValueError,delivery.duel,a,b)

    def test_missing_proposal(self):
        self.lock()
        (self.other/"view.svg").unlink()
        report=self.run_check()
        self.assertEqual(report["new_failures"],["s1"])
        self.assertEqual(report["results"]["results"],{"candidate_missing":1})
        self.assertEqual(report["results"]["decision"]["called"],0)

    def test_failed_proposal(self):
        self.lock()
        (self.other/"layout.json").write_bytes(b"{}")
        report=self.run_check()
        self.assertEqual(report["results"]["results"],{"candidate_audit_error":1})
        self.assertFalse(report["release"])

    def test_matching_pair(self):
        self.lock()
        self.assertRaises(ValueError,rounds.assess,self.study,self.pin,self.other.parent,"solverA")
        report=self.run_check()
        self.assertEqual(report["results"]["results"],{"paired":1})
        self.assertFalse(report["release"])
        self.assertFalse(report["timing"]["timing_claim"])
        self.assertEqual(report["results"]["decision"]["net"],1)
        self.assertEqual(report["cases"][0]["A"]["metrics"],report["cases"][0]["B"]["metrics"])

    def test_blind_io(self):
        deck,pin=self.packet()
        pages=[self.fill(deck,who) for who in "AB"]
        for who in "AB":
            x=(deck/(who+".html")).read_bytes()
            self.assertNotIn(b"__BLOB__",x)
            self.assertNotIn(b"solverA",x)
        stats=fresh.resolve(deck,pin,pages,"fixture")
        self.assertEqual(stats["opinions"],{"A":1})
        self.assertIn("engineering_test_only",stats["notes"])
        self.assertIn("aggregate_direction_disagrees",stats["notes"])
        self.assertFalse(stats["release"])

    def test_reader_split(self):
        deck,pin=self.packet()
        pages=[self.fill(deck,who,choice=who) for who in "AB"]
        r=fresh.resolve(deck,pin,pages,"fixture")
        self.assertEqual(r["opinions"],{"split":1})
        self.assertEqual(r["summary"]["metrics"]["current_judge_decision"]["both"],0)

    def test_revisit_votes(self):
        deck,pin=self.packet()
        votes=[self.fill(deck,x,choice="B") for x in "AB"]
        verdict=fresh.resolve(deck,pin,votes,"fixture")
        saved=self.p/"resolved.json"
        save(saved,verdict)
        fp=digest(saved.read_bytes())
        for v in votes:
            v.unlink()
        same=fresh.revisit(deck,saved,fp,challenger("r32"))
        self.assertEqual(same["summary"]["metrics"],verdict["summary"]["metrics"])
        self.assertEqual(same["same_budget"],verdict["same_budget"])
        new=fresh.revisit(deck,saved,fp,challenger("r30"))
        self.assertEqual(new["opinions"],{"B":1})
        self.assertFalse(new["independent"] or new["release"])
        self.assertEqual(new["kind"],"fixture")
        self.assertIn("engineering_test_only",new["original_warnings"])
        self.assertNotEqual(new["registered_opponent"],new["proposal"]["id"])
        verdict["pairs"][0]["target"]="A"
        saved.write_bytes(packed(verdict))
        self.assertRaises(ValueError,fresh.revisit,deck,saved,fp,challenger("r30"))
        self.assertRaises(ValueError,fresh.revisit,deck,saved,digest(saved.read_bytes()),challenger("r30"))

    def test_revisit_controlled_split(self):
        deck,pin=self.packet()
        vs=[self.fill(deck,x,choice=x) for x in "AB"]
        r=fresh.resolve(deck,pin,vs,"fixture")
        record=self.p/"resolution.json"
        save(record,r)
        fp=digest(record.read_bytes())
        new=fresh.revisit(deck,record,fp,challenger("r30"))
        self.assertEqual(new["summary"]["metrics"]["current_judge_decision"]["both"],0)
        self.assertIn("reader_B",new["summary"])
        (deck/"A.html").write_bytes(b"edited")
        self.assertRaises(ValueError,fresh.revisit,deck,record,fp,challenger("r30"))

    def test_duplicate_readers(self):
        deck,pin=self.packet()
        a=self.fill(deck)
        self.assertRaises(ValueError,fresh.resolve,deck,pin,[a,a],"AI")

    def test_missing_vote(self):
        deck,pin=self.packet()
        self.assertRaises(ValueError,fresh.resolve,deck,pin,[self.fill(deck,omit=True)],"AI")

    def test_pixels_do_not_need_the_key(self):
        deck, _ = self.packet()
        only=self.p/"独立表单.html"
        only.write_bytes((deck/"A.html").read_bytes())
        raw=sheet.masked(only)
        self.assertEqual(set(raw), {"reader","formHash","form","assets"})
        self.assertTrue(all(len(q)==3 for q in raw["form"]))
        self.assertEqual(len(raw["form"]),3)
        for _,a,b in raw["form"]:
            for ref in (a,b):
                svg=sheet.svg(raw["assets"],ref)
                self.assertNotIn(b'<title id="schematic-title">',svg)
        self.assertRaises(ValueError,sheet.sheet,only,4,1)
        self.assertRaises(ValueError,sheet.sheet,only,1,4)
        self.assertRaises(ValueError,sheet.masked,self.src)

    def test_untrusted_deck(self):
        deck,pin=self.packet()
        a=self.fill(deck)
        self.assertRaises(ValueError,fresh.resolve,deck,"0"*64,[a],"AI")
        file=deck/"features.gz"
        file.write_bytes(file.read_bytes()+b"\x00")
        self.assertRaises(ValueError,fresh.resolve,deck,pin,[a],"AI")

    def test_sealed_preferences(self):
        lab_book.verify(self.study)
        r=replay.test(self.study,challenger("r32"))
        m=r["panels"]["field/finished/random"]["metrics"]
        q=m["current_judge_decision"]
        self.assertEqual([q[k] for k in ("total","clear","hit","both","abstain")],[100,74,29,34,40])
        s=r["panels"]["field/finished/random"]["same_decision"]
        self.assertEqual(s["r21"]["both"],34)
        self.assertEqual(s["r21"]["hit"],29)
        self.assertEqual(r["switches"]["current"]["loss"],5)
        self.assertEqual(r["panels"]["C"]["metrics"]["proposed_decision"]["hit"],19)
        self.assertFalse(r["apply"])

    def test_historical_replay(self):
        s=aggregate.replay(self.study,"historic")
        self.assertEqual(s["results"]["decision"]["counts"],
                         {"review":151,"A":18,"B":65,"unknown":9,"tie":109})
        r=aggregate.replay(self.study,"crossover")
        self.assertEqual(r["results"]["results"],{"paired":119,"reference_unavailable":1})
        self.assertFalse(s["release"] or r["release"])

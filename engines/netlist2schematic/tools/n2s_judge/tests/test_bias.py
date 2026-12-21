"""Falling coverage must not be misreported as better general performance."""
import os
from pathlib import Path
import unittest

from n2s_judge import bias


def sample(truth, predictions, reference=None):
    names = {"-":"review","?":"split"}
    return [dict(id=str(i), family="family-"+str(i), target=names.get(x,x),
                 current_judge_decision=names.get(y,y), r21=names.get(z,z))
            for i,(x,y,z) in enumerate(zip(truth,predictions,reference or predictions,strict=True))]


class Coverage(unittest.TestCase):
    def test_selective_reversal_with_perfect_answers(self):
        x=bias.audit(sample("AAABB","---BB"))
        self.assertEqual(x["performance"]["agreement"],1.)
        self.assertEqual(x["performance"]["coverage"],.4)
        self.assertEqual(x["reference_on_withheld"]["net_B"],-3)
        self.assertEqual(x["possible_reference_net_without_withheld_votes"],[-1,5])
        self.assertIn("call_sign_reversed",x["flags"])
        self.assertIn("answered_subset_not_representative",x["flags"])
        self.assertFalse(x["release"])

    def test_no_votes(self):
        x=bias.audit(sample("?TU","AAB"))
        self.assertIsNone(x["performance"]["agreement"])
        self.assertEqual(x["unresolved"],2)
        self.assertEqual(x["performance"]["forced"],1)
        self.assertIn("no_clear_preferences",x["flags"])
        self.assertEqual(x["reference_net_if_all_unresolved_choose_one_side"],[-2,2])

    def test_common_and_omissions(self):
        x=bias.audit(sample("ABAA","ABB-","BB-A"),references=("r21",))
        r=x["vs"]["r21"]
        self.assertEqual([r[k] for k in ("common","gain","loss","omitted_reference",
                                         "omitted_judge")],[2,1,0,1,1])
        self.assertEqual(x["misclassification_shift"],-2)
        self.assertEqual(x["mistakes"],["2"])

    def test_duplicate_family_forbidden(self):
        x=sample("AB","AB")
        x[1]["family"]=x[0]["family"]
        self.assertRaises(ValueError,bias.audit,x)
        self.assertRaises(ValueError,bias.audit,[])

    @unittest.skipUnless(os.environ.get("JUDGE_DIR"),"sealed records not supplied")
    def test_retrospective_diagnostics(self):
        from n2s_judge.release import activate,challenger
        root=Path(os.environ["JUDGE_DIR"])
        activate(root)
        panels=bias.evidence(root,challenger("r32"))["panels"]
        c=panels["C"]["current"]
        self.assertEqual(c["judge_on_clear"]["net_B"],10)
        self.assertEqual(c["reference_on_answered"]["net_B"],4)
        self.assertEqual(c["reference_on_withheld"]["net_B"],-12)
        self.assertEqual(c["clear_preferences"]["net_B"],-8)
        self.assertIn("full_sign_reversed",c["flags"])
        p=panels["field/finished/random"]["current"]
        self.assertEqual(p["strong_mistakes"],["X087"])
        self.assertEqual(p["vs"]["r21"]["both_correct"],29)
        self.assertEqual(p["vs"]["r21"]["common"],34)
        self.assertEqual(p["vs"]["r21"]["gain"]+p["vs"]["r21"]["loss"],0)
        primary=panels["field/finished/random"]["same_budget"]
        self.assertEqual(primary["requested"],39)
        methods=primary["by_rule"]
        self.assertEqual(methods["current_judge_decision"]["hit"],29)
        self.assertEqual(methods["r21"]["hit"],30)
        self.assertEqual(methods["current_judge_direction"]["hit"],31)
        self.assertEqual(methods["geometry"]["both"],26)
        for method,t in methods.items():
            self.assertEqual(t["reference_ties"]+t["unresolved"]+t["both"],39)
        previous=panels["C"]["same_budget"]
        self.assertEqual(previous["requested"],26)
        self.assertEqual(previous["by_rule"]["r21"]["hit"],18)

"""A diagnostic on the answers *not* given. Never feeds back into R3.1.

A directional preference is a different estimand from total net visual benefit.
Quantify what the unanswered clear cases could change, even where conditional
agreement looks good. Only meaningful if A and B have fixed roles in a panel.
"""
from __future__ import annotations

from collections import Counter

from .ballot import interval
from .delivery import DIRECT
from .evidence import check
from .replay import geometry, performance, ratio, sign

VERSION = "audit-coverage-v1"


def preference(rows, key):
    counts = Counter(r[key] for r in rows)
    a, b = counts["A"], counts["B"]
    return dict(A=a,B=b,net_B=b-a,other=len(rows)-a-b)


def agreement_delta(rows, key, ref):
    """Pair only equal opportunities and report differential abstentions."""
    both = [r for r in rows if r[key] in DIRECT and r.get(ref) in DIRECT]
    diff = [int(r[key]==r["target"])-int(r[ref]==r["target"]) for r in both]
    wins,losses = diff.count(1),diff.count(-1)
    return dict(common=len(both), gain=wins, loss=losses,
                both_correct=sum(r[key]==r[ref]==r["target"] for r in both),
                omitted_reference=sum(r.get(ref) not in DIRECT and r[key] in DIRECT for r in rows),
                omitted_judge=sum(r.get(ref) in DIRECT and r[key] not in DIRECT for r in rows),
                two_sided_sign=sign(wins,losses))


def audit(records, key="current_judge_decision", *, references=()):
    """All pairs are retained. Do not count two trials on one circuit as independent."""
    check(records and all(key in r and "target" in r for r in records), "empty or missing prediction")
    check(len(records)==len({r["family"] for r in records}), "audit needs one case per family")
    decided = [t for t in records if t["target"] in DIRECT]
    acted = [t for t in decided if t[key] in DIRECT]
    withheld = [t for t in decided if t[key] not in DIRECT]
    readable = performance(records,key)
    unanswered = preference(withheld, "target")
    blind = preference(decided, "target")
    predicted = preference(acted, key)
    seen = preference(acted, "target")
    all_calls = preference(records,key)
    error_on_calls = seen["net_B"]-predicted["net_B"]
    check(predicted["net_B"]+error_on_calls+unanswered["net_B"] == blind["net_B"],
          "visual net identity failed")
    # Matched answers with a shared sign. A prediction on a split or a tie is not a hit.
    misses = [t["id"] for t in acted if t["target"]!=t[key]]
    missed_strong = [t["id"] for t in acted if t["target"]!=t[key] and
                     key.endswith("_decision") and t.get(key[:-9]+"_strong")==t[key]]
    rates = {}
    for direction in DIRECT:
        n = blind[direction]
        answered = seen[direction]
        correct = sum(t[key]==direction==t["target"] for t in acted)
        rates[direction] = dict(reference=n, called=answered, correct=correct,
                                coverage=ratio(answered,n), recall=ratio(correct,n))
    n = len(decided)
    uncertainty = len(records)-n-sum(r["target"]=="T" for r in records)
    c = interval(blind["B"],n)
    check(uncertainty>=0, "invalid uncertainty")
    flags = []
    if not n:
        flags.append("no_clear_preferences")
    if not acted:
        flags.append("no_calls_on_clear_preferences")
    if predicted["net_B"]*blind["net_B"] < 0:
        flags.append("call_sign_reversed")
    if all_calls["net_B"]*blind["net_B"] < 0:
        flags.append("full_sign_reversed")
    if seen["net_B"]*blind["net_B"] < 0:
        flags.append("answered_subset_not_representative")
    if len(withheld)>=abs(seen["net_B"]) and withheld:
        flags.append("unanswered_could_erase_advantage")
    if uncertainty and uncertainty>=abs(blind["net_B"]):
        flags.append("unresolved_visual_votes_could_erase_advantage")
    if c is None or c[0]<=.5<=c[1]:
        flags.append("no_clear_majority_at_95pct")
    return dict(
        version=VERSION, method=key, n=len(records), clear=n, unresolved=uncertainty,
        B_share_given_clear=ratio(blind["B"],n), B_share_interval=c, flags=flags,
        clear_preferences=blind, judge_on_all=all_calls, judge_on_clear=predicted,
        reference_on_answered=seen, reference_on_withheld=unanswered,
        misclassification_shift=error_on_calls,
        possible_reference_net_without_withheld_votes=[
            seen["net_B"]-len(withheld),seen["net_B"]+len(withheld)],
        reference_net_if_all_unresolved_choose_one_side=[
            blind["net_B"]-uncertainty,blind["net_B"]+uncertainty],
        cases_by_true_direction=rates,
        performance={k:readable[k] for k in ("hit","both","agreement","interval","coverage","forced")},
        mistakes=misses, strong_mistakes=missed_strong,
        vs={k:agreement_delta(decided,key,k) for k in references if all(k in r for r in records)},
        release=False)


def paired_audits(rows):
    return {tag:audit(rows,key,references=["r21","geometry","order",other])
            for tag,key,other in (
                ("current","current_judge_decision","proposed_decision"),
                ("challenger","proposed_decision","current_judge_decision"))}


def budget(rows, images):
    """Retrospective sensitivity only. Freeze the count *before* consulting outcomes.

    Absolute gap within a version is the simple competing confidence heuristic.
    Different methods may answer different problems; keep ties/splits in the budget.
    """
    from .judge import r21_projection
    check(rows and len(rows)==len({t["family"] for t in rows}),"one row per family needed")
    k = sum(r["current_judge_decision"] in DIRECT for r in rows)

    def gap(row,name):
        if name.endswith("_direction"):
            return abs(row[name.removesuffix("_direction")+"_delta"])
        a,b = images[row["id"]]
        def number(q):
            if name=="geometry":
                return geometry(q)
            return r21_projection(q) if q["stage"]=="sketch" else q["r21"]
        return abs(number(a)-number(b))

    out = {}
    for method in ("current_judge_decision","r21","geometry",
                   "current_judge_direction","proposed_direction"):
        choices = [r for r in rows if r[method] in DIRECT]
        if method!="current_judge_decision":
            choices.sort(key=lambda r:(-gap(r,method),r["family"]))
        chosen = choices[:k]
        perf = performance(chosen,method)
        left = sum(r["target"]=="T" for r in chosen)
        boundary = (method!="current_judge_decision" and 0<k<len(choices) and
                    gap(choices[k-1],method)==gap(choices[k],method))
        out[method]=dict(trials=len(chosen),reference_ties=left,
                         unresolved=len(chosen)-left-perf["both"], boundary_tie=boundary,
                         shortfall=k-len(chosen),
                         **{a:perf[a] for a in ("both","hit","miss","net","agreement")})
    return dict(requested=k,total=len(rows), by_rule=out, descriptive_only=True)


def evidence(study, challenger):
    from .replay import fixed_groups
    from .lab_book import samples
    groups = fixed_groups(study,challenger)
    chosen = ("field/finished/random","field/sketch/random","field/finished/vs-current","C")
    panels = {k:paired_audits(groups[k]) for k in chosen}
    pool = {(s,v["id"],v.get("ordinal")):obs for s,v,obs in samples(study)
            if s.startswith("field/") or s=="C"}
    for key in chosen:
        rows = groups[key]
        data = {r["id"]:pool[r["section"],r["id"],r["ordinal"]] for r in rows}
        panels[key]["same_budget"]=budget(rows,data)
    return dict(
        version=VERSION, challenger=challenger["id"],
        roles={"field/finished/random":"A is the earlier ranked image; not a solver comparison",
               "field/sketch/random":"Same opinions as finished; not independent observations",
               "field/finished/vs-current":"A incumbent vs B sketch recommendation for changed choices",
               "C":"A earlier solver vs B unified solver, distinct images and one visual reading"},
        panels=panels, release=False)

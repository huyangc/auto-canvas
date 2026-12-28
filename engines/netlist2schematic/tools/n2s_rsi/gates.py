"""Precommitted research decisions. Only an audited primary trial can advance a pointer."""

from __future__ import annotations

from collections import Counter, defaultdict
from statistics import fmean

from n2s_judge import aggregate, bias, replay
from n2s_judge.ballot import interval
from n2s_judge.delivery import DIRECT
from n2s_judge.evidence import check

from . import admission, runtime
from .model import JUDGE_PROTOCOL


def reliable(votes):
    """A toy ballot or an inconsistent visual panel should never change the schedule."""
    return votes.get("kind") in ("AI", "human") and not any(
        code.startswith(
            ("identity_control.", "reversal_control.", "reader_disagreement", "too_many_unresolved")
        )
        for code in votes["reasons"]
    )


def fresh_feedback(state, trial):
    """Never count a second panel as another set of independent examples."""
    if not reliable(trial.get("votes", {})):
        return False
    original = trial.get("meta", {}).get("confirm")
    return original is None or not reliable(state.runs[original].get("votes", {}))


def can_expand(trial):
    """A follow-up invitation, not a verdict. Full trials still run every admission check."""
    if trial.get("outcome") != "pilot":
        return False
    s = trial["screen"]
    if trial["axis"] == "judge":
        return not s["reasons"]
    votes = trial.get("votes", {})
    if trial.get("protocol") == "dual-3.2":
        if votes.get("kind") not in ("AI", "human") or s["errors"]:
            return False
        _, reasons = admission.visual_result(votes["counts"], trial["admission"], "pilot")
        return not reasons
    if "browser_sample_failed" in s.get("reasons", []):
        return False
    if not reliable(votes) or s["errors"]:
        return False
    counts = votes["counts"]
    if trial.get("protocol") == "dual-3.1":
        wins, losses = counts.get("B", 0), counts.get("A", 0)
        minimum = trial["admission"]["pilot_min_share"]
        return (
            wins >= 2 and wins >= minimum * (wins + losses)
            and wins - losses > counts.get("split", 0) + counts.get("U", 0)
        )
    if s["stats"]["decision"]["counts"].get("A"):
        return False
    return (
        counts.get("B", 0) >= 2
        and not counts.get("A")
        and counts.get("B", 0) > counts.get("split", 0) + counts.get("U", 0)
    )


def verdict_counts(rows, method):
    p = replay.performance(rows, method)
    return {
        key: p[key]
        for key in (
            "total",
            "clear",
            "both",
            "hit",
            "miss",
            "coverage",
            "agreement",
            "abstain",
            "forced",
            "net",
        )
    }


def study_slice(rows):
    before, after = "current_judge_decision", "proposed_decision"
    left, right = verdict_counts(rows, before), verdict_counts(rows, after)
    both = [x for x in rows if x["target"] in DIRECT and x[before] in DIRECT and x[after] in DIRECT]
    gains = sum(x[after] == x["target"] and x[before] != x["target"] for x in both)
    losses = sum(x[before] == x["target"] and x[after] != x["target"] for x in both)
    return dict(
        current=left,
        proposed=right,
        net_gain=right["net"] - left["net"],
        extra_errors=right["miss"] - left["miss"],
        extra_forced=right["forced"] - left["forced"],
        coverage_change=(right["coverage"] or 0) - (left["coverage"] or 0),
        common=len(both),
        corrected=gains,
        broken=losses,
        shared_sign_p=replay.sign(gains, losses),
        direction={k: verdict_counts(rows, k + "_direction") for k in ("current_judge", "proposed")},
        difference_ids=[x["id"] for x in rows if x[before] != x[after]],
        missed_ids=[
            x["id"]
            for x in rows
            if x[after] in DIRECT and x["target"] in DIRECT and x["target"] != x[after]
        ],
    )


def paired_evidence(rows):
    """Agreement on the very same decisive families. A and B have no intrinsic rank."""
    left, right = "current_judge_decision", "proposed_decision"
    common = [q for q in rows if q["target"] in DIRECT and q[left] in DIRECT and q[right] in DIRECT]
    n = len(common)
    base = sum(q[left] == q["target"] for q in common)
    proposed = sum(q[right] == q["target"] for q in common)
    corrected = sum(q[left] != q["target"] == q[right] for q in common)
    lost = sum(q[left] == q["target"] != q[right] for q in common)
    return dict(common=n, baseline=base, proposed=proposed, net_corrected=corrected - lost,
                change=(proposed - base) / n if n else None, wilson95=interval(proposed, n),
                paired_exact_p=replay.sign(corrected, lost), direction_audit="descriptive_only")


def judge_screen(panels, policy):
    """One score per independent primary *family*. Sketches & histories are guards only."""
    limits = policy["judge"]
    primary = ("field", "C")
    fam = [r["family"] for k in primary for r in panels[k]]
    check(len(set(fam)) == len(fam), "double-counted evaluation family")
    stats = {name: study_slice(rows) for name, rows in panels.items() if rows}
    total = sum(stats[k]["net_gain"] for k in primary)
    reasons = []
    if total < limits["min_historical_net_gain"]:
        reasons.append("development_gain_too_small")
    for k, record in stats.items():
        if record["coverage_change"] < -limits["max_coverage_drop"] - 1e-10:
            reasons.append("reduced_coverage." + k)
        if record["extra_forced"] > 0:
            reasons.append("more_forced_ties." + k)
        if record["net_gain"] < -limits["max_slice_net_loss"]:
            reasons.append("preference_regression." + k)
        if (k == "human" or k.startswith("engineer-")) and record["direction"]["proposed"][
            "hit"
        ] < record["direction"]["current_judge"]["hit"]:
            reasons.append("lost_historical_engineer_preference")
    return dict(
        reasons=reasons,
        primary_families=len(fam),
        net_gain=total,
        panels=stats,
        status="seen_development",
        independent=False,
    )


def _timing(rows):
    matched = [t for t in rows if "A" in t]
    ok = [t for t in matched if all(t[k]["status"] == "ok" for k in "AB")]
    a, b = (sum(t[k]["seconds"] for t in ok) for k in "AB")
    return dict(
        registered=len(matched),
        n=len(ok),
        baseline=round(a, 4),
        proposed=round(b, 4),
        ratio=b / a if a and len(matched) == len(ok) else None,
    )


def algorithm_screen(rows, times, policy, groups, *, pilot=False):
    p = policy["algorithm"]
    check(
        len(rows) == len(times) == len(groups) and {r["id"] for r in rows} == set(groups),
        "missing evaluation",
    )
    stats = aggregate.summary(rows)
    historical = p.get("timing") == "full_history"
    timing = runtime.summary(times, pilot=pilot) if historical else _timing(times)
    losses = defaultdict(list)
    changed = []
    families = defaultdict(list)
    errors = {}
    for row in rows:
        if row["status"] != "paired":
            errors[row["id"]] = row["status"]
            continue
        comparison = row["comparison"]
        vote = aggregate.signed(comparison["decision"])
        families[row["family"]].append(vote)
        if not row["same"]:
            changed.append(row)
        for axis, value in comparison["contributions"].items():
            if value < -0.01:
                losses[axis].append((round(value, 4), row["id"]))
    grouped = {
        label: aggregate.contrast(
            [r for r in rows if groups[r["id"]] == label and r["status"] == "paired"], "decision"
        )
        for label in sorted(set(groups.values()))
    }
    affected = len({r["family"] for r in changed})
    bad = sum(fmean(v) < 0 for v in families.values())
    adverse = bad / max(1, len(families))
    coverage = sum(r["comparison"]["decision"] in DIRECT for r in changed) / max(1, len(changed))
    interval_ = stats["decision"]["family_interval"]
    reasons = []
    if errors:
        reasons.append("incomplete_or_invalid_delivery")
    if not changed:
        reasons.append("no_changed_drawing")
    if affected < max(p["min_families"], p["min_changed_fraction"] * len(families)):
        reasons.append("too_few_changed_families")
    if coverage < p["min_changed_verdict_coverage"]:
        reasons.append("low_decision_coverage")
    if adverse > p["max_adverse_family_fraction"]:
        reasons.append("too_many_adverse_families")
    if not interval_ or interval_[0] <= 0:
        reasons.append("weak_family_evidence")
    if any(g["family_net"] is None or g["family_net"] < 0 for g in grouped.values()):
        reasons.append("negative_cohort")
    if any(
        x["decision"]["family_net"] is not None and x["decision"]["family_net"] < 0
        for x in stats["by_size"].values()
    ):
        reasons.append("negative_size_band")
    if not (historical and pilot):
        if timing["ratio"] is None or timing["n"] < (len(rows) if historical else p["timing_sample"]):
            reasons.append("missing_history_timing" if historical else "missing_paired_timing")
        elif timing["ratio"] > p["max_duration_ratio"]:
            reasons.append("runtime_regression")
    return dict(
        reasons=reasons,
        population=len(rows),
        paired=stats["decision"]["count"],
        errors=errors,
        changed=len(changed),
        affected=affected,
        families=len(families),
        adverse=bad,
        adverse_fraction=adverse,
        decision_coverage=coverage,
        timing=timing,
        cohorts=grouped,
        losses={k: sorted(v)[:4] for k, v in losses.items()},
        stats=stats,
    )


def review_stats(rows, receipt, kind, axis, policy, *, scope="full"):
    """All sampled directions, including abstentions, enter the risk analysis."""
    check(axis in {"algorithm", "judge"} and kind in {"AI", "human", "fixture"}, "invalid review")
    check(len(rows) > 0 and len(rows) == len({r["family"] for r in rows}), "non-independent sampling")
    check(set(receipt["agreement"]) == {"AB", "AC", "BC"}, "three counterbalanced readers required")
    limits = policy["visual"]
    notes = []
    if kind == "fixture":
        notes.append("fixture_only")
    controls = limits.get("controls", True)
    if controls:
        for form in "ABC":
            s = receipt[form]
            if not s["identical"] or s["identical_tie"] != s["identical"]:
                notes.append("identity_control." + form)
            if not s["repeats"] or s["stable"] < limits["min_repeat_rate"] * s["repeats"]:
                notes.append("reversal_control." + form)
        if any(
            x["same"] < len(rows) * limits["min_reader_agreement"] for x in receipt["agreement"].values()
        ):
            notes.append("reader_disagreement")
    checks = bias.paired_audits(rows)
    counts = Counter(v["target"] for v in rows)
    w, l = counts["B"], counts["A"]
    clear = w + l
    unresolved = counts["split"] + counts["U"]
    if controls and unresolved > len(rows) * limits["max_disagreement"]:
        notes.append("too_many_unresolved")
    ci = interval(w, clear)
    current = checks["current"]
    stats = study_slice(rows)
    disclosure = {}
    if axis == "algorithm" and policy["version"] == "dual-3.2":
        config = policy["algorithm"]["visual_admission"]
        share, reasons = admission.visual_result(counts, config, scope)
        disclosure = dict(win_rate=share, required_share=config[scope + "_min_share"])
        notes.extend(reasons)
    elif axis == "algorithm":
        p = policy["algorithm"]
        if clear < p["min_decided_visual"]:
            notes.append("small_blind_sample")
        if not ci or ci[0] <= 0.5:
            notes.append("no_visual_majority")
        if w - l <= unresolved:
            notes.append("unresolved_can_reverse")
        if l > p["max_visual_loss_fraction"] * clear:
            notes.append("visual_regressions")
        # Include the abstention group. A favourable easy subset is not enough.
        if current["judge_on_all"]["net_B"] <= 0 or any(
            x in current["flags"]
            for x in (
                "call_sign_reversed",
                "full_sign_reversed",
                "answered_subset_not_representative",
            )
        ):
            notes.append("visual_algorithm_conflict")
    else:
        p = policy["judge"]
        new = stats["proposed"]
        if clear < p["min_visual"] or stats["common"] < p["min_common"]:
            notes.append("small_blind_sample")
        paired = p.get("protocol") == JUDGE_PROTOCOL
        if paired:
            evidence = paired_evidence(rows)
            disclosure["paired_confirmation"] = evidence
            if evidence["net_corrected"] < p["min_paired_gain"]:
                notes.append("insufficient_paired_gain")
            if not evidence["wilson95"] or evidence["wilson95"][0] <= p["common_lower_bound"]:
                notes.append("weak_common_agreement")
        elif (new["agreement"] or 0) < p["min_decision_agreement"]:
            notes.append("insufficient_confirmation_agreement")
        if (new["coverage"] or 0) < p["min_decision_coverage"] or stats["coverage_change"] < -p[
            "max_coverage_drop"
        ]:
            notes.append("reduced_coverage")
        if stats["net_gain"] < p["min_corrected_net"] or stats["broken"] > stats["corrected"]:
            notes.append("no_confirmed_gain")
        if stats["extra_forced"] > 0 or stats["extra_errors"] > 0:
            notes.append("more_mistakes")
        if not paired and any(
            x in checks["challenger"]["flags"]
            for x in (
                "call_sign_reversed",
                "full_sign_reversed",
                "answered_subset_not_representative",
            )
        ):
            notes.append("direction_bias")
    return dict(
        kind=kind,
        pairs=len(rows),
        counts=dict(counts),
        clear=clear,
        interval=ci,
        readers=receipt,
        by_direction=checks,
        comparison=stats,
        miss=stats["current"]["miss"],
        **disclosure,
        reasons=notes,
    )


def final_decision(trial):
    screen = trial["screen"]
    reasons = list(screen["reasons"])
    vote = trial.get("votes")
    if vote:
        reasons += vote["reasons"]
    if trial["scope"] == "pilot":
        return "pilot", reasons or ["pilot_no_promotion"]
    check(trial["scope"] == "full" or admission.formal(trial), "invalid decision scope")
    if screen["reasons"]:
        return "rejected", reasons
    if not vote:
        return "inconclusive", ["no_new_review_pairs"]
    if admission.formal(trial):
        return admission.decision(trial)
    if reasons:
        return "inconclusive", reasons
    check(vote["kind"] != "fixture" and trial["phase"] == "decision", "invalid promotion state")
    return "promoted", []

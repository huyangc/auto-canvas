"""Three fixed budgets. Never compare two independently renormalized totals."""

from __future__ import annotations

import math
from n2s_judge import revision
from n2s_judge.evidence import check
from n2s_judge.measure import AXES
from n2s_judge.release import champion
from . import rubric, signals


def _normalize(dims, scores):
    applicable = [d for d in dims if scores[d.name] is not None]
    effective, group_scores, axes = {}, {}, {}
    for group, mass in rubric.BUDGET.items():
        rows = [d for d in applicable if d.group == group]
        total = sum(d.weight for d in rows)
        for d in rows:
            effective[d.name] = mass * d.weight / total
        group_scores[group] = (math.fsum(scores[d.name]*d.weight for d in rows)/total if rows else None)
    for k in AXES:
        rows = [t for t in applicable if t.axis == k]
        axes[k] = (math.fsum(scores[t.name] * effective[t.name] for t in rows)
                   / math.fsum(effective[t.name] for t in rows) if rows else None)
    return effective, group_scores, axes


def _measure(program, evidence):
    scores, invalid = {}, []
    for d in program:
        try:
            scores[d.name] = rubric.evaluate(d, evidence)
        except (ArithmeticError, ValueError):
            # A bad formula for an unfamiliar layout must never award the other side a win.
            scores[d.name] = None
            invalid.append(d.name)
    weights, groups, axes = _normalize(program, scores)
    missing = [g for g in groups if groups[g] is None]
    index = None if missing or invalid else math.fsum(
        groups[g] * mass for g, mass in rubric.BUDGET.items()) / 100
    return dict(dimensions=scores, effective=weights, groups=groups, axes=axes, missing_groups=missing,
                invalid=invalid, index=index, coverage=sum(d.weight for d in program if d.name in weights))


def card(obs, cfg):
    parent = revision.evaluate(obs, champion())
    values, domain = signals.measure(obs, parent, cfg["direction"])
    summary = _measure(rubric.program(cfg["source"]), values)
    risks = list(parent["risks"]) + ["missing_group." + g for g in summary["missing_groups"]]
    risks.extend("invalid_formula." + k for k in summary["invalid"])
    if risks:
        summary["index"] = None
    return {**parent, **summary, "policy": cfg["id"], "schema": cfg["version"],
            "state": "incomplete" if risks else parent["state"], "risks": risks,
            "coverage_axes": [k for k in AXES if summary["axes"][k] is not None],
            "evidence": values, "domains": domain, "frozen_card": parent}


def compare(a, b, cfg, *, equivalent=False):
    check(a["policy"] == b["policy"] == cfg["id"], "different source rules")
    # Preserve the registered eligibility checks, never inherit the parent winner.
    base = revision.compare(a["frozen_card"], b["frozen_card"], champion(), equivalent=equivalent)
    program = rubric.program(cfg["source"])
    fields = {name for d in program for name in d.inputs}
    domain = {k for k in fields if k in a["domains"] and a["domains"][k] == b["domains"].get(k)}
    left, right = (_measure(program, {k: q["evidence"][k] for k in domain}) for q in (a, b))
    flags = set(a["risks"] + b["risks"])
    if base["direction"] is None:
        flags.update(base["reasons"] or ["parent_domain"])
    # A branch returning no evidence on just one side cannot award a win to the other.
    if left["effective"] != right["effective"]:
        flags.add("different_opportunities")
    flags.update("missing_common." + k for q in (left, right) for k in q["missing_groups"])
    flags.update("invalid_formula." + k for q in (left, right) for k in q["invalid"])
    missing = sorted(fields - domain)
    terms, by_axis = {}, {}
    if not flags:
        for d in program:
            if d.name in left["effective"]:
                diff = right["dimensions"][d.name] - left["dimensions"][d.name]
                terms[d.name] = diff * left["effective"][d.name] / 100
        by_axis = {k: math.fsum(terms[d.name] for d in program if d.name in terms and d.axis == k)
                   for k in AXES if left["axes"][k] is not None}
    delta = None if flags else math.fsum(terms.values())
    variation = math.fsum(abs(x) for x in terms.values())
    outcome = None if flags else "A" if delta < 0 else "B" if delta > 0 else "tie"
    return dict(decision=outcome or "unknown", reasons=sorted(flags), direction=outcome,
                delta=delta, strong=None, test="common_source", contributions=by_axis,
                dimension_points=terms, budget=left["effective"] if not flags else {},
                agreement=abs(delta) / variation if variation else None, unavailable_conventions=missing,
                stage=base["stage"], audited=base["audited"],
                matched_groups=[left["groups"], right["groups"]])
